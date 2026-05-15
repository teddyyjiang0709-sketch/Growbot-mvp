/**
 * 富文本上色规则（dashboard + portfolio 共享）
 *
 * 规则（按用户反馈精修）：**仅当数字代表"已实现的基金/板块涨跌"才上色**。
 *
 * 不上色的中立语境：
 *   · 目标 / 月目标收益 / 目标年化 / 目标回报          → "您的目标年化 +15%"
 *   · 收益区间 / 范围                                    → "收益区间 1-2%"
 *   · 调仓 / 加仓 / 减仓 / 增持 / 减持                  → "建议加仓 5%"
 *   · 仓位 / 占组合 / 占净值 / 占比 / 权重 / 配置        → "电子占组合 30%"
 *   · 回撤目标 / 最大回撤 / 可承受 / 安全边际 / 止盈 / 止损
 *   · 范围表达式 "1-2%"（数字-数字%）
 *
 * 上色的语境：
 *   · 下跌 / 跌幅 / 回落 / 失守 / 下挫 ... 后的数字（哪怕无 `-` 号也按跌=绿）
 *   · 上涨 / 涨幅 / 攀升 / 拉升 ... 后的数字（按涨=红）
 *   · "今日 / 累计 / 区间累计 / 近1月" + 带符号 % → 已实现收益，按符号上色
 */

const NEUTRAL_PREFIX_RE = /(?:目标(?:年化|收益|回报)?|月目标(?:收益|回报)?|年目标(?:收益|回报)?|收益目标|收益区间|回撤目标|回撤容忍|最大回撤|可承受(?:回撤)?|安全边际|阈值|限位|止盈|止损|调仓|调增|调减|加仓|减仓|增持|减持|增配|减配|仓位|占组合|占净值|占比|权重|比例|配置(?:至|到)?|预期(?:年化)?|预计|计划|介于|至少|最多|不超过|至多|约|大约)\s*$/;
const DOWN_PREFIX_RE = /(下跌|大跌|跌幅|跌至|跌破|下挫|重挫|回落|回调|走弱|走低|下行|失守|缩水|低开|收跌|跌|缩)\s*$/;
const UP_PREFIX_RE = /(上涨|大涨|涨幅|涨至|涨破|攀升|拉升|拉涨|走高|走强|上行|高开|收涨|新高|涨|增)\s*$/;

/** 判定一个数字 token 在给定上下文里是"涨"、"跌"还是"中立无色" */
export function inferDirection(textBefore: string, num: number, token?: string): { isUp: boolean; isDown: boolean } {
  if (!Number.isFinite(num) || num === 0) return { isUp: false, isDown: false };
  // 1) 范围表达式 "数字-数字%"：当前 token 是 "-X%" 且前面紧贴数字（中间最多空格）→ 中立
  if (token && /^-/.test(token) && /\d\s*$/.test(textBefore)) return { isUp: false, isDown: false };
  const tail = textBefore.slice(-14);
  // 2) 中立前缀（目标 / 调仓 / 仓位 / 回撤 等）→ 即使带 +/- 号也不上色
  if (NEUTRAL_PREFIX_RE.test(tail)) return { isUp: false, isDown: false };
  // 3) 数字带符号 → 按符号（但下跌词在前则强制跌）
  if (num > 0 && !DOWN_PREFIX_RE.test(tail)) return { isUp: true, isDown: false };
  if (num < 0) return { isUp: false, isDown: true };
  // 4) 无符号 → 看前缀
  if (DOWN_PREFIX_RE.test(tail)) return { isUp: false, isDown: true };
  if (UP_PREFIX_RE.test(tail)) return { isUp: true, isDown: false };
  // 5) 正数无前缀 → 默认涨
  return { isUp: num > 0, isDown: num < 0 };
}
