/**
 * TiDB Serverless Background Sync Service
 * 
 * Strict Compliance with LOCKED_RULES.md:
 * 1. 100% Non-blocking: Runs in asynchronous fire-and-forget mode.
 * 2. Zero Operational Impact: Does NOT block Firestore, UI responsiveness, or staff workflows.
 * 3. Fail-safe: Any network or API failure is caught silently and will never throw to the user.
 * 4. Dual Source Safety: Respects DOO vs ORA key isolation (-1P) and preserves print status.
 */

import { FirestoreFakturDoc } from "./types";
import { broadcastRealtimeSignal, getAuthoritativeDocKey } from "./firestoreService";
import { calculateDominantCategory } from "./parser";

export async function syncFaktursToTiDB(
  fakturs: FirestoreFakturDoc[],
  onProgress?: (processed: number, total: number) => void,
  skipBroadcastSignal: boolean = false
): Promise<void> {
  if (!fakturs || fakturs.length === 0) return;
  try {
    const payload = fakturs.map((f) => ({
      invoice_key: f.id || f.no_faktur,
      no_faktur: f.no_faktur,
      no_sales_order: f.no_sales_order || "-",
      customer_name: f.customer_name || f.extra?.nama_pelanggan || "-",
      order_date: f.order_date || f.extra?.order_date || "-",
      transaction_date: f.transaction_date || f.extra?.transaction_date || f.order_date || "-",
      jenis_transaksi: f.jenis_transaksi || f.extra?.jenis_transaksi || "DOO",
      kategori: f.kategori || f.extra?.kategori || "3P",
      kategori_produk: (f.extra?.kategori_produk as string) || calculateDominantCategory(f.extra?.items || []),
      status_cetak: Boolean(f.status_cetak),
      printed_at: f.printed_at || null,
      printed_by: f.printed_by || null,
      total_harga: Number(f.extra?.total_harga || 0),
      items: (f.extra?.items || []).map((it: any) => ({
        item_code: String(it.item_code || "").trim(),
        item_description: String(it.item_description || "").trim(),
        qty: Number(it.qty || 0),
        uom: String(it.uom || "").trim(),
        lot_number: String(it.lot_number || "").trim(),
        total_harga: Number(it.total_harga || 0),
        order_number: String(it.order_number || "-").trim(),
        ...(it.reference_order_number ? { reference_order_number: String(it.reference_order_number).trim() } : {}),
        kategori_produk: String(it.kategori_produk || "FARMA").trim(),
      })),
    }));

    // SAFE & RELIABLE STREAMING UPSERT: max 100 fakturs & max 300KB per slice to avoid 413 / Vercel timeout
    const slices: typeof payload[] = [];
    let currentSlice: typeof payload = [];
    let currentSliceBytes = 0;
    for (const p of payload) {
      const pBytes = JSON.stringify(p).length + 2;
      if (currentSlice.length > 0 && (currentSlice.length >= 100 || currentSliceBytes + pBytes > 300000)) {
        slices.push(currentSlice);
        currentSlice = [p];
        currentSliceBytes = pBytes;
      } else {
        currentSlice.push(p);
        currentSliceBytes += pBytes;
      }
    }
    if (currentSlice.length > 0) {
      slices.push(currentSlice);
    }

    let processedCount = 0;
    let lastErrorText = "";
    const upsertSliceWithRetry = async (slice: typeof payload) => {
      let attempts = 0;
      while (attempts < 3) {
        try {
          const res = await fetch("/api/tidb", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "upsert_batch",
              fakturs: slice,
            }),
          });
          if (res.ok) {
            processedCount += slice.length;
            if (onProgress) {
              onProgress(Math.min(processedCount, payload.length), payload.length);
            }
            return true;
          }
          lastErrorText = `HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`;
          console.warn(`[TiDB Sync] Upsert attempt ${attempts + 1} rejected:`, lastErrorText);
        } catch (err) {
          lastErrorText = String(err);
          console.warn(`[TiDB Sync] Upsert attempt ${attempts + 1} failed:`, err);
        }
        attempts++;
        if (attempts < 3) await new Promise((r) => setTimeout(r, attempts * 500));
      }
      return false;
    };

    // Run 4 slices in parallel so large uploads commit rapidly before tab close/refresh
    for (let i = 0; i < slices.length; i += 4) {
      await Promise.all(slices.slice(i, i + 4).map(upsertSliceWithRetry));
    }
    // Notify all connected browsers/devices that TiDB has finished writing all chunks
    // (Skipped when caller broadcasts with explicit senderId to prevent redundant self-sync!)
    if (!skipBroadcastSignal) {
      await broadcastRealtimeSignal("fakturs");
    }

    // NEVER fail silently: if any slice was rejected, peers cannot see those invoices.
    const failedCount = payload.length - processedCount;
    if (failedCount > 0) {
      throw new Error(`${failedCount} dari ${payload.length} faktur GAGAL tersimpan ke database (${lastErrorText})`);
    }
  } catch (err) {
    console.error("[TiDB Sync] Error syncing to TiDB:", err);
    throw err;
  }
}

export function syncFaktursToTiDBBackground(
  fakturs: FirestoreFakturDoc[],
  onProgress?: (processed: number, total: number) => void
) {
  if (!fakturs || fakturs.length === 0) return;

  // Run in next tick / microtask to ensure zero interference with current call stack
  setTimeout(async () => {
    await syncFaktursToTiDB(fakturs, onProgress).catch((err) => console.error("[TiDB Sync] Background sync failed:", err));
  }, 50);
}

/**
 * Smart Search on TiDB Archive:
 * Searches across the entire database archive (19,000+ invoices from all months) in < 300ms
 */
