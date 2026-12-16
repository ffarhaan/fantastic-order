"use client";

import { useEffect, useMemo, useState } from "react";

/**
 * Grafik tren bulanan bersama (garis + batang bertumpuk) untuk modul Shipment Error.
 * - Semua nilai ditulis sebagai <text> di dalam SVG (terbaca tanpa hover).
 * - <title>/<desc> berisi angka setiap bulan; setiap grup bulan bisa difokus (Tab)
 *   dengan aria-label berisi angka bulan tersebut.
 */

export type ChartStyle = "line" | "bar";

export const MONTH_SHORT = ["JAN", "FEB", "MAR", "APR", "MEI", "JUN", "JUL", "AGU", "SEP", "OKT", "NOV", "DES"];
export const MONTH_FULL = [
  "Januari", "Februari", "Maret", "April", "Mei", "Juni",
  "Juli", "Agustus", "September", "Oktober", "November", "Desember",
];

export interface TrendSeries {
  key: string;
  label: string;
  color: string;
  /** stroke-dasharray untuk mode garis, mis. "8 5" (putus-putus) atau "2 3" (titik-titik). */
  dash?: string;
  /** Satu nilai per bulan (12). null = tidak ada data (titik dilewati). */
  values: (number | null)[];
  /** Posisi angka di mode garis. */
  labelPos?: "above" | "below";
  /** Tulis angka di layar pada mode garis (default true). Angka tetap ada di <desc>/aria. */
  showLabels?: boolean;
  /** Ikut ditumpuk di mode batang (default true). Seri "Total" sebaiknya false. */
  stack?: boolean;
  strokeWidth?: number;
}

export interface TrendBand {
  fromIdx: number;
  toIdx: number;
  note: string;
}

interface TrendChartProps {
  idPrefix: string;
  title: string;
  series: TrendSeries[];
  chartStyle: ChartStyle;
  /** "stack" = batang bertumpuk (default); "group" = batang berdampingan (untuk persentase). */
  barMode?: "stack" | "group";
  formatValue?: (v: number) => string;
  unit?: string;
  /** Teks deskripsi per bulan (untuk <desc> & aria-label). Default dibangun dari seri. */
  describeMonth?: (idx: number) => string;
  onMonthClick?: (idx: number) => void;
  onMonthHover?: (idx: number | null) => void;
  /** Sembunyikan tooltip bawaan (bila induk punya tooltip sendiri lewat onMonthHover). */
  hideTooltip?: boolean;
  band?: TrendBand | null;
  className?: string;
}

const VB_W = 760;
const VB_H = 290;
const PLOT_L = 50;
const PLOT_R = 740;
const PLOT_T = 38;
const PLOT_B = 250;
const AXIS_LABEL_Y = 274;

function niceScale(maxVal: number, ticks = 4): { max: number; step: number } {
  if (!isFinite(maxVal) || maxVal <= 0) return { max: ticks, step: 1 };
  const rough = maxVal / ticks;
  const mag = Math.pow(10, Math.floor(Math.log10(rough)));
  const norm = rough / mag;
  const nice = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  const step = nice * mag;
  return { max: step * Math.ceil(maxVal / step), step };
}

const defaultFormat = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(2));

export function useChartStyle(storageKey: string, initial: ChartStyle = "line"): [ChartStyle, (s: ChartStyle) => void] {
  const [style, setStyle] = useState<ChartStyle>(initial);
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(storageKey);
      if (saved === "line" || saved === "bar") setStyle(saved);
    } catch {}
  }, [storageKey]);
  const update = (s: ChartStyle) => {
    setStyle(s);
    try {
      // Hanya preferensi tampilan (bukan data faktur / status cetak).
      window.localStorage.setItem(storageKey, s);
    } catch {}
  };
  return [style, update];
}

