"use client";
import { useLayoutEffect, useRef, useState } from "react";
import { LineChart, Line, ReferenceArea, YAxis } from "recharts";

export interface SparkPoint { d: string; v: number }

interface Props {
  data: SparkPoint[];
  width?: number | `${number}%`;
  height?: number;
  strokeColor?: string; // 主线条
  /** 是否在最高点画红色加粗点 + 最低点绿色加粗点（保留旧 API） */
  highlightExtremes?: boolean;
  /** 是否填充渐变 */
  fill?: boolean;
  /**
   * 专业模式：底色蓝线，自动识别"最长连续上涨区段"红色加粗 + "最大回撤区间"绿色背景。
   * 用于 FundCard 等需要专业感的展示。
   */
  highlightStretches?: boolean;
  /** 自定义线宽（默认 1.5；专业模式自动 2） */
  strokeWidth?: number;
}

/** 找最长连续上涨区段（数值严格非降）返回 [start, end] 索引 */
function findLongestRisingStretch(data: SparkPoint[]): [number, number] | null {
  if (data.length < 2) return null;
  let bestStart = 0, bestEnd = 0, bestLen = 0;
  let curStart = 0;
  for (let i = 1; i < data.length; i++) {
    if (data[i].v >= data[i - 1].v) {
      const len = i - curStart;
      if (len > bestLen) { bestLen = len; bestStart = curStart; bestEnd = i; }
    } else {
      curStart = i;
    }
  }
  return bestLen >= 1 ? [bestStart, bestEnd] : null;
}

/** 找最长连续下跌区段（与上涨对称） */
function findLongestDecliningStretch(data: SparkPoint[]): [number, number] | null {
  if (data.length < 2) return null;
  let bestStart = 0, bestEnd = 0, bestLen = 0;
  let curStart = 0;
  for (let i = 1; i < data.length; i++) {
    if (data[i].v <= data[i - 1].v) {
      const len = i - curStart;
      if (len > bestLen) { bestLen = len; bestStart = curStart; bestEnd = i; }
    } else {
      curStart = i;
    }
  }
  return bestLen >= 1 ? [bestStart, bestEnd] : null;
}

/** 找最大回撤区间：从某个 peak 走到后续最大跌幅的 trough，返回 [peakIdx, troughIdx] */
function findMaxDrawdownRange(data: SparkPoint[]): [number, number] | null {
  if (data.length < 2) return null;
  let peak = data[0].v, peakIdx = 0;
  let bestDd = 0, bestPeak = 0, bestTrough = 0;
  for (let i = 1; i < data.length; i++) {
    if (data[i].v > peak) {
      peak = data[i].v;
      peakIdx = i;
    } else {
      const dd = (data[i].v - peak) / peak; // 负数
      if (dd < bestDd) {
        bestDd = dd;
        bestPeak = peakIdx;
        bestTrough = i;
      }
    }
  }
  return bestDd < 0 ? [bestPeak, bestTrough] : null;
}

/**
 * 测父容器实际宽度。recharts ResponsiveContainer 在条件渲染 + React 19 + Turbopack 下
 * 偶发只测到半屏（表现：FundCard 个基净值曲线只占左半边）。所以这里自己手测，且：
 *  - useLayoutEffect 而不是 useEffect：在浏览器绘制前就测，避免闪一帧 0 宽度
 *  - rAF + 100ms + 300ms 多帧补测：覆盖父级 flex/动画/字体回流导致的延迟布局
 *  - ResizeObserver 持续监听：用户切 1m/1y 后宽度变化也能跟上
 */
function useContainerWidth(): { ref: React.RefObject<HTMLDivElement | null>; width: number } {
  const ref = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setWidth((prev) => (Math.abs(prev - w) < 0.5 ? prev : Math.floor(w)));
    };
    measure();
    const rafId = requestAnimationFrame(measure);
    const t1 = setTimeout(measure, 100);
    const t2 = setTimeout(measure, 300);
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      cancelAnimationFrame(rafId);
      clearTimeout(t1);
      clearTimeout(t2);
      ro.disconnect();
    };
  }, []);
  return { ref, width };
}