export async function searchFaktursInTiDB(
  query: string,
  entity?: "MBI" | "MAI"
): Promise<FirestoreFakturDoc[]> {
  const cleanQ = (query || "").trim();
  if (cleanQ.length < 2) return [];

  try {
    const entParam = entity ? `&entity=${entity}` : "";
    const res = await fetch(`/api/tidb?action=search_fakturs&q=${encodeURIComponent(cleanQ)}${entParam}&limit=60`);
    if (!res.ok) return [];
    const data = await res.json();
    if (data.success && Array.isArray(data.fakturs)) {
      return data.fakturs as FirestoreFakturDoc[];
    }
    return [];
  } catch (err) {
    console.warn("[TiDB Smart Search] Search query failed safely:", err);
    return [];
  }
}

// Daftar nomor faktur bertanda versi data (totalCount-maxUpdated dari check terakhir, maks 30 detik).
// Versi sama => dilayani cache Vercel (hemat RU TiDB & Fast Origin). Tanpa check segar => selalu ambil segar.
function buildKeysUrl(): string {
  if (lastCheckResult && Date.now() - lastCheckTime < 30000 && lastCheckResult.totalCount > 0 && lastCheckResult.maxUpdated > 0) {
    return `/api/tidb?action=keys&v=${lastCheckResult.totalCount}-${lastCheckResult.maxUpdated}`;
  }
  return `/api/tidb?action=keys&_t=${Date.now()}`;
}

export async function syncMissingFaktursToTiDB(localFakturs: FirestoreFakturDoc[]): Promise<number> {
  if (!localFakturs || localFakturs.length === 0) return 0;
  try {
    const res = await fetch(buildKeysUrl());
    if (!res.ok) return 0;
    const data = await res.json();
    if (!data.success || !Array.isArray(data.keys)) return 0;
    const serverKeySet = new Set<string>(data.keys);
    const missing = localFakturs.filter((f) => {
      if ((f as any).items_pending || (f.extra as any)?.items_pending) return false;
      const k = getAuthoritativeDocKey(f) || String((f as any).invoice_key || f.id || "").trim();
      // Strictly prevent pushing phantom composite rows '__' or test rows back to TiDB
      if (!k || k.startsWith("TEST-") || k.includes("__")) return false;
      return !serverKeySet.has(k);
    });
    if (missing.length > 0) {
      await syncFaktursToTiDB(missing);
      return missing.length;
    }
    return 0;
  } catch (err) {
    console.warn("[TiDB Missing Sync] Error:", err);
    return 0;
  }
}

export async function reconcileMissingFromTiDB(
  localFakturs: FirestoreFakturDoc[]
): Promise<FirestoreFakturDoc[] | null> {
  try {
    const res = await fetch(buildKeysUrl());
    if (!res.ok) return null;
    const data = await res.json();
    if (!data.success || !Array.isArray(data.keys)) return null;

    const serverKeySet = new Set<string>(data.keys);

    // Self-Prune: If local memory holds deleted phantom composite duplicates '__', prune them immediately!
    if (Array.isArray(localFakturs) && localFakturs.length > 0) {
      const validLocal = localFakturs.filter((f) => {
        const rawKey = String((f as any).invoice_key || f.id || "").trim();
        if (rawKey && rawKey.includes("__") && !serverKeySet.has(rawKey)) {
          return false; // Removed from server, prune locally
        }
        return true;
      });
      if (validLocal.length !== localFakturs.length) {
        localFakturs.splice(0, localFakturs.length, ...validLocal);
      }
    }

    const localKeySet = new Set<string>();
    for (const f of localFakturs || []) {
      const authKey = getAuthoritativeDocKey(f);
      if (authKey) localKeySet.add(authKey);
      const rawKey = String((f as any).invoice_key || f.id || "").trim();
      if (rawKey && rawKey !== "undefined" && rawKey !== "null") localKeySet.add(rawKey);
    }

    const missingOnClient = (data.keys as string[]).filter(
      (k) => k && !k.startsWith("TEST-") && !localKeySet.has(k)
    );
    if (missingOnClient.length === 0) return [];

    // Fast chunking in batches of 500 to reliably retrieve all missing invoices across any device
    const batches: string[][] = [];
    for (let i = 0; i < missingOnClient.length; i += 500) {
      batches.push(missingOnClient.slice(i, i + 500));
    }

    const fetchedDocs: FirestoreFakturDoc[] = [];
    const fetchBatch = async (batchKeys: string[]): Promise<FirestoreFakturDoc[] | null> => {
      try {
        const fetchRes = await fetch("/api/tidb", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "fetch_by_keys", keys: batchKeys }),
        });
        if (!fetchRes.ok) return null;
        const fetchData = await fetchRes.json();
        if (!fetchData.success || !Array.isArray(fetchData.fakturs)) return null;
        return fetchData.fakturs as FirestoreFakturDoc[];
      } catch {
        return null;
      }
    };

    // Parallel fetch up to 4 batches at once (< 1s total)
    for (let i = 0; i < batches.length; i += 4) {
      const chunk = batches.slice(i, i + 4);
      const results = await Promise.all(chunk.map(fetchBatch));
      for (const res of results) {
        if (res && res.length > 0) {
          fetchedDocs.push(...res);
        }
      }
    }

    return fetchedDocs.length > 0 ? fetchedDocs : null;
  } catch (err) {
    console.warn("[TiDB Reconcile] Error:", err);
    return null;
  }
}