export function ChartStyleToggle({ value, onChange }: { value: ChartStyle; onChange: (s: ChartStyle) => void }) {
  return (
    <div
      role="group"
      aria-label="Jenis grafik"
      className="flex items-center p-0.5 rounded-xl bg-zinc-100 dark:bg-slate-950 border border-zinc-200 dark:border-slate-800 text-[11px] font-bold"
    >
      {(["line", "bar"] as const).map((s) => (
        <button
          key={s}
          type="button"
          aria-pressed={value === s}
          onClick={() => onChange(s)}
          className={`px-2.5 py-1 rounded-lg transition-all cursor-pointer ${
            value === s
              ? "bg-indigo-600 text-white shadow-xs font-black"
              : "text-zinc-600 dark:text-slate-400 hover:text-black dark:hover:text-white"
          }`}
        >
          {s === "line" ? "Garis" : "Batang"}
        </button>
      ))}
    </div>
  );
}

export function ChartLegend({ series }: { series: { label: string; color: string; dash?: string; note?: string }[] }) {
  return (
    <div className="flex flex-wrap items-center gap-4 text-[11px] text-zinc-600 dark:text-slate-300">
      {series.map((s) => (
        <span key={s.label} className="flex items-center gap-1.5">
          <span className="inline-block w-2.5 h-2.5 rounded-sm" style={{ background: s.color }} />
          {s.label}
          {s.note && <em className="not-italic text-zinc-400 dark:text-slate-500">({s.note})</em>}
        </span>
      ))}
    </div>
  );
}

