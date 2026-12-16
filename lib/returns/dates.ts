import type { ShipmentReturnRecord, FakturRecord } from "@/lib/types";

const JAKARTA_TZ = "Asia/Jakarta";

let jakartaDateFmt: Intl.DateTimeFormat | null = null;
function getJakartaDateFmt(): Intl.DateTimeFormat {
  if (!jakartaDateFmt) {
    // en-CA menghasilkan format YYYY-MM-DD.
    jakartaDateFmt = new Intl.DateTimeFormat("en-CA", {
      timeZone: JAKARTA_TZ,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  }
  return jakartaDateFmt;
}

/**
 * Tanggal kalender hari ini di zona Asia/Jakarta (WIB) sebagai "YYYY-MM-DD".
 * Pengganti `new Date().toISOString().split("T")[0]` yang memakai UTC
 * (antara 00:00–07:00 WIB menghasilkan tanggal kemarin).
 */
export function todayJakarta(date: Date = new Date()): string {
  const parts = getJakartaDateFmt().formatToParts(date);
  const y = parts.find((p) => p.type === "year")?.value ?? "";
  const m = parts.find((p) => p.type === "month")?.value ?? "";
  const d = parts.find((p) => p.type === "day")?.value ?? "";
  return `${y}-${m}-${d}`;
}

/** Tahun berjalan menurut WIB. */
export function currentYearJakarta(): number {
  return parseInt(todayJakarta().slice(0, 4), 10);
}

/** Bulan berjalan (1-12) menurut WIB. */
export function currentMonthJakarta(): number {
  return parseInt(todayJakarta().slice(5, 7), 10);
}

/** Parse tahun & bulan dari string tanggal (YYYY-MM-DD, DD/MM/YYYY, atau format Date lain). */
export function parseYearMonth(dateStr?: string | null): { year: number; month: number } | null {
  if (!dateStr) return null;
  const s = String(dateStr).trim();
  if (!s || s === "-" || s === "#N/A") return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso) {
    const year = parseInt(iso[1], 10);
    const month = parseInt(iso[2], 10);
    return month >= 1 && month <= 12 ? { year, month } : null;
  }
  const dmy = /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/.exec(s);
  if (dmy) {
    const year = parseInt(dmy[3], 10);
    const month = parseInt(dmy[2], 10);
    return month >= 1 && month <= 12 ? { year, month } : null;
  }
  const d = new Date(s);
  if (!isNaN(d.getTime())) return { year: d.getFullYear(), month: d.getMonth() + 1 };
  return null;
}

/** Tahun kasus shipment error (dari report_date → invoice_date → created_at). null bila tidak diketahui. */
export function extractReturnYear(r: Pick<ShipmentReturnRecord, "report_date" | "invoice_date" | "created_at">): number | null {
  const ym = parseYearMonth(r.report_date) || parseYearMonth(r.invoice_date) || parseYearMonth(r.created_at);
  return ym ? ym.year : null;
}

/** Tahun & bulan faktur (dari orderDate → transactionDate). */
export function extractRecordYearMonth(rec: FakturRecord | Record<string, unknown>): { year: number; month: number } | null {
  const anyRec = rec as Record<string, unknown>;
  const dateVal = (anyRec.orderDate || anyRec.transactionDate || anyRec.order_date || anyRec.transaction_date) as string | undefined;
  return parseYearMonth(dateVal);
}

/** Daftar tahun yang ada di data kasus (selalu menyertakan tahun berjalan), urut naik. */
export function collectReturnYears(returns: ShipmentReturnRecord[]): number[] {
  const set = new Set<number>([currentYearJakarta()]);
  for (const r of returns) {
    const y = extractReturnYear(r);
    if (y && y >= 2000 && y <= 2100) set.add(y);
  }
  return Array.from(set).sort((a, b) => a - b);
}

/** Filter kasus ke satu tahun. Kasus tanpa tanggal yang bisa dibaca tidak ikut (tahunnya tidak diketahui). */
export function filterReturnsByYear<T extends ShipmentReturnRecord>(returns: T[], year: number): T[] {
  return returns.filter((r) => extractReturnYear(r) === year);
}

/**
 * Ekstraksi angka bulan (1-12) dari data return (kolom month → report_date → invoice_date → created_at).
 * Catatan: hanya bulan; gabungkan dengan filterReturnsByYear agar tahun lain tidak tercampur.
 */
export function extractReturnMonth(r: ShipmentReturnRecord): number {
  if (r.month && Number(r.month) >= 1 && Number(r.month) <= 12) {
    return Number(r.month);
  }
  const dateStr = r.report_date || r.invoice_date || r.created_at;
  if (!dateStr) return 0;
  try {
    if (/^\d{4}-\d{2}-\d{2}/.test(dateStr)) {
      return parseInt(dateStr.slice(5, 7), 10);
    }
    if (/^\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4}/.test(dateStr)) {
      const parts = dateStr.split(/[\/\-]/);
      return parseInt(parts[1], 10);
    }
    const d = new Date(dateStr);
    if (!isNaN(d.getTime())) {
      return d.getMonth() + 1;
    }
  } catch {}
  return 0;
}