export function syncPrintStatusToTiDBBackground(
  keys: string[],
  isPrinted: boolean,
  printedAt: string | null = null,
  printedBy: string | null = null
) {
  if (!keys || keys.length === 0) return;

  setTimeout(async () => {
    try {
      await fetch("/api/tidb", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_print",
          keys,
          isPrinted,
          printedAt,
          printedBy,
        }),
      }).catch((err) => {
        console.warn("[TiDB Sync] Background print update failed safely (non-blocking):", err);
      });
    } catch (err) {
      console.warn("[TiDB Sync] Error preparing print status payload:", err);
    }
  }, 100);
}

let activeCheckPromise: Promise<{ upToDate: boolean; totalCount: number; maxUpdated: number; snapshotVersion?: number } | null> | null = null;
let lastCheckTime = 0;
let lastCheckResult: { upToDate: boolean; totalCount: number; maxUpdated: number; snapshotVersion?: number } | null = null;

// Nomor versi master produk ikut di respons check (tanpa request tambahan); lib/masterProductService mendengarkan.
let masterProductVersionListener: ((version: number) => void) | null = null;
export function setMasterProductVersionListener(cb: ((version: number) => void) | null): void {
  masterProductVersionListener = cb;
}

export async function checkTiDBUpdates(
  clientCount: number,
  clientUpdated: number
): Promise<{ upToDate: boolean; totalCount: number; maxUpdated: number; snapshotVersion?: number } | null> {
  const now = Date.now();
  // Ultra-fast deduplication window (< 1.2s instead of slow 5s throttle)
  if (lastCheckResult && now - lastCheckTime < 1200) {
    return lastCheckResult;
  }
  if (activeCheckPromise) {
    return activeCheckPromise;
  }

  activeCheckPromise = (async () => {
    try {
      const res = await fetch("/api/tidb?action=check");
      if (!res.ok) return null;
      const data = await res.json();
      if (data.success) {
        if (masterProductVersionListener && Number(data.masterProductVersion) > 0) {
          try { masterProductVersionListener(Number(data.masterProductVersion)); } catch {}
        }
        const totalCount = Number(data.totalCount || 0);
        const maxUpdated = Number(data.maxUpdated || 0);
        const snapshotVersion = Number(data.snapshotVersion || maxUpdated || 0);
        const isUpToDate = clientCount === totalCount && totalCount > 0 && clientUpdated > 0 && clientUpdated >= maxUpdated;
        const result = {
          upToDate: isUpToDate,
          totalCount,
          maxUpdated,
          snapshotVersion,
        };
        lastCheckTime = Date.now();
        lastCheckResult = result;
        return result;
      }
      return null;
    } catch (err) {
      console.warn("[TiDB Check] Check failed safely:", err);
      return null;
    } finally {
      activeCheckPromise = null;
    }
  })();

  return activeCheckPromise;
}

let activeDeltaPromise: Promise<FirestoreFakturDoc[] | null> | null = null;
let activeDeltaSince = -1;

export async function fetchTiDBDelta(sinceTimestamp: number): Promise<FirestoreFakturDoc[] | null> {
  const validSince = Number(sinceTimestamp || 0);
  if (activeDeltaPromise && activeDeltaSince === validSince) {
    return activeDeltaPromise;
  }

  activeDeltaSince = validSince;
  activeDeltaPromise = (async () => {
    try {
      const allDelta: FirestoreFakturDoc[] = [];
      const nowSec = Math.floor(Date.now() / 1000);
      // CRITICAL FAST ORIGIN LEAK GUARD:
      // If sinceTimestamp is 0 or invalid, NEVER query from year 1970 (which would download all 20,000 invoices = 60MB)!
      // If invalid or 0, strictly fallback to the last 12 hours (at most 100 rows < 50KB).
      const querySince = validSince > 0 ? Math.max(0, validSince - 10) : (nowSec - 43200);
      let maxUpdated = querySince;
      let cursor = "";
      let pageCount = 0;

      while (true) {
        const url = `/api/tidb?action=delta&since=${querySince}&cursor=${encodeURIComponent(cursor)}&limit=5000`;
        const res = await fetch(url);
        if (!res.ok) break;
        const data = await res.json();
        if (!data.success || !Array.isArray(data.fakturs)) break;

        allDelta.push(...(data.fakturs as FirestoreFakturDoc[]));
        if (Number(data.maxUpdated || 0) > maxUpdated) {
          maxUpdated = Number(data.maxUpdated);
        }
        pageCount++;
        if (!data.hasMore || !data.nextCursor || data.fakturs.length === 0) break;
        cursor = data.nextCursor;
        if (pageCount > 10) break;
      }

      if (allDelta.length > 0) {
        const arr = allDelta as (FirestoreFakturDoc[] & { maxUpdated?: number });
        arr.maxUpdated = maxUpdated;
        return arr;
      }
      const emptyArr = [] as (FirestoreFakturDoc[] & { maxUpdated?: number });
      emptyArr.maxUpdated = maxUpdated;
      return emptyArr;
    } catch (err) {
      console.warn("[TiDB Delta] Delta fetch failed safely:", err);
      return null;
    } finally {
      activeDeltaPromise = null;
    }
  })();

  return activeDeltaPromise;
}

let activeFetchFaktursLitePromise: Promise<{ fakturs: FirestoreFakturDoc[]; maxUpdated: number; totalCount: number } | null> | null = null;

/**
 * Expand compact tuple array [id, no_faktur, no_sales_order, customer_name, order_date, transaction_date,
 * jenis_transaksi, kategori, kategori_produk, status_cetak_01, printed_at, printed_by, total_harga, row_updated]
 * into standard FirestoreFakturDoc structures.
 */
