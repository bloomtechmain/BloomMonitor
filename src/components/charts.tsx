"use client";

import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

export const SERIES = ["#3f6fa8", "#5e9a6a", "#c08a2e", "#b3563f", "#7a6aa8", "#4b98a6", "#a3638c", "#8c8f3c"];

const axis = { stroke: "var(--color-muted)", fontSize: 11, tickLine: false, axisLine: false } as const;
const tooltip = {
  contentStyle: { background: "var(--color-panel)", border: "1px solid var(--color-line)", borderRadius: 2, fontSize: 12 },
  labelStyle: { color: "var(--color-fg)" },
};
const usd = (v: number) => `$${v.toLocaleString("en-US", { maximumFractionDigits: v < 10 ? 2 : 0 })}`;

/** Daily cost stacked by a series key (account or service). rows: { day, series, total }. */
export function StackedDailyCost({ rows, height = 260 }: { rows: { day: string; series: string; total: number }[]; height?: number }) {
  const series = [...new Set(rows.map((r) => r.series))];
  const byDay = new Map<string, Record<string, number | string>>();
  for (const r of rows) {
    const d = byDay.get(r.day) ?? { day: r.day.slice(5) };
    d[r.series] = ((d[r.series] as number) ?? 0) + r.total;
    byDay.set(r.day, d);
  }
  const data = [...byDay.values()];
  if (!data.length) return <p className="py-10 text-center text-[13px] text-muted">No cost data yet.</p>;

  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
        <CartesianGrid stroke="var(--color-line)" vertical={false} />
        <XAxis dataKey="day" {...axis} />
        <YAxis {...axis} tickFormatter={usd} width={56} />
        <Tooltip {...tooltip} formatter={(v) => usd(Number(v))} cursor={{ fill: "var(--color-line)", opacity: 0.4 }} />
        <Legend wrapperStyle={{ fontSize: 12 }} />
        {series.map((s, i) => (
          <Bar key={s} dataKey={s} stackId="a" fill={SERIES[i % SERIES.length]} maxBarSize={28} />
        ))}
      </BarChart>
    </ResponsiveContainer>
  );
}

export function MetricChart({
  points,
  unit,
  threshold,
}: {
  points: { ts: string; value: number }[];
  unit: string;
  threshold?: number;
}) {
  const data = points.map((p) => ({
    t: new Date(p.ts).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }),
    v: Math.round(p.value * 100) / 100,
  }));
  return (
    <ResponsiveContainer width="100%" height={180}>
      <AreaChart data={data} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
        <CartesianGrid stroke="var(--color-line)" vertical={false} />
        <XAxis dataKey="t" {...axis} minTickGap={40} />
        <YAxis {...axis} width={48} />
        <Tooltip {...tooltip} formatter={(v) => [`${v}${unit}`, "value"]} />
        {threshold != null && <ReferenceLine y={threshold} stroke="var(--color-bad)" strokeDasharray="4 4" />}
        <Area type="monotone" dataKey="v" stroke={SERIES[0]} fill={SERIES[0]} fillOpacity={0.12} strokeWidth={1.5} dot={false} isAnimationActive={false} />
      </AreaChart>
    </ResponsiveContainer>
  );
}
