"use client";

/** Pemilih tahun kecil untuk laporan bulanan/mingguan Shipment Error. */
export default function YearSelect({
  value,
  years,
  onChange,
  className = "",
}: {
  value: number;
  years: number[];
  onChange: (year: number) => void;
  className?: string;
}) {
  return (
    <label className={`flex items-center gap-1.5 text-[11px] font-bold text-zinc-600 dark:text-slate-400 ${className}`}>
      <span>Tahun</span>
      <select
        value={value}
        onChange={(e) => onChange(parseInt(e.target.value, 10))}
        className="px-2 py-1 rounded-lg bg-zinc-100 dark:bg-slate-950 border border-zinc-200 dark:border-slate-800 text-zinc-900 dark:text-white text-[11px] font-black cursor-pointer"
      >
        {years.map((y) => (
          <option key={y} value={y} className="bg-white dark:bg-slate-900 text-zinc-900 dark:text-white">
            {y}
          </option>
        ))}
      </select>
    </label>
  );
}
