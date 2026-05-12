"use client";
import { LineChart, Line, ResponsiveContainer, ReferenceDot, YAxis } from "recharts";

export interface SparkPoint { d: string; v: number }

interface Props {
  data: SparkPoint[];
  width?: number | `${number}%`;
  height?: number;
  strokeColor?: string; // 主线条
  /** 是否在最高点画红色加粗点 + 最低点绿色加粗点 */
  highlightExtremes?: boolean;
  /** 是否填充渐变 */
  fill?: boolean;
}

export default function Sparkline({
  data,
  width = "100%" as const,
  height = 32,
  strokeColor,
  highlightExtremes = false,
  fill = false,
}: Props) {
  if (!data || data.length < 2) {
    const w = typeof width === "number" ? `${width}px` : width;
    return <div style={{ width: w, height }} className="text-[10px] text-slate-300 flex items-center justify-center">—</div>;
  }
  // 用首末判断涨跌色
  const first = data[0].v;
  const last = data[data.length - 1].v;
  const stroke = strokeColor || (last >= first ? "#ef4444" /* red-500 */ : "#22c55e" /* green-500 */);

  // 找极值
  let maxIdx = 0, minIdx = 0;
  data.forEach((p, i) => {
    if (p.v > data[maxIdx].v) maxIdx = i;
    if (p.v < data[minIdx].v) minIdx = i;
  });

  return (
    <ResponsiveContainer width={width} height={height}>
      <LineChart data={data} margin={{ top: 4, right: 2, bottom: 2, left: 2 }}>
        <YAxis hide domain={["auto", "auto"]} />
        <Line
          dataKey="v"
          stroke={stroke}
          strokeWidth={1.5}
          dot={false}
          isAnimationActive={false}
          type="monotone"
          fill={fill ? stroke : undefined}
          fillOpacity={fill ? 0.1 : 0}
        />
        {highlightExtremes && (
          <>
            <ReferenceDot x={data[maxIdx].d} y={data[maxIdx].v} r={3} fill="#ef4444" stroke="#fff" strokeWidth={1} ifOverflow="extendDomain" />
            <ReferenceDot x={data[minIdx].d} y={data[minIdx].v} r={3} fill="#22c55e" stroke="#fff" strokeWidth={1} ifOverflow="extendDomain" />
          </>
        )}
      </LineChart>
    </ResponsiveContainer>
  );
}
