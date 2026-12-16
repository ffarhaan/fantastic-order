import { FakturRecord } from "@/lib/types";
import { extractRecordYearMonth } from "./dates";
import { getRecordInvoiceId, getRecordWarehouse } from "./classify";

/**
 * Volume faktur Oracle per bulan (tahun 2026). Cadangan penyebut error rate untuk bulan yang
 * fakturnya belum ada di aplikasi (data faktur di aplikasi baru mulai Sep 2026 untuk MBI, Nov 2026 untuk MAI).
 * Tahun lain tidak pernah memakai tabel ini.
 */
export const KNOWN_INVOICE_VOLUMES_YEAR = 2026;
export const KNOWN_INVOICE_VOLUMES: Record<number, { mai: number; mbi: number }> = {
  1: { mai: 5150, mbi: 5011 },
  2: { mai: 5475, mbi: 5461 },
  3: { mai: 5620, mbi: 4870 },
  4: { mai: 6320, mbi: 7151 },
  5: { mai: 6441, mbi: 8255 },
  6: { mai: 6566, mbi: 9195 },
  7: { mai: 6591, mbi: 10532 },
  8: { mai: 5832, mbi: 9680 },
  9: { mai: 6380, mbi: 8711 },
  10: { mai: 4101, mbi: 9801 },
  11: { mai: 1978, mbi: 5014 },
  12: { mai: 2500, mbi: 6000 },
};

/**
 * Penyebut error rate untuk sekumpulan bulan ("tahun-bulan", mis. "2026-11"), dihitung PER BULAN:
 * bulan yang fakturnya ada di aplikasi → jumlah faktur unik asli; bila belum ada → volume Oracle bulan itu.
 * Dengan begitu kasus dan faktur selalu mencakup periode yang sama.
 */
export function invoiceDenominatorForMonths(
  records: FakturRecord[] | undefined | null,
  yearMonths: Iterable<string>
): InvoiceDenominator {
  const loaded = !!records && records.length > 0;
  if (!loaded) return { mai: 0, mbi: 0, loaded, sources: { mai: emptySources(), mbi: emptySources() } };
  const liveByYm = new Map<string, { mai: Set<string>; mbi: Set<string> }>();
  for (const rec of records!) {
    const id = getRecordInvoiceId(rec);
    const ym = extractRecordYearMonth(rec);
    if (!id || !ym) continue;
    const key = `${ym.year}-${ym.month}`;
    let bucket = liveByYm.get(key);
    if (!bucket) {
      bucket = { mai: new Set<string>(), mbi: new Set<string>() };
      liveByYm.set(key, bucket);
    }
    if (getRecordWarehouse(rec) === "MAI") bucket.mai.add(id);
    else bucket.mbi.add(id);
  }
  let mai = 0;
  let mbi = 0;
  const sources = { mai: emptySources(), mbi: emptySources() };
  const keys = Array.from(new Set(yearMonths)).sort((a, b) => {
    const [ya, ma] = a.split("-").map(Number);
    const [yb, mb] = b.split("-").map(Number);
    return ya - yb || ma - mb;
  });
  for (const key of keys) {
    const [y, m] = key.split("-").map(Number);
    const live = liveByYm.get(key);
    const known = y === KNOWN_INVOICE_VOLUMES_YEAR ? KNOWN_INVOICE_VOLUMES[m] : undefined;
    for (const wh of ["mai", "mbi"] as const) {
      const liveCount = live ? live[wh].size : 0;
      if (liveCount > 0) {
        sources[wh].live.push(key);
        if (wh === "mai") mai += liveCount; else mbi += liveCount;
      } else if (known && known[wh] > 0) {
        sources[wh].previous.push(key);
        if (wh === "mai") mai += known[wh]; else mbi += known[wh];
      } else {
        sources[wh].none.push(key);
      }
    }
  }
  return { mai, mbi, loaded, sources };
}

export type InvoiceSources = { live: string[]; previous: string[]; none: string[] };
export type InvoiceDenominator = {
  mai: number;
  mbi: number;
  loaded: boolean;
  sources: { mai: InvoiceSources; mbi: InvoiceSources };
};
function emptySources(): InvoiceSources {
  return { live: [], previous: [], none: [] };
}

const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
/** "2026-1","2026-2",...,"2026-8" → "Jan–Agu"; bulan tidak berurutan dipisah koma. */
export function formatMonthRanges(yearMonths: string[]): string {
  const nums = yearMonths
    .map((k) => k.split("-").map(Number))
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const parts: string[] = [];
  let i = 0;
  while (i < nums.length) {
    let j = i;
    while (j + 1 < nums.length && nums[j + 1][0] === nums[j][0] && nums[j + 1][1] === nums[j][1] + 1) j++;
    const a = MONTH_SHORT[nums[i][1] - 1];
    const b = MONTH_SHORT[nums[j][1] - 1];
    parts.push(i === j ? a : `${a}–${b}`);
    i = j + 1;
  }
  return parts.join(", ");
}

/** Keterangan sumber jumlah faktur, mis. "Faktur Sep–Des dari aplikasi · Jan–Agu dari sistem sebelumnya (Apps Script)". */
export function describeInvoiceSources(src: InvoiceSources): string {
  const parts: string[] = [];
  if (src.live.length) parts.push(`${formatMonthRanges(src.live)} dari aplikasi`);
  if (src.previous.length) parts.push(`${formatMonthRanges(src.previous)} dari sistem sebelumnya (Apps Script)`);
  if (src.none.length) parts.push(`${formatMonthRanges(src.none)} belum ada data faktur`);
  return parts.length ? `Faktur ${parts.join(" · ")}` : "";
}
