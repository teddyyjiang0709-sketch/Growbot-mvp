// 多 LLM Provider 适配层
// 当前 MVP：Claude（高精度任务）+ DeepSeek（批量低成本任务，OpenAI 兼容）+ 本地兜底
// 未来可加：Qwen、GLM、Gemini —— 都是 OpenAI 兼容协议，复用 OpenAICompatProvider 即可
//
// 任务路由建议（见 docs/ROADMAP.md "LLM 适配层"）：
//   - tier:"premium"  → Claude（最终日报、关键诊断）
//   - tier:"standard" → Claude Haiku 或 DeepSeek（KOL 观点抽取、新闻分类）
//   - tier:"bulk"     → DeepSeek（批量打标签、去重）

import Anthropic from "@anthropic-ai/sdk";

export type ProviderName = "claude" | "deepseek" | "openai-compat";
export type Tier = "premium" | "standard" | "bulk";

export interface LLMCallOptions {
  tier?: Tier;
  /** 强制指定 provider（覆盖 tier 路由） */
  provider?: ProviderName;
  maxTokens?: number;
  temperature?: number;
  /** 是否要求模型只输出 JSON */
  jsonMode?: boolean;
  /** 系统 prompt（Claude prompt cache 友好：保持稳定可命中缓存） */
  system?: string;
}

export interface LLMCallResult {
  text: string;
  provider: ProviderName;
  model: string;
  /** 失败时填充 */
  error?: string;
}

const claude = process.env.ANTHROPIC_API_KEY
  ? new Anthropic({
      apiKey: process.env.ANTHROPIC_API_KEY,
      ...(process.env.ANTHROPIC_BASE_URL ? { baseURL: process.env.ANTHROPIC_BASE_URL } : {}),
    })
  : null;

const DEEPSEEK_BASE = process.env.DEEPSEEK_BASE_URL ?? "https://api.deepseek.com";

function diagnoseAnthropicError(rawError: string): string {
  // 常见的代理错误：返回 HTML / SSO 重定向 → SDK 抛 JSON 解析失败
  if (/Unexpected token|JSON|<html|<!DOCTYPE|<\/html>/i.test(rawError)) {
    return `ANTHROPIC_BASE_URL 返回的不是 JSON（多半是 SSO 登录页 / 网关错误页）。检查 .env.local 中 ANTHROPIC_BASE_URL 是否指向能用 API Key 直连的 Anthropic 兼容端点。原始：${rawError.slice(0, 120)}`;
  }
  if (/Cannot read properties of undefined.*content|content\[0\]/i.test(rawError)) {
    return `Anthropic 响应缺少 content 字段（很可能 ANTHROPIC_BASE_URL 不是真正的 Anthropic 兼容网关，返回了非标准结构）。原始：${rawError.slice(0, 120)}`;
  }
  if (/401|invalid.*api.*key|authentication/i.test(rawError)) {
    return `ANTHROPIC_API_KEY 鉴权失败：${rawError.slice(0, 160)}`;
  }
  if (/ECONNREFUSED|ENOTFOUND|getaddrinfo|fetch failed/i.test(rawError)) {
    return `网络无法访问 ANTHROPIC_BASE_URL：${rawError.slice(0, 160)}`;
  }
  return rawError.slice(0, 200);
}