export default function TrendChart({
  idPrefix,
  title,
  series,
  chartStyle,
  barMode = "stack",
  formatValue = defaultFormat,
  unit,
  describeMonth,
  onMonthClick,
  onMonthHover,
  hideTooltip = false,
  band = null,
  className = "",
}: TrendChartProps) {
  const [hovered, setHovered] = useState<number | null>(null);

  const setHover = (idx: number | null) => {
    setHovered(idx);
    onMonthHover?.(idx);
  };

  const monthCount = 12;
  const bandW = (PLOT_R - PLOT_L) / monthCount;
  const xCenter = (i: number) => PLOT_L + (i + 0.5) * bandW;

  const stackSeries = useMemo(() => series.filter((s) => s.stack !== false), [series]);

  const describe = useMemo(() => {
    return (idx: number) => {
      if (describeMonth) return describeMonth(idx);
      const parts = series.map((s) => {
        const v = s.values[idx];
        return `${s.label} ${v === null || v === undefined ? "-" : formatValue(v)}`;
      });
      return `${MONTH_FULL[idx]}: ${parts.join(", ")}${unit ? ` ${unit}` : ""}`;
    };
  }, [describeMonth, series, formatValue, unit]);

  const { yMax, yStep } = useMemo(() => {
    let maxVal = 0;
    if (chartStyle === "bar" && barMode === "stack") {
      for (let i = 0; i < monthCount; i++) {
        const sum = stackSeries.reduce((acc, s) => acc + (s.values[i] ?? 0), 0);
        maxVal = Math.max(maxVal, sum);
      }
    } else {
      const src = chartStyle === "bar" ? stackSeries : series;
      for (const s of src) for (const v of s.values) if (v !== null && v !== undefined) maxVal = Math.max(maxVal, v);
    }
    // Ruang ekstra 10% supaya angka di atas titik/batang tidak terpotong.
    const scale = niceScale(maxVal * 1.1);
    return { yMax: scale.max, yStep: scale.step };
  }, [chartStyle, barMode, series, stackSeries]);

  const yPos = (v: number) => PLOT_B - (v / (yMax || 1)) * (PLOT_B - PLOT_T);

  const ticks: number[] = [];
  for (let t = 0; t <= yMax + 1e-9; t += yStep) ticks.push(Number(t.toFixed(6)));

  const titleId = `${idPrefix}-title`;
  const descId = `${idPrefix}-desc`;
  const descText = Array.from({ length: monthCount }, (_, i) => `${describe(i)}.`).join(" ") + (band ? ` Catatan: ${band.note}.` : "");

  const linePath = (s: TrendSeries) => {
    let d = "";
    let pen = false;
    s.values.forEach((v, i) => {
      if (v === null || v === undefined) {
        pen = false;
        return;
      }
      d += `${pen ? " L" : " M"}${xCenter(i).toFixed(1)},${yPos(v).toFixed(1)}`;
      pen = true;
    });
    return d.trim();
  };

  const bandRect = band
    ? {
        x: PLOT_L + band.fromIdx * bandW,
        w: (band.toIdx - band.fromIdx + 1) * bandW,
      }
    : null;

  return (
    <div className={`relative w-full select-none ${className}`}>
      <svg
        viewBox={`0 0 ${VB_W} ${VB_H}`}
        role="img"
        aria-labelledby={`${titleId} ${descId}`}
        className="block w-full max-w-[920px] mx-auto h-auto overflow-visible"
      >
        <title id={titleId}>{title}</title>
        <desc id={descId}>{descText}</desc>

        {/* Grid & sumbu Y */}
        {ticks.map((t) => (
          <g key={t} aria-hidden="true">
            <line
              x1={PLOT_L}
              x2={PLOT_R}
              y1={yPos(t)}
              y2={yPos(t)}
              stroke="currentColor"
              className="text-zinc-200 dark:text-slate-800"
              strokeDasharray="3 3"
            />
            <text x={PLOT_L - 8} y={yPos(t) + 4} textAnchor="end" fontSize="11" className="fill-zinc-400 dark:fill-slate-500">
              {formatValue(t)}
            </text>
          </g>
        ))}

        {/* Pita penanda periode (mis. kategori baru tercatat) */}
        {bandRect && band && (
          <g aria-hidden="true">
            <rect x={bandRect.x} y={PLOT_T} width={bandRect.w} height={PLOT_B - PLOT_T} fill="#f59e0b" opacity="0.08" />
            <text
              x={bandRect.x + bandRect.w / 2 > VB_W / 2 ? bandRect.x + bandRect.w : bandRect.x + 4}
              y={PLOT_T - 22}
              textAnchor={bandRect.x + bandRect.w / 2 > VB_W / 2 ? "end" : "start"}
              fontSize="10"
              fill="#f59e0b"
            >
              {band.note}
            </text>
          </g>
        )}

        {/* Sorotan bulan yang di-hover/fokus */}
        {hovered !== null && (
          <rect
            aria-hidden="true"
            x={PLOT_L + hovered * bandW}
            y={PLOT_T}
            width={bandW}
            height={PLOT_B - PLOT_T}
            className="fill-indigo-500/10"
          />
        )}

        {/* Garis */}
        {chartStyle === "line" &&
          series.map((s) => (
            <path
              key={s.key}
              aria-hidden="true"
              d={linePath(s)}
              fill="none"
              stroke={s.color}
              strokeWidth={s.strokeWidth ?? 2.5}
              strokeDasharray={s.dash}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ))}

        {/* Grup per bulan: titik/batang + angka + label sumbu X */}
        {Array.from({ length: monthCount }, (_, i) => {
          const cx = xCenter(i);
          const label = describe(i);
          const interactive = !!onMonthClick;
          return (
            <g
              key={i}
              tabIndex={0}
              role={interactive ? "button" : undefined}
              aria-label={label}
              className={`outline-none ${interactive ? "cursor-pointer" : ""}`}
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(null)}
              onClick={interactive ? () => onMonthClick?.(i) : undefined}
              onKeyDown={(e) => {
                if (!interactive) return;
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onMonthClick?.(i);
                }
              }}
            >
              {/* Area target hover/klik satu kolom bulan */}
              <rect
                x={PLOT_L + i * bandW + 1}
                y={PLOT_T - 30}
                width={bandW - 2}
                height={AXIS_LABEL_Y - PLOT_T + 36}
                fill="transparent"
                stroke={hovered === i ? "#818cf8" : "transparent"}
                strokeOpacity="0.5"
                rx="6"
              />

              {chartStyle === "line" &&
                series.map((s) => {
                  const v = s.values[i];
                  if (v === null || v === undefined) return null;
                  const cy = yPos(v);
                  const below = s.labelPos === "below";
                  return (
                    <g key={s.key}>
                      <circle
                        cx={cx}
                        cy={cy}
                        r={hovered === i ? 5.5 : 4}
                        fill={s.color}
                        strokeWidth="2"
                        className="stroke-white dark:stroke-slate-900"
                      />
                      {s.showLabels !== false && (
                        <text
                          x={cx}
                          y={below ? cy + 16 : cy - 9}
                          textAnchor="middle"
                          fontSize="10.5"
                          fontWeight="700"
                          fill={s.color}
                        >
                          {formatValue(v)}
                        </text>
                      )}
                    </g>
                  );
                })}

              {chartStyle === "bar" && barMode === "stack" && (() => {
                const barW = Math.min(36, bandW * 0.62);
                let acc = 0;
                const segs = stackSeries.map((s) => {
                  const v = s.values[i] ?? 0;
                  const y0 = yPos(acc);
                  acc += v;
                  const y1 = yPos(acc);
                  return { s, v, y: y1, h: Math.max(0, y0 - y1) };
                });
                const total = acc;
                return (
                  <g>
                    {segs.map(({ s, v, y, h }) =>
                      v > 0 ? (
                        <g key={s.key}>
                          <rect x={cx - barW / 2} y={y} width={barW} height={h} fill={s.color} rx="2" />
                          {h >= 14 && (
                            <text
                              x={cx}
                              y={y + h / 2 + 3.5}
                              textAnchor="middle"
                              fontSize="9.5"
                              fontWeight="700"
                              fill="#0b1120"
                            >
                              {formatValue(v)}
                            </text>
                          )}
                        </g>
                      ) : null
                    )}
                    <text
                      x={cx}
                      y={yPos(total) - 6}
                      textAnchor="middle"
                      fontSize="11"
                      fontWeight="700"
                      className="fill-zinc-900 dark:fill-slate-50"
                    >
                      {formatValue(total)}
                    </text>
                  </g>
                );
              })()}

              {chartStyle === "bar" && barMode === "group" && (() => {
                const n = Math.max(1, stackSeries.length);
                const groupW = bandW * 0.8;
                const barW = groupW / n;
                return (
                  <g>
                    {stackSeries.map((s, si) => {
                      const v = s.values[i];
                      if (v === null || v === undefined) return null;
                      const x = cx - groupW / 2 + si * barW;
                      const y = yPos(v);
                      return (
                        <g key={s.key}>
                          <rect x={x + 1} y={y} width={barW - 2} height={Math.max(0, PLOT_B - y)} fill={s.color} rx="2" />
                          <text x={x + barW / 2} y={y - 5} textAnchor="middle" fontSize="9" fontWeight="700" fill={s.color}>
                            {formatValue(v)}
                          </text>
                        </g>
                      );
                    })}
                  </g>
                );
              })()}

              <text
                x={cx}
                y={AXIS_LABEL_Y}
                textAnchor="middle"
                fontSize="11"
                className={hovered === i ? "fill-indigo-500 dark:fill-indigo-300 font-bold" : "fill-zinc-500 dark:fill-slate-400"}
              >
                {MONTH_SHORT[i]}
              </text>
            </g>
          );
        })}
      </svg>

      {!hideTooltip && hovered !== null && (
        <div className="absolute z-20 top-1 left-1/2 -translate-x-1/2 px-3 py-2 rounded-xl bg-slate-900/95 text-white border border-slate-700 shadow-xl text-[11px] font-mono pointer-events-none backdrop-blur-md whitespace-nowrap">
          {describe(hovered)}
        </div>
      )}
    </div>
  );
}