function expandCompactLiteRows(
  rows: unknown[][],
  unprintedMap: Record<string, any[]> = {}
): FirestoreFakturDoc[] {
  const docs: FirestoreFakturDoc[] = new Array(rows.length);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const k = String(row[0] || "");
    const isPrinted = Number(row[9]) === 1;
    const ru = Number(row[13] || 0);
    const ruIso = ru > 0 ? new Date(ru * 1000).toISOString() : new Date().toISOString();
    const unpItems = !isPrinted ? (unprintedMap[k] || []) : [];
    const preItems = Number(row[14] || 0);
    const preQty = Number(row[15] || 0);
    const isPending = isPrinted;
    docs[i] = {
      id: k,
      no_faktur: String(row[1] || ""),
      no_sales_order: String(row[2] || "-"),
      customer_name: String(row[3] || "-"),
      order_date: String(row[4] || "-"),
      transaction_date: String(row[5] || row[4] || "-"),
      jenis_transaksi: String(row[6] || "DOO") as "DOO" | "ORA",
      kategori: String(row[7] || "3P") as any,
      kategori_produk: String(row[8] || "FARMA"),
      status_cetak: isPrinted,
      printed_at: (row[10] as string | null) || null,
      printed_by: (row[11] as string | null) || null,
      row_updated: ru,
      updated_at: ruIso,
      ...(isPending ? { items_pending: true } : {}),
      extra: {
        nama_pelanggan: String(row[3] || "-"),
        order_date: String(row[4] || "-"),
        transaction_date: String(row[5] || row[4] || "-"),
        jenis_transaksi: String(row[6] || "DOO"),
        kategori: String(row[7] || "3P"),
        kategori_produk: String(row[8] || "FARMA"),
        total_harga: Number(row[12] || 0),
        row_updated: ru,
        updated_at: ruIso,
        ...(preItems > 0 ? { _precomputedTotalItems: preItems } : {}),
        ...(preQty !== 0 ? { _precomputedTotalQty: preQty } : {}),
        ...(Array.isArray(row[16]) && row[16].length > 0 ? { _precomputedExtraSOs: row[16] } : {}),
        ...(isPending ? { items_pending: true } : {}),
        items: unpItems,
      },
    } as unknown as FirestoreFakturDoc;
  }
  return docs;
}

/**
 * Pack FirestoreFakturDoc[] into compact tuple headers (~4MB total, ~50ms IDB read) + separated historical items map.
 */
function packCompactLitePayload(fakturs: FirestoreFakturDoc[]): {
  lite: { rows: unknown[][]; unprintedItems: Record<string, any[]> };
  itemsMap: Record<string, any[]>;
} {
  const rows: unknown[][] = new Array(fakturs.length);
  const unprintedItems: Record<string, any[]> = {};
  const itemsMap: Record<string, any[]> = {};

  for (let i = 0; i < fakturs.length; i++) {
    const f = fakturs[i];
    const ex = (f.extra as Record<string, any>) || {};
    const k = getAuthoritativeDocKey(f) || String((f as any).invoice_key || f.id || "");
    const isPrinted = Boolean(f.status_cetak);
    const ru = Number((f as any).row_updated || ex.row_updated || 0);
    const items = Array.isArray(ex.items) ? ex.items : [];
    const headerSO = String(f.no_sales_order || "").trim().toUpperCase();
    let totItems = Number(ex._precomputedTotalItems || 0);
    let totQty = Number(ex._precomputedTotalQty || 0);
    let extraSOs: string[] = Array.isArray(ex._precomputedExtraSOs) ? ex._precomputedExtraSOs : [];
    if (items.length > 0) {
      totItems = items.length;
      totQty = 0;
      const soSet = new Set<string>();
      for (let j = 0; j < items.length; j++) {
        const it = items[j];
        const rawQty = it?.qty;
        const q = typeof rawQty === "number" ? rawQty : parseFloat(String(rawQty || "1").replace(/,/g, "")) || 0;
        totQty += q;
        const candidates = [it?.order_number, it?.reference_order_number, it?.delivery_order, it?.deliveryOrder, it?.noDo];
        for (const c of candidates) {
          const s = String(c || "").trim();
          if (s && s !== "-" && s.toUpperCase() !== headerSO) {
            soSet.add(s);
          }
        }
      }
      extraSOs = soSet.size > 0 ? Array.from(soSet) : [];
      if (k) {
        if (!isPrinted) {
          unprintedItems[k] = items;
        } else {
          itemsMap[k] = items;
        }
      }
    }
    const tuple: unknown[] = [
      k,
      f.no_faktur || "",
      f.no_sales_order || "-",
      f.customer_name || ex.nama_pelanggan || "-",
      f.order_date || ex.order_date || "-",
      f.transaction_date || ex.transaction_date || f.order_date || "-",
      f.jenis_transaksi || ex.jenis_transaksi || "DOO",
      f.kategori || ex.kategori || "3P",
      (f as any).kategori_produk || ex.kategori_produk || "FARMA",
      isPrinted ? 1 : 0,
      f.printed_at || null,
      f.printed_by || null,
      Number(ex.total_harga || 0),
      ru,
      totItems,
      totQty,
    ];
    if (extraSOs.length > 0) tuple.push(extraSOs);
    rows[i] = tuple;
  }
  return { lite: { rows, unprintedItems }, itemsMap };
}

/**
 * Ultra-Fast ~1-Second Cold Start Fetcher (`lite_snapshot` -> `paged&lite=1` fallback):
 * Fetches compact tuples for all 33k+ headers + full items_json for unprinted invoices in one ~850KB gzipped response,
 * eliminating the 10–25s cold-start freeze after clearing browser cache.
 */