/** Claude 调用（默认走 prompt cache） */
async function callClaude(prompt: string, opts: LLMCallOptions): Promise<LLMCallResult> {
  if (!claude) return { text: "", provider: "claude", model: "-", error: "ANTHROPIC_API_KEY 未配置" };
  const model =
    opts.tier === "premium" ? "claude-opus-4-7"
    : opts.tier === "bulk" ? "claude-haiku-4-5-20251001"
    : "claude-sonnet-4-6";
  try {
    const message = await claude.messages.create({
      model,
      max_tokens: opts.maxTokens ?? 2000,
      ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
      ...(opts.system
        ? { system: [{ type: "text", text: opts.system, cache_control: { type: "ephemeral" } }] }
        : {}),
      messages: [{ role: "user", content: prompt }],
    });
    // 防御性解析：网关偶尔返回不带 content 的对象，避免 .content[0] 抛 undefined
    const content = (message as { content?: Array<{ type?: string; text?: string }> }).content;
    if (!Array.isArray(content) || content.length === 0) {
      return { text: "", provider: "claude", model, error: diagnoseAnthropicError(`Anthropic 响应缺少 content：${JSON.stringify(message).slice(0, 200)}`) };
    }
    const first = content[0];
    const text = first?.type === "text" && typeof first.text === "string" ? first.text : "";
    return { text, provider: "claude", model };
  } catch (e) {
    return { text: "", provider: "claude", model, error: diagnoseAnthropicError((e as Error).message) };
  }
}

