"use client";

import { useMemo, useState, type ReactNode } from "react";
import {
  Package,
  TrendingUp,
  TrendingDown,
  CheckCircle2,
  Clock,
  XCircle,
  AlertTriangle,
  Building2,
  Layers,
  ArrowRight,
  PieChart,
  BarChart3,
} from "lucide-react";
import { ShipmentReturnRecord, FakturRecord } from "@/lib/types";
import {
  classifyPhysicalError,
  classifyReasonCategory,
  isApprovedReturn,
  getRecordWarehouse,
  getReturnPbf,
  isRejectedReturn,
} from "@/lib/returns/classify";
import { collectReturnYears, currentYearJakarta, filterReturnsByYear } from "@/lib/returns/dates";
import { extractReturnMonth, extractReturnYear, extractRecordYearMonth } from "@/lib/returns/dates";
import { invoiceDenominatorForMonths, describeInvoiceSources } from "@/lib/returns/invoiceVolume";
import TrendChart, {
  ChartLegend,
  ChartStyleToggle,
  MONTH_FULL,
  useChartStyle,
  type TrendBand,
  type TrendSeries,
} from "./TrendChart";
import YearSelect from "./YearSelect";

/** Kunci pengelompokan teks: huruf kecil + spasi dirapikan ("Human  Error" === "human error"). */
function normalizeGroupKey(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Kelompokkan teks secara case-insensitive & spasi dirapikan.
 * Label tampilan = ejaan asli yang paling sering muncul di kelompok itu.
 */
function groupCaseInsensitive(values: string[]): { name: string; count: number }[] {
  const groups = new Map<string, { count: number; spellings: Map<string, number> }>();
  for (const raw of values) {
    const spelled = raw.replace(/\s+/g, " ").trim();
    const key = normalizeGroupKey(spelled);
    let g = groups.get(key);
    if (!g) {
      g = { count: 0, spellings: new Map() };
      groups.set(key, g);
    }
    g.count++;
    g.spellings.set(spelled, (g.spellings.get(spelled) || 0) + 1);
  }
  return Array.from(groups.values()).map((g) => {
    let best = "";
    let bestCount = -1;
    g.spellings.forEach((c, sp) => {
      if (c > bestCount) {
        best = sp;
        bestCount = c;
      }
    });
    return { name: best, count: g.count };
  });
}

interface OverviewKpiViewProps {
  returns: ShipmentReturnRecord[];
  records?: FakturRecord[];
}

export default function OverviewKpiView({
  returns = [],
  records = [],
}: OverviewKpiViewProps) {
  // ─── Tahun untuk grafik tren bulanan (default = tahun berjalan WIB) ───
  const [trendYear, setTrendYear] = useState<number>(() => currentYearJakarta());
  const availableYears = useMemo(() => collectReturnYears(returns), [returns]);
  const [styleTotal, setStyleTotal] = useChartStyle("fo_chart_style_overview_total");
  const [styleCategory, setStyleCategory] = useChartStyle("fo_chart_style_overview_category");
  const [stylePhysical, setStylePhysical] = useChartStyle("fo_chart_style_overview_physical");

  // ─── Agregasi bulanan tahun terpilih (kasus reject tidak dihitung) ───
  const trend = useMemo(() => {
    const zero = () => Array.from({ length: 12 }, () => 0);
    const mbi = zero();
    const mai = zero();
    const op = zero();
    const ed = zero();
    const damage = zero();
    const salah = zero();
    const kurang = zero();
    const tidakAda = zero();
    const lebih = zero();

    for (const r of filterReturnsByYear(returns, trendYear)) {
      if (isRejectedReturn(r)) continue;
      const m = extractReturnMonth(r);
      if (m < 1 || m > 12) continue;
      const i = m - 1;
      if (getReturnPbf(r) === "MAI") mai[i]++;
      else mbi[i]++;

      const cat = classifyReasonCategory(r.reason);
      if (cat === "ed") ed[i]++;
      else if (cat === "damage") damage[i]++;
      else op[i]++;

      const phys = classifyPhysicalError(r.reason);
      if (phys === "salah") salah[i]++;
      else if (phys === "kurang") kurang[i]++;
      else if (phys === "tidak_ada") tidakAda[i]++;
      else if (phys === "lebih") lebih[i]++;
    }
    const total = mbi.map((v, i) => v + mai[i]);

    // Pita penanda: ED/damage yang baru mulai tercatat di tengah tahun (dihitung dari data).
    const firstIdx = (arr: number[]) => arr.findIndex((v) => v > 0);
    const edFirst = firstIdx(ed);
    const dmgFirst = firstIdx(damage);
    let categoryBand: TrendBand | null = null;
    const starts = [edFirst, dmgFirst].filter((x) => x > 0);
    if (starts.length > 0) {
      const from = Math.min(...starts);
      let note: string;
      if (edFirst > 0 && dmgFirst > 0 && edFirst === dmgFirst) {
        note = `ED dan damage baru tercatat sejak ${MONTH_FULL[from]}`;
      } else if (edFirst > 0 && dmgFirst > 0) {
        note = `ED baru tercatat sejak ${MONTH_FULL[edFirst]}, damage sejak ${MONTH_FULL[dmgFirst]}`;
      } else if (edFirst > 0) {
        note = `ED baru tercatat sejak ${MONTH_FULL[edFirst]}`;
      } else {
        note = `Damage baru tercatat sejak ${MONTH_FULL[dmgFirst]}`;
      }
      categoryBand = { fromIdx: from, toIdx: 11, note };
    }

    return { mbi, mai, total, op, ed, damage, salah, kurang, tidakAda, lebih, categoryBand };
  }, [returns, trendYear]);

  const totalSeries = useMemo<TrendSeries[]>(
    () => [
      { key: "total", label: "Total", color: "#a78bfa", dash: "8 5", strokeWidth: 2, labelPos: "above", stack: false, values: trend.total },
      { key: "mbi", label: "MBI", color: "#3b82f6", labelPos: "below", values: trend.mbi },
      { key: "mai", label: "MAI", color: "#ef4444", dash: "2 3", labelPos: "above", values: trend.mai },
    ],
    [trend]
  );

  const categorySeries = useMemo<TrendSeries[]>(
    () => [
      { key: "op", label: "Operasional", color: "#22d3ee", labelPos: "above", values: trend.op },
      { key: "ed", label: "ED", color: "#f59e0b", dash: "8 5", labelPos: "below", values: trend.ed },
      { key: "damage", label: "Damage", color: "#f472b6", dash: "2 3", labelPos: "above", values: trend.damage },
    ],
    [trend]
  );

  const physicalSeries = useMemo<TrendSeries[]>(() => {
    const base: TrendSeries[] = [
      { key: "salah", label: "Salah", color: "#3b82f6", values: trend.salah },
      { key: "kurang", label: "Kurang", color: "#10b981", values: trend.kurang },
      { key: "tidak_ada", label: "Tidak ada", color: "#f59e0b", values: trend.tidakAda },
      { key: "lebih", label: "Lebih", color: "#a78bfa", values: trend.lebih },
    ];
    // Mode garis: hanya 2 seri dengan total terbesar yang diberi angka di layar (sisanya tetap di <desc>/aria).
    const sum = (vals: (number | null)[]) => vals.reduce<number>((a, v) => a + (v ?? 0), 0);
    const top2 = [...base].sort((a, b) => sum(b.values) - sum(a.values)).slice(0, 2).map((x) => x.key);
    return base.map((x, i) => ({
      ...x,
      showLabels: top2.includes(x.key),
      labelPos: top2[0] === x.key ? "above" : "below",
      dash: i === 1 ? "8 5" : i === 2 ? "2 3" : i === 3 ? "4 3" : undefined,
    }));
  }, [trend]);

  // Aggregate KPIs
  const stats = useMemo(() => {
    let maiCases = 0;
    let mbiCases = 0;
    let resolved = 0;
    let inProgress = 0;
    let pending = 0;
    let reject = 0;
    let openMAI = 0;
    let openMBI = 0;
    let inProgMAI = 0;
    let inProgMBI = 0;

    const rootCauseValues: string[] = [];
    const reasonValues: string[] = [];

    const caseMonths = new Set<string>();
    for (const r of returns) {
      const pbf = getReturnPbf(r);
      const st = (r.status || "").toLowerCase();
      const isRej = isRejectedReturn(r);
      const isRes = st.includes("resolved") || st.includes("selesai");
      const isInProg = st === "in progress";

      const isApproved = isApprovedReturn(r);
      if (isApproved) {
        const cy = extractReturnYear(r);
        const cm = extractReturnMonth(r);
        if (cy && cm >= 1 && cm <= 12) caseMonths.add(`${cy}-${cm}`);
      }
      if (isRej) {
        reject++;
      } else {
        if (pbf.includes("MAI")) {
          if (isApproved) maiCases++;
          if (!isRes) openMAI++;
          if (isInProg) inProgMAI++;
        } else {
          if (isApproved) mbiCases++;
          if (!isRes) openMBI++;
          if (isInProg) inProgMBI++;
        }

        if (isRes) {
          resolved++;
        } else if (isInProg) {
          inProgress++;
        } else {
          pending++;
        }
      }

      // Root Cause
      const rawRc = (r.root_cause || "").trim();
      const rc = (!rawRc || rawRc === "-" || rawRc === "#N/A") ? "Belum Diisi" : rawRc;
      rootCauseValues.push(rc);

      // Reason / Jenis
      const rz = (r.reason || "").trim() || "Lainnya";
      reasonValues.push(rz);
    }

    // Penyebut error rate dihitung PER BULAN (lib/returns/invoiceVolume.ts), hanya bulan yang punya kasus.
    const denom = invoiceDenominatorForMonths(records, caseMonths);
    const invoicesLoaded = denom.loaded;
    const maiInvoicesSum = denom.mai;
    const maiSourceNote = describeInvoiceSources(denom.sources.mai);
    const mbiSourceNote = describeInvoiceSources(denom.sources.mbi);
    const mbiInvoicesSum = denom.mbi;
    const maiInvoices = invoicesLoaded ? maiInvoicesSum : 0;
    const mbiInvoices = invoicesLoaded ? mbiInvoicesSum : 0;

    const totApproved = maiCases + mbiCases;
    const totInvoices = maiInvoices + mbiInvoices;
    const rateMAI = maiInvoices > 0 ? (maiCases / maiInvoices) * 100 : null;
    const rateMBI = mbiInvoices > 0 ? (mbiCases / mbiInvoices) * 100 : null;
    const rateTot = totInvoices > 0 ? (totApproved / totInvoices) * 100 : null;
    const openCases = openMAI + openMBI;
    const resolutionRate = totApproved > 0 ? Number(((resolved / totApproved) * 100).toFixed(1)) : 0;

    // Sort breakdowns
    const rootCauses = groupCaseInsensitive(rootCauseValues)
      .map(({ name, count }) => ({
        name,
        count,
        pct: returns.length > 0 ? Number(((count / returns.length) * 100).toFixed(1)) : 0,
      }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 6);

    const reasons = groupCaseInsensitive(reasonValues)
      .map(({ name, count }) => ({
        name,
        count,
        pct: returns.length > 0 ? Number(((count / returns.length) * 100).toFixed(1)) : 0,
      }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 6);

    return {
      totCases: returns.length,
      totApproved,
      maiCases,
      mbiCases,
      resolved,
      inProgress,
      pending,
      reject,
      openCases,
      openMAI,
      openMBI,
      inProgMAI,
      inProgMBI,
      resolutionRate,
      invoicesLoaded,
      maiInvoices,
      mbiInvoices,
      maiSourceNote,
      mbiSourceNote,
      totInvoices,
      rateMAI,
      rateMBI,
      rateTot,
      rootCauses,
      reasons,
    };
  }, [returns, records]);

  return (
    <div className="space-y-5">
      {/* Top 6 Metric Cards matching Apps Script layout */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {/* Card 1: TOTAL CASES MAI */}
        <div className="relative overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs p-3.5 flex flex-col justify-between">
          <div className="absolute top-0 left-0 right-0 h-1 bg-red-500" />
          <div className="text-[10px] font-mono font-bold tracking-wider text-slate-500 dark:text-slate-400 uppercase">
            TOTAL CASES MAI
          </div>
          <div className="my-1.5">
            <span className="text-2xl font-black text-rose-600 dark:text-rose-400 font-mono">
              {stats.maiCases.toLocaleString("id-ID")}
            </span>
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 font-medium truncate">
            {stats.invoicesLoaded ? `dari ${stats.maiInvoices.toLocaleString("id-ID")} invoice` : "memuat data faktur…"}
          </div>
        </div>

        {/* Card 2: TOTAL CASES MBI */}
        <div className="relative overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs p-3.5 flex flex-col justify-between">
          <div className="absolute top-0 left-0 right-0 h-1 bg-blue-500" />
          <div className="text-[10px] font-mono font-bold tracking-wider text-slate-500 dark:text-slate-400 uppercase">
            TOTAL CASES MBI
          </div>
          <div className="my-1.5">
            <span className="text-2xl font-black text-blue-600 dark:text-blue-400 font-mono">
              {stats.mbiCases.toLocaleString("id-ID")}
            </span>
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 font-medium truncate">
            {stats.invoicesLoaded ? `dari ${stats.mbiInvoices.toLocaleString("id-ID")} invoice` : "memuat data faktur…"}
          </div>
        </div>

        {/* Card 3: ERROR RATE MAI */}
        <div className="relative overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs p-3.5 flex flex-col justify-between">
          <div className="absolute top-0 left-0 right-0 h-1 bg-red-500" />
          <div className="text-[10px] font-mono font-bold tracking-wider text-slate-500 dark:text-slate-400 uppercase">
            ERROR RATE MAI
          </div>
          <div className="my-1.5">
            <span className="text-2xl font-black text-rose-600 dark:text-rose-400 font-mono">
              {stats.rateMAI !== null ? `${stats.rateMAI.toFixed(2)}%` : "-"}
            </span>
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 font-medium">
            Approve only
          </div>
          {stats.maiSourceNote && (
            <div className="mt-1 text-[10px] leading-snug text-slate-500 dark:text-slate-400">{stats.maiSourceNote}</div>
          )}
        </div>

        {/* Card 4: ERROR RATE MBI */}
        <div className="relative overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs p-3.5 flex flex-col justify-between">
          <div className="absolute top-0 left-0 right-0 h-1 bg-blue-500" />
          <div className="text-[10px] font-mono font-bold tracking-wider text-slate-500 dark:text-slate-400 uppercase">
            ERROR RATE MBI
          </div>
          <div className="my-1.5">
            <span className="text-2xl font-black text-blue-600 dark:text-blue-400 font-mono">
              {stats.rateMBI !== null ? `${stats.rateMBI.toFixed(2)}%` : "-"}
            </span>
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 font-medium">
            Approve only
          </div>
          {stats.mbiSourceNote && (
            <div className="mt-1 text-[10px] leading-snug text-slate-500 dark:text-slate-400">{stats.mbiSourceNote}</div>
          )}
        </div>

        {/* Card 5: IN PROGRESS */}
        <div className="relative overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs p-3.5 flex flex-col justify-between">
          <div className="absolute top-0 left-0 right-0 h-1 bg-blue-500" />
          <div className="text-[10px] font-mono font-bold tracking-wider text-slate-500 dark:text-slate-400 uppercase">
            IN PROGRESS
          </div>
          <div className="my-1.5">
            <span className="text-2xl font-black text-blue-600 dark:text-blue-400 font-mono">
              {stats.inProgress}
            </span>
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 font-medium truncate">
            {stats.inProgress > 0 ? `MAI: ${stats.inProgMAI} • MBI: ${stats.inProgMBI}` : "0 antrean kirim"}
          </div>
        </div>

        {/* Card 6: RESOLVED */}
        <div className="relative overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs p-3.5 flex flex-col justify-between">
          <div className="absolute top-0 left-0 right-0 h-1 bg-emerald-500" />
          <div className="text-[10px] font-mono font-bold tracking-wider text-slate-500 dark:text-slate-400 uppercase">
            RESOLVED
          </div>
          <div className="my-1.5">
            <span className="text-2xl font-black text-emerald-600 dark:text-emerald-400 font-mono">
              {stats.resolved.toLocaleString("id-ID")}
            </span>
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 font-medium truncate">
            {stats.resolutionRate}% resolution rate
          </div>
        </div>
      </div>

      {/* Visual Breakdown Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Root Cause Distribution */}
        <div className="p-5 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-xs space-y-4">
          <div className="flex items-center justify-between border-b border-zinc-100 dark:border-zinc-800 pb-3">
            <div className="flex items-center gap-2">
              <PieChart className="w-4 h-4 text-purple-500" />
              <h3 className="text-sm font-bold text-zinc-900 dark:text-white">
                Distribusi Akar Masalah (Root Cause)
              </h3>
            </div>
            <span className="text-xs font-mono font-bold text-zinc-400">Analisis</span>
          </div>

          <div className="space-y-3">
            {stats.rootCauses.map((rc, idx) => (
              <div key={rc.name} className="space-y-1">
                <div className="flex items-center justify-between text-xs font-medium">
                  <span className="font-semibold text-zinc-900 dark:text-zinc-100">{rc.name}</span>
                  <div className="flex items-center gap-2 font-mono text-[11px]">
                    <span className="font-bold text-zinc-800 dark:text-zinc-200">{rc.count} kasus</span>
                    <span className="text-zinc-400">({rc.pct}%)</span>
                  </div>
                </div>
                <div className="w-full h-1.5 rounded-full bg-zinc-100 dark:bg-zinc-800 overflow-hidden">
                  <div
                    className="h-full bg-blue-600 rounded-full"
                    style={{ width: `${Math.min(100, rc.pct)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Jenis Masalah Distribution */}
        <div className="p-5 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-xs space-y-4">
          <div className="flex items-center justify-between border-b border-zinc-100 dark:border-zinc-800 pb-3">
            <div className="flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-blue-500" />
              <h3 className="text-sm font-bold text-zinc-900 dark:text-white">
                Jenis Masalah / Komplain Terbanyak
              </h3>
            </div>
            <span className="text-xs font-mono font-bold text-zinc-400">Kategori</span>
          </div>

          <div className="space-y-3">
            {stats.reasons.map((rz, idx) => (
              <div key={rz.name} className="space-y-1">
                <div className="flex items-center justify-between text-xs font-medium">
                  <span className="font-semibold text-zinc-900 dark:text-zinc-100">{rz.name}</span>
                  <div className="flex items-center gap-2 font-mono text-[11px]">
                    <span className="font-bold text-zinc-800 dark:text-zinc-200">{rz.count} kasus</span>
                    <span className="text-zinc-400">({rz.pct}%)</span>
                  </div>
                </div>
                <div className="w-full h-1.5 rounded-full bg-zinc-100 dark:bg-zinc-800 overflow-hidden">
                  <div
                    className="h-full bg-emerald-600 rounded-full"
                    style={{ width: `${Math.min(100, rz.pct)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* ─── TREN BULANAN (Jan–Des tahun terpilih) ─── */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <div className="flex items-center gap-2">
          <TrendingUp className="w-4 h-4 text-indigo-500" />
          <h3 className="text-sm font-bold text-zinc-900 dark:text-white">Tren Bulanan {trendYear}</h3>
          <span className="text-[11px] text-zinc-500 dark:text-slate-400">kasus reject tidak dihitung</span>
        </div>
        <YearSelect value={trendYear} years={availableYears} onChange={setTrendYear} />
      </div>

      <OverviewTrendCard
        title="Tren total kasus per bulan"
        subtitle="Semua jenis kasus (operasional, ED, damage), kasus reject tidak dihitung"
        chartStyle={styleTotal}
        onChartStyle={setStyleTotal}
        legend={[
          { label: "Total", color: "#a78bfa", note: "putus-putus" },
          { label: "MBI", color: "#3b82f6", note: "garis penuh" },
          { label: "MAI", color: "#ef4444", note: "titik-titik" },
        ]}
      >
        <TrendChart
          idPrefix="overview-total-trend"
          title={`Tren total kasus shipment error per bulan ${trendYear}: total, MBI dan MAI`}
          series={totalSeries}
          chartStyle={styleTotal}
          unit="kasus"
          describeMonth={(i) => `${MONTH_FULL[i]}: total ${trend.total[i]}, MBI ${trend.mbi[i]}, MAI ${trend.mai[i]} kasus`}
        />
      </OverviewTrendCard>

      <OverviewTrendCard
        title="Tren per jenis kasus"
        subtitle="Operasional gudang vs ED (kadaluarsa) vs damage (rusak)"
        chartStyle={styleCategory}
        onChartStyle={setStyleCategory}
        legend={[
          { label: "Operasional", color: "#22d3ee", note: "garis penuh" },
          { label: "ED", color: "#f59e0b", note: "putus-putus" },
          { label: "Damage", color: "#f472b6", note: "titik-titik" },
        ]}
      >
        <TrendChart
          idPrefix="overview-category-trend"
          title={`Tren kasus per jenis ${trendYear}: operasional, ED, damage`}
          series={categorySeries}
          chartStyle={styleCategory}
          unit="kasus"
          band={trend.categoryBand}
          describeMonth={(i) => `${MONTH_FULL[i]}: Operasional ${trend.op[i]}, ED ${trend.ed[i]}, Damage ${trend.damage[i]} kasus`}
        />
      </OverviewTrendCard>

      <OverviewTrendCard
        title="Tren jenis kesalahan fisik"
        subtitle="Fisik yang dikirim salah, kurang, tidak ada, lebih"
        chartStyle={stylePhysical}
        onChartStyle={setStylePhysical}
        legend={physicalSeries.map((x) => ({ label: x.label, color: x.color }))}
        footnote={
          stylePhysical === "line"
            ? "Di layar hanya 2 garis teratas yang diberi angka supaya tidak bertumpuk. Angka semua garis tetap ada di keterangan grafik dan muncul saat bulan dipilih."
            : undefined
        }
      >
        <TrendChart
          idPrefix="overview-physical-trend"
          title={`Tren jenis kesalahan fisik ${trendYear}: fisik dikirim salah, kurang, tidak ada, lebih`}
          series={physicalSeries}
          chartStyle={stylePhysical}
          unit="kasus"
          describeMonth={(i) =>
            `${MONTH_FULL[i]}: salah ${trend.salah[i]}, kurang ${trend.kurang[i]}, tidak ada ${trend.tidakAda[i]}, lebih ${trend.lebih[i]} kasus`
          }
        />
      </OverviewTrendCard>
    </div>
  );
}

function OverviewTrendCard({
  title,
  subtitle,
  chartStyle,
  onChartStyle,
  legend,
  footnote,
  children,
}: {
  title: string;
  subtitle: string;
  chartStyle: "line" | "bar";
  onChartStyle: (s: "line" | "bar") => void;
  legend: { label: string; color: string; note?: string }[];
  footnote?: string;
  children: ReactNode;
}) {
  return (
    <div className="p-5 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-xs space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-zinc-100 dark:border-zinc-800 pb-3">
        <div>
          <h3 className="text-sm font-bold text-zinc-900 dark:text-white">{title}</h3>
          <p className="text-[11px] text-zinc-500 dark:text-slate-400 mt-0.5">{subtitle}</p>
        </div>
        <ChartStyleToggle value={chartStyle} onChange={onChartStyle} />
      </div>
      <ChartLegend series={chartStyle === "line" ? legend : legend.map((l) => ({ label: l.label, color: l.color }))} />
      {children}
      {footnote && <p className="text-[11px] text-zinc-500 dark:text-slate-400">{footnote}</p>}
    </div>
  );
}