export async function fetchFaktursLiteFromTiDB(
  versionTag?: number | string
): Promise<{ fakturs: FirestoreFakturDoc[]; maxUpdated: number; totalCount: number } | null> {
  if (activeFetchFaktursLitePromise) {
    return activeFetchFaktursLitePromise;
  }

  activeFetchFaktursLitePromise = (async () => {
    try {
      const vQuery = versionTag ? `&_v=${encodeURIComponent(String(versionTag))}` : "";
      const snapRes = await fetch(`/api/tidb?action=lite_snapshot${vQuery}`).catch(() => null);
      if (snapRes && snapRes.ok) {
        const snap = await snapRes.json().catch(() => null);
        if (snap && snap.success && snap.compact && Array.isArray(snap.rows) && snap.rows.length > 0) {
          const unprintedMap = (snap.unprintedItems && typeof snap.unprintedItems === "object")
            ? (snap.unprintedItems as Record<string, any[]>)
            : {};
          const docs = expandCompactLiteRows(snap.rows, unprintedMap);
          return {
            fakturs: docs,
            maxUpdated: Number(snap.maxUpdated || 0),
            totalCount: Number(snap.totalCount || docs.length),
          };
        }
      }

      const PAGE_SIZE = 12000;
      const firstRes = await fetch(`/api/tidb?action=paged&lite=1&limit=${PAGE_SIZE}&offset=0${vQuery}`);
      if (!firstRes.ok) return null;
      const firstData = await firstRes.json();
      if (!firstData.success || !Array.isArray(firstData.fakturs)) return null;

      const allFakturs: FirestoreFakturDoc[] = [...firstData.fakturs];
      let maxUpdated = Number(firstData.maxUpdated || 0);
      const totalCount = Number(firstData.totalCount || 0);

      if (totalCount > PAGE_SIZE) {
        const remainingOffsets: number[] = [];
        for (let offset = PAGE_SIZE; offset < totalCount; offset += PAGE_SIZE) {
          remainingOffsets.push(offset);
        }

        const fetchLitePage = async (offset: number): Promise<FirestoreFakturDoc[] | null> => {
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              const res = await fetch(`/api/tidb?action=paged&lite=1&limit=${PAGE_SIZE}&offset=${offset}&skipCount=1${vQuery}`);
              if (res.ok) {
                const data = await res.json();
                if (data.success && Array.isArray(data.fakturs)) {
                  if (Number(data.maxUpdated || 0) > maxUpdated) {
                    maxUpdated = Number(data.maxUpdated);
                  }
                  return data.fakturs as FirestoreFakturDoc[];
                }
              }
            } catch {}
            if (attempt < 1) await new Promise((r) => setTimeout(r, 250));
          }
          return null;
        };

        const batchResults = await Promise.all(remainingOffsets.map(fetchLitePage));
        for (const chunk of batchResults) {
          if (chunk === null) return null;
          allFakturs.push(...chunk);
        }
      }

      return allFakturs.length > 0 ? { fakturs: allFakturs, maxUpdated, totalCount } : null;
    } catch (err) {
      console.warn("[TiDB Lite Read] Fetch failed safely:", err);
      return null;
    } finally {
      activeFetchFaktursLitePromise = null;
    }
  })();

  return activeFetchFaktursLitePromise;
}

export async function fetchSingleFakturByKey(invoiceKey: string): Promise<FirestoreFakturDoc | null> {
  if (!invoiceKey) return null;
  try {
    const res = await fetch("/api/tidb", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "fetch_by_keys", keys: [invoiceKey] }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (data.success && Array.isArray(data.fakturs) && data.fakturs.length > 0) {
      return data.fakturs[0] as FirestoreFakturDoc;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Fetch authoritative TiDB documents for a targeted list of invoice keys in parallel slices
 * with a bounded timeout so upload validation never stalls on slow connections.
 */
export async function fetchFaktursByKeysFromTiDB(
  keys: string[],
  timeoutMs: number = 2000
): Promise<FirestoreFakturDoc[]> {
  const cleanKeys = Array.from(new Set(keys.map((k) => String(k || "").trim()).filter(Boolean)));
  if (cleanKeys.length === 0) return [];

  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    const batches: string[][] = [];
    for (let i = 0; i < cleanKeys.length; i += 500) {
      batches.push(cleanKeys.slice(i, i + 500));
    }
    const results: FirestoreFakturDoc[] = [];
    for (let i = 0; i < batches.length; i += 4) {
      const slice = batches.slice(i, i + 4);
      const responses = await Promise.all(
        slice.map(async (batch) => {
          try {
            const res = await fetch("/api/tidb", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "fetch_by_keys", keys: batch }),
              ...(controller ? { signal: controller.signal } : {}),
            });
            if (!res.ok) return [];
            const data = await res.json();
            return data.success && Array.isArray(data.fakturs) ? (data.fakturs as FirestoreFakturDoc[]) : [];
          } catch {
            return [];
          }
        })
      );
      for (const r of responses) {
        if (r.length > 0) results.push(...r);
      }
    }
    return results;
  } catch {
    return [];
  } finally {
    if (timer) clearTimeout(timer);
  }
}

let activeFetchFaktursPromise: Promise<{ fakturs: FirestoreFakturDoc[]; maxUpdated: number } | null> | null = null;