/** DeepSeek（OpenAI 兼容）调用 */
async function callDeepSeek(prompt: string, opts: LLMCallOptions): Promise<LLMCallResult> {
  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) return { text: "", provider: "deepseek", model: "-", error: "DEEPSEEK_API_KEY 未配置" };
  const model = opts.tier === "premium" ? "deepseek-reasoner" : "deepseek-chat";
  try {
    const body: Record<string, unknown> = {
      model,
      messages: [
        ...(opts.system ? [{ role: "system", content: opts.system }] : []),
        { role: "user", content: prompt },
      ],
      max_tokens: opts.maxTokens ?? 2000,
      ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
      ...(opts.jsonMode ? { response_format: { type: "json_object" } } : {}),
    };
    const res = await fetch(`${DEEPSEEK_BASE}/v1/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) {
      return { text: "", provider: "deepseek", model, error: `HTTP ${res.status}` };
    }
    const j = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return { text: j.choices?.[0]?.message?.content ?? "", provider: "deepseek", model };
  } catch (e) {
    return { text: "", provider: "deepseek", model, error: (e as Error).message };
  }
}

/** 路由：根据 tier 选 provider，主源失败自动 fallback */
export async function llmCall(prompt: string, opts: LLMCallOptions = {}): Promise<LLMCallResult> {
  const order: ProviderName[] = opts.provider
    ? [opts.provider]
    : opts.tier === "bulk"
    ? ["deepseek", "claude"]                  // 批量优先用便宜的
    : opts.tier === "standard"
    ? ["claude", "deepseek"]                  // 平衡
    : ["claude", "deepseek"];                 // premium：Claude 优先
  let last: LLMCallResult | null = null;
  for (const p of order) {
    const r =
      p === "claude" ? await callClaude(prompt, opts)
      : p === "deepseek" ? await callDeepSeek(prompt, opts)
      : { text: "", provider: p, model: "-", error: "未知 provider" } as LLMCallResult;
    if (!r.error && r.text.length > 0) return r;
    last = r;
  }
  return last ?? { text: "", provider: "claude", model: "-", error: "所有 provider 失败" };
}

/** JSON 解析助手：去掉 ```json fence 后 parse；失败返回 null */
export function parseJsonLoose<T>(text: string): T | null {
  const cleaned = text.replace(/```json\n?/g, "").replace(/```\n?/g, "").trim();
  try { return JSON.parse(cleaned) as T; } catch { return null; }
}

// ============================================================
// Vision 通道：图像 + 文本 多模态
// 当前支持：OpenAI（gpt-4o / gpt-4o-mini）+ Claude（claude-sonnet-4-6）
// DeepSeek 暂无 Vision 能力，故 vision 通道独立于文本通道的 provider 路由
// ============================================================

export type VisionProviderName = "openai" | "claude";

export interface VisionCallOptions {
  /** 强制指定 provider；不传则按 OPENAI_API_KEY > ANTHROPIC_API_KEY 的优先级自动选 */
  provider?: VisionProviderName;
  /** image/png | image/jpeg | image/webp | image/gif */
  mediaType?: string;
  maxTokens?: number;
  /** "high" = 高精度但贵，"low" = 缩略图便宜，默认 "high"（OCR 场景需要） */
  detail?: "high" | "low" | "auto";
}

export interface VisionCallResult {
  text: string;
  provider: VisionProviderName;
  model: string;
  error?: string;
}

const OPENAI_BASE = process.env.OPENAI_BASE_URL ?? "https://api.openai.com";

async function callOpenAIVision(prompt: string, imageBase64: string, opts: VisionCallOptions): Promise<VisionCallResult> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return { text: "", provider: "openai", model: "-", error: "OPENAI_API_KEY 未配置" };
  const model = process.env.OPENAI_VISION_MODEL ?? "gpt-4o-mini"; // 默认便宜款，OCR 已够用；如需更准确改 "gpt-4o"
  const mediaType = opts.mediaType ?? "image/png";
  // OpenAI 接受 data URL 或 https URL；这里统一塞 data URL
  const dataUrl = imageBase64.startsWith("data:") ? imageBase64 : `data:${mediaType};base64,${imageBase64}`;
  try {
    const res = await fetch(`${OPENAI_BASE}/v1/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        max_tokens: opts.maxTokens ?? 2000,
        messages: [{
          role: "user",
          content: [
            { type: "image_url", image_url: { url: dataUrl, detail: opts.detail ?? "high" } },
            { type: "text", text: prompt },
          ],
        }],
      }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      return { text: "", provider: "openai", model, error: `HTTP ${res.status}: ${body.slice(0, 200)}` };
    }
    const j = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const text = j.choices?.[0]?.message?.content ?? "";
    return { text, provider: "openai", model };
  } catch (e) {
    return { text: "", provider: "openai", model, error: (e as Error).message };
  }
}

async function callClaudeVision(prompt: string, imageBase64: string, opts: VisionCallOptions): Promise<VisionCallResult> {
  if (!claude) return { text: "", provider: "claude", model: "-", error: "ANTHROPIC_API_KEY 未配置" };
  const model = "claude-sonnet-4-6";
  const mediaType = (opts.mediaType ?? "image/png") as "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  // 兼容 data URL 前缀和裸 base64
  const cleaned = imageBase64.replace(/^data:image\/[a-zA-Z]+;base64,/, "");
  try {
    const message = await claude.messages.create({
      model,
      max_tokens: opts.maxTokens ?? 2000,
      messages: [{
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: mediaType, data: cleaned } },
          { type: "text", text: prompt },
        ],
      }],
    });
    const content = (message as { content?: Array<{ type?: string; text?: string }> }).content;
    if (!Array.isArray(content) || content.length === 0) {
      return { text: "", provider: "claude", model, error: diagnoseAnthropicError(`响应缺少 content：${JSON.stringify(message).slice(0, 200)}`) };
    }
    const first = content[0];
    const text = first?.type === "text" && typeof first.text === "string" ? first.text : "";
    return { text, provider: "claude", model };
  } catch (e) {
    return { text: "", provider: "claude", model, error: diagnoseAnthropicError((e as Error).message) };
  }
}

/** Vision 路由：OPENAI_API_KEY 在 → OpenAI 优先；否则用 Claude。任一失败自动回落到另一家。 */
export async function llmVisionCall(prompt: string, imageBase64: string, opts: VisionCallOptions = {}): Promise<VisionCallResult> {
  const order: VisionProviderName[] = opts.provider
    ? [opts.provider]
    : process.env.OPENAI_API_KEY
    ? ["openai", "claude"]
    : ["claude", "openai"];
  let last: VisionCallResult | null = null;
  for (const p of order) {
    const r = p === "openai" ? await callOpenAIVision(prompt, imageBase64, opts) : await callClaudeVision(prompt, imageBase64, opts);
    if (!r.error && r.text.length > 0) return r;
    last = r;
  }
  return last ?? { text: "", provider: "openai", model: "-", error: "所有 vision provider 失败" };
}