export default function Sparkline({
  data,
  width = "100%" as const,
  height = 32,
  strokeColor,
  highlightExtremes = false,
  fill = false,
  highlightStretches = false,
  strokeWidth,
}: Props) {
  // 百分比宽度走 ResizeObserver；显式数字宽度直接用
  const usePercent = typeof width === "string" && width.endsWith("%");
  const { ref, width: measuredWidth } = useContainerWidth();
  const renderWidth: number = usePercent ? measuredWidth : (typeof width === "number" ? width : 0);

  if (!data || data.length < 2) {
    const w = typeof width === "number" ? `${width}px` : width;
    return <div ref={ref} style={{ width: w, height }} className="text-[10px] text-slate-300 flex items-center justify-center">—</div>;
  }
  const first = data[0].v;
  const last = data[data.length - 1].v;

  // 专业模式：蓝色底线
  // 普通模式：按首末涨跌选红/绿
  const baseStroke = strokeColor
    || (highlightStretches ? "#3b82f6" /* blue-500 */ : (last >= first ? "#ef4444" : "#22c55e"));
  const lineWidth = strokeWidth ?? (highlightStretches ? 2.2 : 1.5);

  // 极值点（仅普通模式 + highlightExtremes）
  let maxIdx = 0, minIdx = 0;
  data.forEach((p, i) => {
    if (p.v > data[maxIdx].v) maxIdx = i;
    if (p.v < data[minIdx].v) minIdx = i;
  });

  // 专业模式：连续上涨 / 连续下跌 / 最大回撤区间
  const rising = highlightStretches ? findLongestRisingStretch(data) : null;
  const declining = highlightStretches ? findLongestDecliningStretch(data) : null;
  const drawdown = highlightStretches ? findMaxDrawdownRange(data) : null;

  const risingSeries = rising
    ? data.map((p, i) => ({ d: p.d, v: i >= rising[0] && i <= rising[1] ? p.v : null }))
    : null;
  const decliningSeries = declining
    ? data.map((p, i) => ({ d: p.d, v: i >= declining[0] && i <= declining[1] ? p.v : null }))
    : null;

  // 始终给 LineChart 显式 width/height（renderWidth 来自 useLayoutEffect 实测）。
  // 不再用 ResponsiveContainer —— 它在条件渲染下会缓存错误宽度。
  const chart = (
    <LineChart data={data} margin={{ top: 4, right: 2, bottom: 2, left: 2 }}
      width={renderWidth}
      height={height}
    >
        <YAxis hide domain={["auto", "auto"]} />

        {/* 最大回撤：绿色背景区间 */}
        {drawdown && (
          <ReferenceArea
            x1={data[drawdown[0]].d}
            x2={data[drawdown[1]].d}
            fill="#22c55e"
            fillOpacity={0.1}
            stroke="none"
            ifOverflow="extendDomain"
          />
        )}

        {/* 底线 */}
        <Line
          dataKey="v"
          stroke={baseStroke}
          strokeWidth={lineWidth}
          dot={false}
          isAnimationActive={false}
          type="monotone"
          fill={fill ? baseStroke : undefined}
          fillOpacity={fill ? 0.08 : 0}
        />

        {/* 连续上涨区段红色覆盖（专业模式） */}
        {risingSeries && (
          <Line
            data={risingSeries}
            dataKey="v"
            stroke="#ef4444"
            strokeWidth={lineWidth + 0.8}
            dot={false}
            isAnimationActive={false}
            type="monotone"
            connectNulls={false}
          />
        )}

        {/* 连续下跌区段绿色覆盖（专业模式，与上涨对称） */}
        {decliningSeries && (
          <Line
            data={decliningSeries}
            dataKey="v"
            stroke="#22c55e"
            strokeWidth={lineWidth + 0.8}
            dot={false}
            isAnimationActive={false}
            type="monotone"
            connectNulls={false}
          />
        )}

        {/* 极值点（旧 API） */}
        {highlightExtremes && !highlightStretches && (
          <>
            <ReferenceArea
              x1={data[maxIdx].d}
              x2={data[maxIdx].d}
              fill="none"
            />
          </>
        )}
    </LineChart>
  );

  // 百分比宽度：外层占满父容器，等 useLayoutEffect 测到 renderWidth 后再渲染 chart。
  // 没测到前用一个等高的占位 div —— 避免 LineChart 用 width=0 画出半屏鬼影。
  if (usePercent) {
    return (
      <div ref={ref} style={{ width: "100%", minWidth: 0, height }}>
        {renderWidth > 0 ? chart : null}
      </div>
    );
  }
  return (
    <div ref={ref} style={{ width: renderWidth || width, height }}>
      {renderWidth > 0 ? chart : null}
    </div>
  );
}