export async function fetchFaktursFromTiDB(
  versionTag?: number | string,
  onProgress?: (partial: FirestoreFakturDoc[], total: number) => void
): Promise<{ fakturs: FirestoreFakturDoc[]; maxUpdated: number } | null> {
  if (activeFetchFaktursPromise) {
    return activeFetchFaktursPromise;
  }

  activeFetchFaktursPromise = (async () => {
    try {
      const PAGE_SIZE = 2000;
      const vQuery = versionTag ? `&_v=${encodeURIComponent(String(versionTag))}` : "";
      // Cursor-based pagination uses primary key index (fast O(log N) instead of slow OFFSET scan)
      const allFakturs: FirestoreFakturDoc[] = [];
      let maxUpdated = 0;
      let cursor = "";
      let isFirst = true;
      let safetyCount = 0;

      while (safetyCount < 50) {
        safetyCount++;
        const url = isFirst
          ? `/api/tidb?action=paged&limit=${PAGE_SIZE}&cursor=${encodeURIComponent(cursor)}${vQuery}`
          : `/api/tidb?action=paged&limit=${PAGE_SIZE}&cursor=${encodeURIComponent(cursor)}&skipCount=1${vQuery}`;
        let data: any = null;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const res = await fetch(url);
            if (res.ok) {
              const json = await res.json();
              if (json.success && Array.isArray(json.fakturs)) {
                data = json;
                break;
              }
            }
          } catch {}
          if (attempt < 2) await new Promise((r) => setTimeout(r, (attempt + 1) * 400));
        }
        if (!data) {
          console.error("[TiDB Read] A page failed after 3 attempts; aborting partial archive save.");
          return null;
        }
        allFakturs.push(...(data.fakturs as FirestoreFakturDoc[]));
        if (Number(data.maxUpdated || 0) > maxUpdated) {
          maxUpdated = Number(data.maxUpdated);
        }
        if (onProgress && allFakturs.length > 0) {
          onProgress(allFakturs, Number(data.totalCount || allFakturs.length));
        }
        isFirst = false;
        if (!data.hasMore || !data.nextCursor || data.fakturs.length === 0) break;
        cursor = String(data.nextCursor);
        // Yield briefly to keep UI responsive at 60fps during background full hydration
        await new Promise((r) => setTimeout(r, 15));
      }

      if (allFakturs.length > 0) {
        return {
          fakturs: allFakturs,
          maxUpdated,
        };
      }
      return null;
    } catch (err) {
      console.warn("[TiDB Read] Fetch failed safely:", err);
      return null;
    } finally {
      activeFetchFaktursPromise = null;
    }
  })();

  return activeFetchFaktursPromise;
}

// -------------------------------------------------------------
// High-Speed Local IndexedDB Cache for Instant 0ms App Launch
// Emulates Firebase offline persistence with zero external deps
// -------------------------------------------------------------
const DB_NAME = "faktur_tidb_cache_db";
const STORE_NAME = "fakturs_store";
const KEY = "cached_fakturs";
const KEY_LITE = "cached_fakturs_lite_v2";
const KEY_ITEMS = "cached_items_map_v2";
const ITEMS_CHUNK_PREFIX = "cached_items_chunk_v3_";
const ITEMS_META_KEY = "cached_items_meta_v3";
const META_KEY = "cached_meta";
const PRINT_STATE_KEY = "cached_print_state";
const PARETO_CACHE_KEY = "cached_pareto_summary_v1";

export interface CachedPrintState {
  printedKeys: string[];
  printedAtMap: Record<string, string>;
  printedByMap: Record<string, string>;
}

export interface LocalCachedFaktursResult {
  fakturs: FirestoreFakturDoc[];
  maxUpdated: number;
  printState?: CachedPrintState;
  paretoCache?: Record<string, any>;
  isLiteCache?: boolean;
}

function openCacheDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === "undefined" || !window.indexedDB) {
      return reject(new Error("IndexedDB not available in current environment"));
    }
    const req = window.indexedDB.open(DB_NAME, 2);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) {
        req.result.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

let activeGetLocalCachePromise: Promise<LocalCachedFaktursResult | null> | null = null;

export async function getLocalCachedFakturs(): Promise<LocalCachedFaktursResult | null> {
  if (activeGetLocalCachePromise) {
    return activeGetLocalCachePromise;
  }
  activeGetLocalCachePromise = (async () => {
    try {
      const db = await openCacheDB();
      return await new Promise<LocalCachedFaktursResult | null>((resolve) => {
        const tx = db.transaction(STORE_NAME, "readonly");
        const store = tx.objectStore(STORE_NAME);
        const reqLite = store.get(KEY_LITE);
        const reqMeta = store.get(META_KEY);
        const reqPrint = store.get(PRINT_STATE_KEY);
        const reqPareto = store.get(PARETO_CACHE_KEY);

        tx.oncomplete = () => {
          const maxUpdated = typeof reqMeta.result === "number" ? reqMeta.result : 0;
          const printState =
            reqPrint && reqPrint.result && typeof reqPrint.result === "object"
              ? (reqPrint.result as CachedPrintState)
              : undefined;
          const paretoCache =
            reqPareto && reqPareto.result && typeof reqPareto.result === "object"
              ? (reqPareto.result as Record<string, any>)
              : undefined;

          const liteVal = reqLite.result as { rows?: unknown[][]; unprintedItems?: Record<string, any[]> } | undefined;
          if (liteVal && Array.isArray(liteVal.rows) && liteVal.rows.length > 0) {
            const fakturs = expandCompactLiteRows(liteVal.rows, liteVal.unprintedItems || {});
            resolve({ fakturs, maxUpdated, printState, paretoCache, isLiteCache: true });
            return;
          }

          // Fallback to legacy KEY only if KEY_LITE doesn't exist yet
          const txLegacy = db.transaction(STORE_NAME, "readonly");
          const reqLegacy = txLegacy.objectStore(STORE_NAME).get(KEY);
          txLegacy.oncomplete = () => {
            if (Array.isArray(reqLegacy.result) && reqLegacy.result.length > 0) {
              resolve({ fakturs: reqLegacy.result as FirestoreFakturDoc[], maxUpdated, printState, paretoCache, isLiteCache: false });
            } else {
              resolve(null);
            }
          };
          txLegacy.onerror = () => resolve(null);
        };
        tx.onerror = () => resolve(null);
      });
    } catch {
      return null;
    } finally {
      activeGetLocalCachePromise = null;
    }
  })();
  return activeGetLocalCachePromise;
}

export async function setLocalCachedParetoEntry(
  warehouseFilter: string,
  entry: { count: number; topCustomers: any[]; paretoCategories: any[]; paretoProducts: any[] }
): Promise<void> {
  try {
    const db = await openCacheDB();
    await new Promise<void>((resolve) => {
      const txRead = db.transaction(STORE_NAME, "readonly");
      const req = txRead.objectStore(STORE_NAME).get(PARETO_CACHE_KEY);
      txRead.oncomplete = () => {
        const cur = (req.result && typeof req.result === "object" ? req.result : {}) as Record<string, any>;
        const next = { ...cur, [warehouseFilter]: entry };
        const txWrite = db.transaction(STORE_NAME, "readwrite");
        txWrite.objectStore(STORE_NAME).put(next, PARETO_CACHE_KEY);
        txWrite.oncomplete = () => resolve();
        txWrite.onerror = () => resolve();
      };
      txRead.onerror = () => resolve();
    });
  } catch {}
}

let itemsMapLoadPromise: Promise<Record<string, any[]> | null> | null = null;

export async function getLocalCachedItemsMap(): Promise<Record<string, any[]> | null> {
  // Sudah pernah dibaca di sesi ini: pakai salinan di memori (selalu sinkron dengan yang ditulis ke IndexedDB).
  if (itemsCacheMem !== null) return Object.keys(itemsCacheMem).length > 0 ? itemsCacheMem : null;
  // Sedang dibaca oleh pemanggil lain: tunggu hasil yang sama, jangan parse dua kali.
  if (itemsMapLoadPromise) return itemsMapLoadPromise;
  itemsMapLoadPromise = readLocalCachedItemsMapFromDisk().finally(() => {
    itemsMapLoadPromise = null;
  });
  return itemsMapLoadPromise;
}

async function readLocalCachedItemsMapFromDisk(): Promise<Record<string, any[]> | null> {
  try {
    const db = await openCacheDB();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const reqMeta = store.get(ITEMS_META_KEY);

      tx.oncomplete = async () => {
        const chunkCount = typeof reqMeta.result === "number" ? reqMeta.result : 0;
        if (chunkCount > 0) {
          try {
            const txChunks = db.transaction(STORE_NAME, "readonly");
            const cStore = txChunks.objectStore(STORE_NAME);
            const reqs: IDBRequest[] = [];
            for (let c = 0; c < chunkCount; c++) {
              reqs.push(cStore.get(`${ITEMS_CHUNK_PREFIX}${c}`));
            }
            txChunks.oncomplete = async () => {
              const merged: Record<string, any[]> = {};
              for (let i = 0; i < reqs.length; i++) {
                const r = reqs[i];
                if (typeof r.result === "string" && r.result.length > 2) {
                  try {
                    const obj = JSON.parse(r.result);
                    if (obj && typeof obj === "object") Object.assign(merged, obj);
                  } catch {}
                }
                // Beri jeda antar-bagian agar layar tetap responsif (tidak satu blok panjang).
                if (i < reqs.length - 1) await new Promise((res) => setTimeout(res, 0));
              }
              itemsCacheMem = merged;
              itemsCacheLayoutOk = chunkCount === ITEMS_BUCKETS;
              resolve(Object.keys(merged).length > 0 ? merged : null);
            };
            txChunks.onerror = () => resolve(null);
            return;
          } catch {}
        }

        // Legacy single-key fallback
        const txLegacy = db.transaction(STORE_NAME, "readonly");
        const reqLegacy = txLegacy.objectStore(STORE_NAME).get(KEY_ITEMS);
        txLegacy.oncomplete = () => {
          if (typeof reqLegacy.result === "string" && reqLegacy.result.length > 2) {
            try {
              const parsed = JSON.parse(reqLegacy.result);
              resolve(parsed && typeof parsed === "object" ? (parsed as Record<string, any[]>) : null);
            } catch {
              resolve(null);
            }
          } else if (reqLegacy.result && typeof reqLegacy.result === "object") {
            resolve(reqLegacy.result as Record<string, any[]>);
          } else {
            resolve(null);
          }
        };
        txLegacy.onerror = () => resolve(null);
      };
      tx.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

let cachedFaktursTimer: NodeJS.Timeout | null = null;
let pendingCachedFaktursPayload: {
  fakturs: FirestoreFakturDoc[];
  maxUpdated: number;
  printState?: CachedPrintState;
} | null = null;

// Cache rincian item faktur tercetak (IndexedDB chunk). DIGABUNG, tidak ditimpa:
// faktur tercetak yang itemnya belum dimuat (items_pending) tetap memakai item yang sudah tersimpan,
// sehingga aplikasi tidak perlu mengunduh ulang seluruh data setiap kali dibuka.
// Item dibagi ke ITEMS_BUCKETS ember tetap (berdasarkan hash key) agar hanya ember yang berubah yang ditulis ulang.
const ITEMS_BUCKETS = 16;
let itemsCacheMem: Record<string, any[]> | null = null;
let itemsCacheLayoutOk = false;

function itemsBucketOf(key: string): number {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) | 0;
  return Math.abs(h) % ITEMS_BUCKETS;
}

async function flushCachedFaktursPayload(payload: {
  fakturs: FirestoreFakturDoc[];
  maxUpdated: number;
  printState?: CachedPrintState;
}): Promise<void> {
  const { lite, itemsMap } = packCompactLitePayload(payload.fakturs);
  if (itemsCacheMem === null) {
    await getLocalCachedItemsMap();
    if (itemsCacheMem === null) itemsCacheMem = {};
  }
  const mem = itemsCacheMem as Record<string, any[]>;
  const dirty = new Set<number>();
  const rewriteAll = !itemsCacheLayoutOk;

  for (const k in itemsMap) {
    if (mem[k] !== itemsMap[k]) {
      mem[k] = itemsMap[k];
      dirty.add(itemsBucketOf(k));
    }
  }
  // Buang item faktur yang sudah tidak ada / sudah tidak tercetak, HANYA bila payload berisi daftar lengkap
  // (daftar sebagian tidak boleh menghapus cache faktur lain).
  if (payload.fakturs.length >= 1000) {
    const printedKeys = new Set<string>();
    for (const row of lite.rows) {
      if (Number(row[9]) === 1) printedKeys.add(String(row[0] || ""));
    }
    for (const k in mem) {
      if (!printedKeys.has(k)) {
        delete mem[k];
        dirty.add(itemsBucketOf(k));
      }
    }
  }

  const bucketsToWrite: number[] = [];
  for (let c = 0; c < ITEMS_BUCKETS; c++) {
    if (rewriteAll || dirty.has(c)) bucketsToWrite.push(c);
  }
  const hasItems = Object.keys(mem).length > 0;
  const serialized: Array<[number, string]> = [];
  if (hasItems && bucketsToWrite.length > 0) {
    const buckets: Array<Record<string, any[]>> = bucketsToWrite.map(() => ({}));
    const idxOf = new Map<number, number>();
    bucketsToWrite.forEach((c, i) => idxOf.set(c, i));
    for (const k in mem) {
      const i = idxOf.get(itemsBucketOf(k));
      if (i !== undefined) buckets[i][k] = mem[k];
    }
    bucketsToWrite.forEach((c, i) => serialized.push([c, JSON.stringify(buckets[i])]));
  }

  const db = await openCacheDB();
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    store.put(lite, KEY_LITE);
    if (hasItems) {
      for (const [c, json] of serialized) {
        store.put(json, `${ITEMS_CHUNK_PREFIX}${c}`);
      }
      if (rewriteAll) {
        // Hapus sisa chunk dari tata letak lama (lebih dari ITEMS_BUCKETS) lalu tandai tata letak baru.
        for (let c = ITEMS_BUCKETS; c < 64; c++) store.delete(`${ITEMS_CHUNK_PREFIX}${c}`);
        store.put(ITEMS_BUCKETS, ITEMS_META_KEY);
      }
      store.delete(KEY_ITEMS);
    }
    store.delete(KEY); // Purge legacy bloated blob so reads stay < 80ms
    if (payload.maxUpdated > 0) {
      store.put(payload.maxUpdated, META_KEY);
    }
    if (payload.printState && Array.isArray(payload.printState.printedKeys) && payload.printState.printedKeys.length > 0) {
      store.put(payload.printState, PRINT_STATE_KEY);
    }
    tx.oncomplete = () => {
      if (hasItems && rewriteAll) itemsCacheLayoutOk = true;
      resolve();
    };
    tx.onerror = () => resolve();
  });
}

export async function setLocalCachedFakturs(
  fakturs: FirestoreFakturDoc[],
  maxUpdated: number = 0,
  printState?: CachedPrintState,
  flushImmediately: boolean = false
): Promise<void> {
  if (!fakturs || fakturs.length === 0) return;
  pendingCachedFaktursPayload = { fakturs, maxUpdated, printState };

  if (flushImmediately) {
    if (cachedFaktursTimer) {
      clearTimeout(cachedFaktursTimer);
      cachedFaktursTimer = null;
    }
    try {
      await flushCachedFaktursPayload(pendingCachedFaktursPayload);
    } catch {}
    return;
  }

  if (cachedFaktursTimer) clearTimeout(cachedFaktursTimer);
  cachedFaktursTimer = setTimeout(async () => {
    try {
      const payload = pendingCachedFaktursPayload;
      if (!payload || !payload.fakturs || payload.fakturs.length === 0) return;
      await flushCachedFaktursPayload(payload);
    } catch {
      // Non-blocking fail-safe
    }
  }, 400);
}

let cachedPrintTimer: NodeJS.Timeout | null = null;
let pendingCachedPrintState: CachedPrintState | null = null;

export async function setLocalCachedPrintState(printState: CachedPrintState): Promise<void> {
  if (!printState || !Array.isArray(printState.printedKeys)) return;
  pendingCachedPrintState = printState;

  if (cachedPrintTimer) clearTimeout(cachedPrintTimer);
  cachedPrintTimer = setTimeout(async () => {
    try {
      const stateToSave = pendingCachedPrintState;
      if (!stateToSave) return;
      const db = await openCacheDB();
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.put(stateToSave, PRINT_STATE_KEY);
    } catch {
      // Non-blocking fail-safe
    }
  }, 300);
}

export async function clearLocalCachedFakturs(): Promise<void> {
  try {
    if (cachedPrintTimer) {
      clearTimeout(cachedPrintTimer);
      cachedPrintTimer = null;
    }
    pendingCachedPrintState = null;
    itemsCacheMem = null;
    itemsCacheLayoutOk = false;
    const db = await openCacheDB();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Non-blocking fail-safe
  }
}

export async function clearAllFaktursInTiDB(): Promise<void> {
  await clearLocalCachedFakturs();
  try {
    await fetch("/api/tidb?action=clear_all_fakturs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "clear_all_fakturs" }),
    });
  } catch (err) {
    console.warn("[TiDB Clear] Failed to clear TiDB fakturs:", err);
  }
}


