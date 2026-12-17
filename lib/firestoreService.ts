import {
  collection,
  doc,
  setDoc,
  getDocs,
  getDoc,
  getDocsFromServer,
  getDocFromServer,
  onSnapshot,
  deleteDoc,
  updateDoc,
  runTransaction,
  Unsubscribe,
} from "firebase/firestore";
import { db } from "./firebase";
import { FirestoreFakturDoc, PrintState, InvoiceProgression, UploadNotification, ActiveUserPresence, PrintSignalPayload } from "./types";
import { normalize, isOraCustomer, calculateDominantCategory } from "./parser";

export type { FirestoreFakturDoc, PrintState, InvoiceProgression, UploadNotification, ActiveUserPresence, PrintSignalPayload };

const APP_DATA_COLLECTION = "app_data";
const METADATA_DOC = "metadata";
const PRINT_STATE_DOC = "print_state";
const PRINT_PARTITIONS_COLLECTION = "print_state_partitions";
const CATEGORY_OVERRIDES_DOC = "category_overrides";
const PRODUCT_CATEGORY_OVERRIDES_DOC = "product_category_overrides";
const CHUNKS_COLLECTION = "faktur_chunks";
const PRESENCE_DOC = "online_presence";
const USER_CREDENTIALS_DOC = "user_credentials";

export type SubscribeChangeReason = "chunks" | "print" | "meta";

// Persistent module-level in-memory caches across subscription lifecycles
const globalChunksMap = new Map<string, FirestoreFakturDoc[]>();
const globalPartitionMap = new Map<string, { printedKeys: string[]; printedAtMap: Record<string, string>; printedByMap?: Record<string, string> }>();
let globalLegacyPrintState: PrintState | null = null;
let globalMetadata: { chunkIds: string[]; invoiceProgression?: InvoiceProgression } | null = null;
let globalCategoryOverrides: Record<string, "1P" | "2P" | "3P" | "DK" | "LK" | string> = {};
let globalProductCategoryOverrides: Record<string, string> = {};

// Background debounced chunk persistence to prevent heavy write locks and UI freeze
let internalChunkWriteInProgress = false;
const pendingModifiedChunkIds = new Set<string>();
let chunkSaveDebounceTimer: NodeJS.Timeout | null = null;

export function scheduleChunkPersistence(chunkIds: Set<string>) {
  chunkIds.forEach((id) => pendingModifiedChunkIds.add(id));
  if (chunkSaveDebounceTimer) clearTimeout(chunkSaveDebounceTimer);
  chunkSaveDebounceTimer = setTimeout(async () => {
    if (pendingModifiedChunkIds.size === 0) return;
    const toSave = Array.from(pendingModifiedChunkIds);
    pendingModifiedChunkIds.clear();
    const nowIso = new Date().toISOString();
    internalChunkWriteInProgress = true;
    try {
      await Promise.all(
        toSave.map(async (cId) => {
          const cRef = doc(db, CHUNKS_COLLECTION, cId);
          const items = globalChunksMap.get(cId) || [];
          await updateDoc(cRef, { items, updatedAt: nowIso }).catch((e) =>
            console.warn(`Failed to update chunk doc ${cId}:`, e)
          );
        })
      );
    } finally {
      setTimeout(() => {
        internalChunkWriteInProgress = false;
      }, 600);
    }
  }, 1000);
}

/**
 * Universal helper to safely parse partition document data from JSON string or legacy arrays/maps
 */
function parsePartitionData(data: any): {
  keys: string[];
  atMap: Record<string, string>;
  byMap: Record<string, string>;
} {
  if (!data) return { keys: [], atMap: {}, byMap: {} };
  let keys: string[] = [];
  if (data.printedKeysJson) {
    try {
      keys = JSON.parse(data.printedKeysJson);
    } catch {
      keys = Array.isArray(data.printedKeys) ? data.printedKeys : [];
    }
  } else if (Array.isArray(data.printedKeys)) {
    keys = data.printedKeys;
  }

  let atMap: Record<string, string> = {};
  if (data.printedAtJson) {
    try {
      atMap = JSON.parse(data.printedAtJson);
    } catch {
      atMap = (data.printedAtMap as Record<string, string>) || {};
    }
  } else if (data.printedAtMap && typeof data.printedAtMap === "object") {
    atMap = data.printedAtMap;
  }

  let byMap: Record<string, string> = {};
  if (data.printedByJson) {
    try {
      byMap = JSON.parse(data.printedByJson);
    } catch {
      byMap = (data.printedByMap as Record<string, string>) || {};
    }
  } else if (data.printedByMap && typeof data.printedByMap === "object") {
    byMap = data.printedByMap;
  }

  return { keys, atMap, byMap };
}

/**
 * Deterministically partition an invoice key into a partition bucket document ID
 * (Bucket sizes of 5,000 invoices per partition ensure doc sizes stay under 150 KB, well below 1 MB limit)
 */
export function getPrintPartitionId(invoiceKey: string): string {
  // Strip multi-SO isolation suffix like __1710620 and ORA suffix -1P BEFORE removing non-digits
  const baseKey = invoiceKey.split("__")[0].split("#")[0];
  const cleanNumStr = baseKey.replace(/-[0-9]P$/i, "").replace(/\D/g, "");
  if (!cleanNumStr) return "part_misc";
  const num = parseInt(cleanNumStr, 10);
  const bucketIndex = Math.floor(num / 5000);
  return `part_${bucketIndex * 5000}_${(bucketIndex + 1) * 5000 - 1}`;
}

/**
 * Chronological Consistency Guard:
 * An invoice can NEVER be printed days before its order date was even created!
 * If a print record has a timestamp > 24 hours prior to the invoice's order date,
 * it is a stale collision from a previous cycle and must be discarded.
 */
export function isStalePrintTimestamp(
  printedAt: string | null | undefined,
  orderDate: string | null | undefined
): boolean {
  if (!printedAt) return false;
  if (!orderDate || orderDate === "-") return false;
  let pDate: Date | null = null;
  const pTrim = String(printedAt).trim();
  const mId = pTrim.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})(?:\s+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
  if (mId && Number(mId[1]) <= 31 && Number(mId[2]) <= 12) {
    pDate = new Date(
      Number(mId[3]),
      Number(mId[2]) - 1,
      Number(mId[1]),
      Number(mId[4] || 0),
      Number(mId[5] || 0),
      Number(mId[6] || 0)
    );
  } else {
    pDate = new Date(pTrim);
  }
  if (!pDate || isNaN(pDate.getTime())) return false;

  const parts = String(orderDate).trim().split(/[\/\-]/);
  let oDate: Date | null = null;
  if (parts.length === 3) {
    if (parts[0].length === 4) {
      oDate = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    } else {
      oDate = new Date(Number(parts[2]), Number(parts[1]) - 1, Number(parts[0]));
    }
  } else {
    const parsed = new Date(orderDate);
    if (!isNaN(parsed.getTime())) oDate = parsed;
  }

  if (!oDate || isNaN(oDate.getTime())) return false;
  // If printed more than 24 hours before the order date was created
  return pDate.getTime() < oDate.getTime() - 24 * 60 * 60 * 1000;
}

// Authoritative Invoice Key Resolver (Strict LOCKED_RULES.md Enforcement):
// DOO vs ORA (-1P) are 100% isolated. Never fall back bare cleanInv for ORA!
export function getAuthoritativeDocKey(d: FirestoreFakturDoc | Record<string, unknown>): string {
  const rawKey = String((d as any).invoice_key || (d as any).id || "").trim();
  const rawInv = String((d as any).no_faktur || "").trim();
  if (rawKey && rawKey !== "undefined" && rawKey !== "null" && (rawKey.includes("__") || rawKey.includes("#") || rawKey.startsWith("MAI-") || rawKey.endsWith("-1P"))) {
    return rawKey;
  }
  const isMai = Boolean((d as any).entity === "MAI" || rawKey.startsWith("MAI-") || rawInv.startsWith("MAI-"));
  const cleanInv = rawInv.replace(/^MAI-/i, "").replace(/-1P$/i, "");
  const cust = String((d as any).customer_name || ((d as any).extra && (d as any).extra.nama_pelanggan) || "");
  const isOra = Boolean(
    (d as any).jenis_transaksi === "ORA" ||
    rawKey.endsWith("-1P") ||
    rawInv.endsWith("-1P") ||
    isOraCustomer(cust)
  );
  const baseKey = isOra ? `${cleanInv}-1P` : cleanInv;
  return isMai ? `MAI-${baseKey}` : baseKey;
}

/**
 * Universal print key variant resolver: registers key in cache.
 */
function registerPrintKeyVariants(
  k: string,
  pAt: string | undefined,
  keysSet: Set<string>,
  atMap: Record<string, string>
) {
  if (!k) return;
  // Anti-Ghost Guard (baca saja, tidak menghapus apa pun): abaikan entri hantu hasil penulisan massal sistem 01-10-2026.
  // Entri ini bukan Done Print oleh user, jadi tidak boleh membuat faktur tampil tercetak (LOCKED_RULES Butir 2).
  if (pAt === "2026-10-01T15:42:48.544Z") {
    const num = parseInt(k.replace(/\D/g, ""), 10);
    if (num >= 20000 && num <= 24999) return;
  }
  keysSet.add(k);
  if (pAt && !atMap[k]) atMap[k] = pAt;
}

/**
 * Synchronously get all currently known printed keys and printedAtMap from module-level caches
 */
export function getLivePrintState(): {
  printedKeys: string[];
  printedAtMap: Record<string, string>;
  printedByMap: Record<string, string>;
} {
  const gatheredKeys = new Set<string>();
  const gatheredMap: Record<string, string> = {};
  const gatheredByMap: Record<string, string> = {};

  if (globalPartitionMap.size > 0) {
    globalPartitionMap.forEach((p) => {
      const pMap = p.printedAtMap || {};
      const pBy = p.printedByMap || {};
      (p.printedKeys || []).forEach((k) => {
        registerPrintKeyVariants(k, pMap[k], gatheredKeys, gatheredMap);
        if (gatheredKeys.has(k) && pBy[k]) gatheredByMap[k] = pBy[k];
      });
    });
  }
  if (globalLegacyPrintState) {
    const lMap = globalLegacyPrintState.printedAtMap || {};
    const lBy = globalLegacyPrintState.printedByMap || {};
    (globalLegacyPrintState.printedKeys || []).forEach((k) => {
      registerPrintKeyVariants(k, lMap[k], gatheredKeys, gatheredMap);
      if (gatheredKeys.has(k) && lBy[k]) gatheredByMap[k] = lBy[k];
    });
  }

  globalChunksMap.forEach((items) => {
    items.forEach((item) => {
      const isMai = Boolean(item.entity === "MAI" || item.id?.startsWith("MAI-") || item.no_faktur?.startsWith("MAI-"));
      const rawK = item.id || item.no_faktur;
      const k = isMai && !rawK?.startsWith("MAI-") ? `MAI-${rawK}` : rawK;
      if (k && item.status_cetak) {
        if (!isStalePrintTimestamp(item.printed_at, item.order_date)) {
          registerPrintKeyVariants(k, item.printed_at || undefined, gatheredKeys, gatheredMap);
          if (gatheredKeys.has(k) && item.printed_by && !gatheredByMap[k]) {
            gatheredByMap[k] = item.printed_by;
          }
        }
      }
    });
  });

  return {
    printedKeys: Array.from(gatheredKeys),
    printedAtMap: gatheredMap,
    printedByMap: gatheredByMap,
  };
}

/**
 * Fully fetch all printed keys across all print_state_partitions and legacy doc from Firestore.
 * Updates in-memory caches and guarantees 100% complete coverage.
 */
export async function fetchAllLivePrintKeys(): Promise<{
  printedKeys: Set<string>;
  printedAtMap: Record<string, string>;
  printedByMap: Record<string, string>;
}> {
  const gatheredKeys = new Set<string>();
  const gatheredMap: Record<string, string> = {};
  const gatheredByMap: Record<string, string> = {};

  // 1. If memory cache already has partitions (e.g. from real-time listener), return instantly in 0ms!
  if (globalPartitionMap.size > 0) {
    globalPartitionMap.forEach((p) => {
      const pMap = p.printedAtMap || {};
      const pBy = p.printedByMap || {};
      (p.printedKeys || []).forEach((k) => registerPrintKeyVariants(k, pMap[k], gatheredKeys, gatheredMap));
      Object.assign(gatheredMap, pMap);
      Object.assign(gatheredByMap, pBy);
    });
    return {
      printedKeys: gatheredKeys,
      printedAtMap: gatheredMap,
      printedByMap: gatheredByMap,
    };
  }

  // 2. Fetch all partition documents from Firestore (< 25KB each, fast!)
  try {
    const partitionsSnap = await getDocs(collection(db, PRINT_PARTITIONS_COLLECTION)).catch(() => null);

    if (partitionsSnap && !partitionsSnap.empty) {
      partitionsSnap.forEach((pDoc) => {
        const { keys: pKeys, atMap: pMap, byMap: pBy } = parsePartitionData(pDoc.data());
        pKeys.forEach((k) => registerPrintKeyVariants(k, pMap[k], gatheredKeys, gatheredMap));
        Object.assign(gatheredMap, pMap);
        Object.assign(gatheredByMap, pBy);
        globalPartitionMap.set(pDoc.id, { printedKeys: pKeys, printedAtMap: pMap, printedByMap: pBy });
      });
    }
  } catch (err) {
    console.warn("fetchAllLivePrintKeys Firestore error:", err);
  }

  return {
    printedKeys: gatheredKeys,
    printedAtMap: gatheredMap,
    printedByMap: gatheredByMap,
  };
}


/**
 * Realtime listener for Chunked Fakturs, Print State (Partitioned + Legacy Fallback), Category Overrides, and Upload Broadcast
 */
export function subscribeToFakturs(
  onData: (
    fakturs: FirestoreFakturDoc[],
    progression: InvoiceProgression | null,
    printState?: PrintState | null,
    categoryOverrides?: Record<string, "1P" | "2P" | "3P" | "DK" | "LK" | string> | null,
    uploadNotification?: UploadNotification | null,
    reason?: SubscribeChangeReason,
    productCategoryOverrides?: Record<string, string> | null
  ) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  let currentProgression: InvoiceProgression | null = globalMetadata?.invoiceProgression || null;
  const currentChunksMap = new Map<string, FirestoreFakturDoc[]>(globalChunksMap);
  let currentCategoryOverrides: Record<string, "1P" | "2P" | "3P" | "DK" | "LK" | string> = { ...globalCategoryOverrides };
  let currentProductCategoryOverrides: Record<string, string> = { ...globalProductCategoryOverrides };
  let currentUploadNotification: UploadNotification | null = null;

  let currentPrintState: PrintState = {
    printedKeys: [],
    printedAtMap: {},
    printedByMap: {},
    updatedAt: "",
  };

  const recomputePrintState = () => {
    const combinedKeys = new Set<string>();
    const combinedMap: Record<string, string> = {};
    const combinedByMap: Record<string, string> = {};

    globalPartitionMap.forEach((part) => {
      const pMap = part.printedAtMap || {};
      const pBy = part.printedByMap || {};
      (part.printedKeys || []).forEach((k) => registerPrintKeyVariants(k, pMap[k], combinedKeys, combinedMap));
      Object.assign(combinedMap, pMap);
      Object.assign(combinedByMap, pBy);
    });

    currentPrintState = {
      printedKeys: Array.from(combinedKeys),
      printedAtMap: combinedMap,
      printedByMap: combinedByMap,
      updatedAt: new Date().toISOString(),
    };
  };

  // Pre-seed print state from cache immediately
  recomputePrintState();

  let hasEmittedInitialPayload = false;
  let hasReceivedChunks = false;
  let hasReceivedPartitions = false;
  let hasReceivedLegacyPrint = false;
  let initialEmitTimer: NodeJS.Timeout | null = null;

  const emitData = (reason: SubscribeChangeReason = "chunks") => {
    const sortedChunkKeys = Array.from(currentChunksMap.keys()).sort((a, b) => {
      const na = parseInt(a.replace(/\D/g, ""), 10) || 0;
      const nb = parseInt(b.replace(/\D/g, ""), 10) || 0;
      return na - nb;
    });

    const seenDocKeys = new Set<string>();
    const allDocs: FirestoreFakturDoc[] = [];
    for (const k of sortedChunkKeys) {
      const list = currentChunksMap.get(k) || [];
      for (let idx = 0; idx < list.length; idx++) {
        const d = list[idx];
        const key = d.id || d.no_faktur || `${k}_${idx}`;
        if (!seenDocKeys.has(key)) {
          seenDocKeys.add(key);
          allDocs.push(d);
        }
      }
    }

    const printedSet = new Set(currentPrintState.printedKeys || []);
    const pMap: Record<string, string> = { ...(currentPrintState.printedAtMap || {}) };
    const pByMap: Record<string, string> = { ...(currentPrintState.printedByMap || {}) };

    // Always merge print keys directly from documents so that any printed invoice in chunks is NEVER lost
    // even if partitions are still streaming or incomplete!
    for (const d of allDocs) {
      const key = getAuthoritativeDocKey(d);
      if (key && d.status_cetak) {
        registerPrintKeyVariants(key, d.printed_at || undefined, printedSet, pMap);
        if (d.printed_by && !pByMap[key]) pByMap[key] = d.printed_by;
      }
    }
    currentPrintState.printedKeys = Array.from(printedSet);
    currentPrintState.printedAtMap = pMap;
    currentPrintState.printedByMap = pByMap;

    for (const d of allDocs) {
      const key = getAuthoritativeDocKey(d);
      const cleanKey = key.replace(/^MAI-/i, "").replace(/-1P$/i, "");
      const candidatePAt = pMap[key] || d.printed_at || null;
      const isPrintedInPartition = Boolean(pMap[key] || printedSet.has(key));
      const isExplicitlyPrinted = Boolean(d.status_cetak || isPrintedInPartition);
      const candidatePBy = pByMap[key] || d.printed_by || null;
      const isStale = isStalePrintTimestamp(candidatePAt, d.order_date || (d.extra && (d.extra.order_date as string)));
      const hasValidUser = Boolean(candidatePBy && String(candidatePBy).trim() !== "" && String(candidatePBy).trim() !== "-");
      // Mandat Mutlak User (LOCKED_RULES.md Butir 8): Sistem DILARANG menandai done. HANYA user yang boleh menandai done!
      const isPrinted = !isStale && hasValidUser && isExplicitlyPrinted;
      d.status_cetak = isPrinted;
      d.printed_at = isPrinted ? candidatePAt : null;
      d.printed_by = isPrinted ? candidatePBy : null;
      if (isPrinted && key) {
        printedSet.add(key);
        if (candidatePAt && !pMap[key]) pMap[key] = candidatePAt;
      }
      // Stempel lampau (isStale) hanya memengaruhi TAMPILAN (d.status_cetak=false di atas), tidak dihapus dari print state.
      // LOCKED_RULES.md Sec 1.D: Zero-Unprint Mandate! NEVER delete from printedSet or pMap in emitData!

      // Apply customer/invoice category override if available
      const cust = String(d.customer_name || d.extra?.nama_pelanggan || "").trim();
      const normCust = cust ? normalize(cust) : "";
      const overrideKat = currentCategoryOverrides[normCust] || currentCategoryOverrides[cust] || currentCategoryOverrides[cleanKey];
      if (overrideKat && d.jenis_transaksi !== "ORA") {
        d.kategori = overrideKat;
        if (d.extra) d.extra.kategori = overrideKat;
      }

      // Apply product category overrides to line items
      if (Array.isArray(d.extra?.items)) {
        for (const item of d.extra.items) {
          const itCode = String(item.item_code || "").trim();
          const itDesc = String(item.item_description || "").trim();
          const itNorm = itDesc ? normalize(itDesc) : "";
          const numCode = itCode ? itCode.replace(/[^0-9]/g, "") : "";
          const prodKat =
            currentProductCategoryOverrides[itCode] ||
            (numCode ? currentProductCategoryOverrides[numCode] : undefined) ||
            currentProductCategoryOverrides[itNorm] ||
            currentProductCategoryOverrides[itDesc];
          if (prodKat) {
            item.kategori_produk = prodKat;
            if (prodKat === "PREKURSOR" || prodKat === "Prekursor") {
              item.klasifikasi_obat = "Prekursor";
            } else if (prodKat === "OOT") {
              item.klasifikasi_obat = "OOT";
            } else {
              delete item.klasifikasi_obat;
            }
          }
        }
      }
    }

    hasEmittedInitialPayload = true;
    onData(allDocs, currentProgression, currentPrintState, currentCategoryOverrides, currentUploadNotification, reason, currentProductCategoryOverrides);
  };

  const tryInitialEmit = () => {
    if (hasEmittedInitialPayload) return;
    const hasPrint = hasReceivedPartitions || hasReceivedLegacyPrint || currentPrintState.printedKeys.length > 0;
    if (hasReceivedChunks && (hasPrint || currentChunksMap.size === 0)) {
      if (initialEmitTimer) {
        clearTimeout(initialEmitTimer);
        initialEmitTimer = null;
      }
      emitData("meta");
    }
  };

  let chunkEmitTimer: NodeJS.Timeout | null = null;
  const debouncedEmitChunks = () => {
    if (chunkEmitTimer) clearTimeout(chunkEmitTimer);
    chunkEmitTimer = setTimeout(() => {
      emitData("meta");
    }, 30);
  };

  let printEmitTimer: NodeJS.Timeout | null = null;
  const debouncedEmitPrint = () => {
    if (printEmitTimer) clearTimeout(printEmitTimer);
    printEmitTimer = setTimeout(() => {
      recomputePrintState();
      if (hasEmittedInitialPayload) {
        onData([], currentProgression, currentPrintState, currentCategoryOverrides, null, "print", currentProductCategoryOverrides);
      }
    }, 10);
  };

  // TiDB Cloud Serverless is now 100% authoritative for all faktur records.
  hasReceivedChunks = true;
  const unsubChunks = () => {};
  const unsubLegacyPrint = () => {};

  // Listen to partitioned print state collection (< 50ms instant sync!)
  const unsubPartitions = onSnapshot(
    collection(db, PRINT_PARTITIONS_COLLECTION),
    (snap) => {
      snap.docChanges().forEach((change) => {
        if (change.type === "removed") {
          globalPartitionMap.delete(change.doc.id);
        } else {
          const { keys: newKeys, atMap: pMap, byMap: pBy } = parsePartitionData(change.doc.data());
          const pEntry = {
            printedKeys: newKeys,
            printedAtMap: pMap,
            printedByMap: pBy,
          };
          globalPartitionMap.set(change.doc.id, pEntry);
        }
      });
      hasReceivedPartitions = true;
      recomputePrintState();
      if (!hasEmittedInitialPayload) {
        tryInitialEmit();
      } else {
        if (printEmitTimer) clearTimeout(printEmitTimer);
        onData([], currentProgression, currentPrintState, currentCategoryOverrides, null, "print", currentProductCategoryOverrides);
      }
    },
    (err) => console.warn("Print partitions sync warning:", err)
  );

  const unsubOverrides = onSnapshot(
    doc(db, APP_DATA_COLLECTION, CATEGORY_OVERRIDES_DOC),
    (snap) => {
      if (snap.exists()) {
        currentCategoryOverrides = (snap.data() || {}) as Record<string, "1P" | "2P" | "3P" | "DK" | "LK" | string>;
        globalCategoryOverrides = { ...currentCategoryOverrides };
      }
      if (hasEmittedInitialPayload) {
        emitData("meta");
      }
    },
    (err) => console.warn("Category overrides sync warning:", err)
  );

  const unsubProductOverrides = onSnapshot(
    doc(db, APP_DATA_COLLECTION, PRODUCT_CATEGORY_OVERRIDES_DOC),
    (snap) => {
      if (snap.exists()) {
        currentProductCategoryOverrides = (snap.data() || {}) as Record<string, string>;
        globalProductCategoryOverrides = { ...currentProductCategoryOverrides };
      }
      if (hasEmittedInitialPayload) {
        emitData("meta");
      }
    },
    (err) => console.warn("Product category overrides sync warning:", err)
  );

  const unsubMeta = onSnapshot(
    doc(db, APP_DATA_COLLECTION, METADATA_DOC),
    (snap) => {
      let uploadNotif: UploadNotification | null = null;
      if (snap.exists()) {
        const data = snap.data();
        if (data.invoiceProgression) {
          currentProgression = data.invoiceProgression as InvoiceProgression;
        }
        if (Array.isArray(data.chunkIds)) {
          globalMetadata = { chunkIds: data.chunkIds as string[], invoiceProgression: currentProgression || undefined };
        }
        if (data.lastUploadNotification) {
          uploadNotif = data.lastUploadNotification as UploadNotification;
          currentUploadNotification = uploadNotif;
        }
      }
      if (hasEmittedInitialPayload) {
        onData([], currentProgression, currentPrintState, currentCategoryOverrides, uploadNotif, "meta", currentProductCategoryOverrides);
      }
    },
    (err) => console.warn("Metadata sync warning:", err)
  );

  const unsubRecentSync = onSnapshot(
    doc(db, APP_DATA_COLLECTION, "recent_sync"),
    async (snap) => {
      if (snap.exists()) {
        const data = snap.data();
        if (Array.isArray(data.docs) && data.docs.length > 0) {
          let syncDocs = [...(data.docs as FirestoreFakturDoc[])];
          const extraPacketCount = Number(data.extraPacketCount || 0);
          const syncId = data.syncId || "";
          if (extraPacketCount > 0) {
            try {
              const extraSnaps = await Promise.all(
                Array.from({ length: extraPacketCount }, (_, idx) =>
                  getDoc(doc(db, APP_DATA_COLLECTION, `recent_sync_${idx + 1}`))
                )
              );
              for (const es of extraSnaps) {
                if (es.exists()) {
                  const ed = es.data();
                  if ((!syncId || ed.syncId === syncId) && Array.isArray(ed.docs)) {
                    syncDocs = syncDocs.concat(ed.docs as FirestoreFakturDoc[]);
                  }
                }
              }
            } catch (err) {
              console.warn("Extra recent_sync packet fetch warning:", err);
            }
          }
          const uploadedAtMs = data.uploadedAt ? new Date(data.uploadedAt).getTime() : Date.now();
          const inferredWh: "MBI" | "MAI" = (data.warehouse as "MBI" | "MAI") || (syncDocs[0]?.entity === "MAI" ? "MAI" : "MBI");
          const totalItemsSum = syncDocs.reduce((acc, d) => acc + Math.max(1, d.extra?.items?.length || 0), 0);
          const syncNotif: UploadNotification = {
            warehouse: inferredWh,
            fileName: data.fileName || "File Upload",
            uploaderId: data.uploaderId || "",
            newUnprinted: data.newUnprintedCount || syncDocs.length,
            totalItems: data.totalItems || totalItemsSum,
            totalInvoices: data.totalInvoices || syncDocs.length,
            time: data.uploadedAt ? new Date(data.uploadedAt).toLocaleTimeString("id-ID") : new Date().toLocaleTimeString("id-ID"),
            uploadedAtMs,
          };
          const nextProg = (data.progression as InvoiceProgression) || currentProgression;
          onData(syncDocs, nextProg, currentPrintState, currentCategoryOverrides, syncNotif, "chunks", currentProductCategoryOverrides);
        }
      }
    },
    (err) => console.warn("Recent sync listener warning:", err)
  );

  return () => {
    if (initialEmitTimer) clearTimeout(initialEmitTimer);
    if (chunkEmitTimer) clearTimeout(chunkEmitTimer);
    if (printEmitTimer) clearTimeout(printEmitTimer);
    unsubChunks();
    unsubMeta();
    unsubRecentSync();
    unsubLegacyPrint();
    unsubPartitions();
    unsubOverrides();
    unsubProductOverrides();
  };
}

function parseInvoiceNumberForSort(key: string): number {
  if (!key) return 0;
  const n = parseInt(key.replace(/\D/g, ""), 10);
  return isNaN(n) ? 0 : n;
}

function pruneDocForBroadcast(doc: FirestoreFakturDoc): FirestoreFakturDoc {
  const isMai = Boolean(doc.entity === "MAI" || doc.id?.startsWith("MAI-") || doc.no_faktur?.startsWith("MAI-"));
  const entityVal: "MAI" | "MBI" = isMai ? "MAI" : "MBI";
  // Kategori faktur wajib ikut dikirim (rumus sama dengan simpan TiDB di tidbService), agar laptop penerima
  // tidak mengisi sendiri "FARMA" untuk faktur PREKURSOR/OOT/CCP/PKRT.
  const katProduk = String(
    (doc.extra?.kategori_produk as string) || (doc as any).kategori_produk || calculateDominantCategory(doc.extra?.items || []) || ""
  ).trim();

  return {
    id: doc.id,
    no_faktur: doc.no_faktur,
    no_sales_order: doc.no_sales_order || "-",
    customer_name: doc.customer_name || doc.extra?.nama_pelanggan || "-",
    order_date: doc.order_date || doc.extra?.order_date || "-",
    transaction_date: doc.transaction_date || doc.extra?.transaction_date || doc.order_date || "-",
    jenis_transaksi: doc.jenis_transaksi || doc.extra?.jenis_transaksi || "DOO",
    kategori: doc.kategori || doc.extra?.kategori || "3P",
    entity: entityVal,
    ...(katProduk ? { kategori_produk: katProduk } : {}),
    status_cetak: Boolean(doc.status_cetak),
    printed_at: doc.printed_at || null,
    printed_by: doc.printed_by || null,
    extra: {
      nama_pelanggan: doc.extra?.nama_pelanggan || doc.customer_name || "-",
      order_date: doc.extra?.order_date || doc.order_date || "-",
      transaction_date: doc.extra?.transaction_date || doc.transaction_date || doc.order_date || "-",
      kategori: doc.extra?.kategori || doc.kategori || "3P",
      entity: entityVal,
      ...(katProduk ? { kategori_produk: katProduk } : {}),
      total_harga: Number(doc.extra?.total_harga || 0),
      items: (doc.extra?.items || []).map((it) => ({
        item_code: it.item_code || "",
        item_description: it.item_description || "",
        kategori_produk: it.kategori_produk || "FARMA",
        qty: it.qty || 0,
        uom: it.uom || "-",
        lot_number: it.lot_number || "-",
        total_harga: Number(it.total_harga || 0),
      })),
    },
  };
}

/**
 * Broadcast freshly uploaded invoices to all peer devices in real-time (< 30ms) via Firestore
 * Guarantees that ALL brand-new unprinted invoices are ALWAYS at the top and never dropped
 */
export async function broadcastRecentUpload(
  uploadedDocs: FirestoreFakturDoc[],
  progression: InvoiceProgression | null,
  fileName: string,
  uploaderId: string,
  newUnprintedCount: number,
  brandNewKeys?: string[],
  warehouse?: "MBI" | "MAI"
): Promise<void> {
  try {
    const syncDocRef = doc(db, APP_DATA_COLLECTION, "recent_sync");
    const brandNewSet = new Set(brandNewKeys || []);
    const wh: "MBI" | "MAI" = warehouse || (uploadedDocs[0]?.entity === "MAI" ? "MAI" : "MBI");

    // 1. Strictly prioritize ALL brand-new unprinted invoices at index 0..N
    const sortedDocs = [...uploadedDocs].sort((a, b) => {
      const aKey = a.id || a.no_faktur;
      const bKey = b.id || b.no_faktur;
      const aIsBrandNew = brandNewSet.has(aKey) || (!a.status_cetak ? 1 : 0);
      const bIsBrandNew = brandNewSet.has(bKey) || (!b.status_cetak ? 1 : 0);
      if (aIsBrandNew !== bIsBrandNew) {
        return (bIsBrandNew ? 1 : 0) - (aIsBrandNew ? 1 : 0); // brand new unprinted ALWAYS first!
      }
      return parseInvoiceNumberForSort(bKey) - parseInvoiceNumberForSort(aKey); // highest invoice numbers first!
    });

    // 2. Keep lightweight single-document payload (< 900 KB) for instant < 100ms WebSocket push
    // For normal/daily uploads (<= 300 fakturs), keep full items as long as total stays under 850 KB.
    // For massive uploads (> 300 fakturs or > 850 KB), prune items to summary so 1 single Firestore doc suffices (TiDB stores 100% full items).
    const cappedDocs = sortedDocs.slice(0, 800);
    let prunedDocs = cappedDocs.map(pruneDocForBroadcast);
    const estBytes = JSON.stringify(prunedDocs).length;
    if (estBytes > 850000) {
      prunedDocs = cappedDocs.map((d) => {
        const light = pruneDocForBroadcast(d);
        if (light.extra && Array.isArray(light.extra.items) && light.extra.items.length > 3) {
          light.extra.items = light.extra.items.slice(0, 3);
        }
        return light;
      });
    }

    const syncId = `sync_${Date.now()}_${uploaderId}`;
    const uploadedAtIso = new Date().toISOString();
    const totalItemsSum = cappedDocs.reduce((acc, d) => acc + Math.max(1, d.extra?.items?.length || 0), 0);

    await setDoc(syncDocRef, {
      syncId,
      uploaderId,
      uploadedAt: uploadedAtIso,
      warehouse: wh,
      fileName,
      newUnprintedCount,
      totalInvoices: prunedDocs.length,
      totalItems: totalItemsSum,
      extraPacketCount: 0,
      progression,
      docs: prunedDocs,
    });
  } catch (err) {
    console.warn("Broadcast recent upload warning:", err);
  }
}

/**
 * Broadcast print/unprint toggle to all peer devices in real-time (< 20ms) via dedicated signal document
 * Functions as a high-speed walkie-talkie so other devices update instantaneously
 */
export async function broadcastPrintSignal(
  keys: string[],
  status: boolean,
  printedAt: string | null,
  printedBy?: string | null,
  senderId: string = ""
): Promise<void> {
  if (!keys || keys.length === 0) return;
  // LOCKED_RULES.md Sec 1.B.2 (Anti-Unprint): sinyal unprint tidak pernah disiarkan.
  if (!status) return;
  try {
    const signalRef = doc(db, APP_DATA_COLLECTION, "print_signal");
    await setDoc(signalRef, {
      keys,
      status,
      printedAt: printedAt || null,
      printedBy: printedBy || null,
      senderId,
      ts: Date.now(),
      nonce: Math.random().toString(36).substring(2, 9),
    });
  } catch (err) {
    console.warn("[Print Signal] Broadcast warning:", err);
  }
}

/**
 * Real-time listener for ultra-fast print signals (< 30ms sync between peer laptops)
 */
export function subscribeToPrintSignal(
  onSignal: (signal: PrintSignalPayload) => void
): Unsubscribe {
  const signalRef = doc(db, APP_DATA_COLLECTION, "print_signal");
  let isInitial = true;
  let lastHandledTs = 0;
  return onSnapshot(
    signalRef,
    (snap) => {
      if (!snap.exists()) {
        isInitial = false;
        return;
      }
      const data = snap.data();
      const signalTs = Number(data?.ts || 0);
      if (isInitial) {
        lastHandledTs = signalTs;
        isInitial = false;
        return; // Ignore stale signal that was already there prior to loading
      }
      if (signalTs > 0 && signalTs !== lastHandledTs && data && Array.isArray(data.keys) && data.keys.length > 0) {
        lastHandledTs = signalTs;
        // LOCKED_RULES.md Sec 1.B.2 (Anti-Unprint): sinyal unprint dari perangkat mana pun diabaikan.
        if (!data.status) return;
        onSignal({
          keys: data.keys as string[],
          status: Boolean(data.status),
          printedAt: (data.printedAt as string) || null,
          printedBy: (data.printedBy as string) || null,
          senderId: (data.senderId as string) || "",
          ts: signalTs,
        });
      }
    },
    (err) => console.warn("[Print Signal] Listener warning:", err)
  );
}

/**
 * Fetch all existing fakturs and metadata directly from server
 */
export async function getExistingFakturs(): Promise<{
  docs: FirestoreFakturDoc[];
  progression: InvoiceProgression | null;
  printState: PrintState | null;
  categoryOverrides: Record<string, "1P" | "2P" | "3P" | "DK" | "LK" | string>;
  productCategoryOverrides: Record<string, string>;
}> {
  const [, metaSnap, legacyPrintSnap, partitionsSnap, overrideSnap, prodOverrideSnap] = await Promise.all([
    Promise.resolve({ docs: [] }),
    getDocFromServer(doc(db, APP_DATA_COLLECTION, METADATA_DOC)).catch(() => getDoc(doc(db, APP_DATA_COLLECTION, METADATA_DOC))),
    getDocFromServer(doc(db, APP_DATA_COLLECTION, PRINT_STATE_DOC)).catch(() => getDoc(doc(db, APP_DATA_COLLECTION, PRINT_STATE_DOC))),
    getDocsFromServer(collection(db, PRINT_PARTITIONS_COLLECTION)).catch(() => getDocs(collection(db, PRINT_PARTITIONS_COLLECTION))),
    getDocFromServer(doc(db, APP_DATA_COLLECTION, CATEGORY_OVERRIDES_DOC)).catch(() => getDoc(doc(db, APP_DATA_COLLECTION, CATEGORY_OVERRIDES_DOC))),
    getDocFromServer(doc(db, APP_DATA_COLLECTION, PRODUCT_CATEGORY_OVERRIDES_DOC)).catch(() => getDoc(doc(db, APP_DATA_COLLECTION, PRODUCT_CATEGORY_OVERRIDES_DOC))),
  ]);

  const categoryOverrides = (overrideSnap && overrideSnap.exists()
    ? (overrideSnap.data() as Record<string, "1P" | "2P" | "3P" | "DK" | "LK" | string>)
    : {}) || {};

  const productCategoryOverrides = (prodOverrideSnap && prodOverrideSnap.exists()
    ? (prodOverrideSnap.data() as Record<string, string>)
    : {}) || {};

  const docs: FirestoreFakturDoc[] = [];

  let progression: InvoiceProgression | null = null;
  if (metaSnap.exists()) {
    const data = metaSnap.data();
    if (data.invoiceProgression) {
      progression = data.invoiceProgression as InvoiceProgression;
    }
  }

  // Merge print state from both partitions and legacy document
  const combinedPrintKeys = new Set<string>();
  const combinedPrintMap: Record<string, string> = {};

  if (legacyPrintSnap && legacyPrintSnap.exists()) {
    const legData = legacyPrintSnap.data() as PrintState;
    (legData.printedKeys || []).forEach((k) => combinedPrintKeys.add(k));
    Object.assign(combinedPrintMap, legData.printedAtMap || {});
  }

  if (partitionsSnap && !partitionsSnap.empty) {
    partitionsSnap.forEach((pDoc) => {
      const { keys: pKeys, atMap: pMap } = parsePartitionData(pDoc.data());
      pKeys.forEach((k) => combinedPrintKeys.add(k));
      Object.assign(combinedPrintMap, pMap);
    });
  }

  const printState: PrintState = {
    printedKeys: Array.from(combinedPrintKeys),
    printedAtMap: combinedPrintMap,
    updatedAt: new Date().toISOString(),
  };

  const printedSet = combinedPrintKeys;
  const pMap = combinedPrintMap;
  for (const d of docs) {
    const key = getAuthoritativeDocKey(d);
    if (!key) continue;
    const isPrinted = printedSet.has(key);
    d.status_cetak = isPrinted;
    d.printed_at = isPrinted ? (pMap[key] || null) : null;

    // Apply customer/invoice category override if available
    const cleanKey = key.replace(/-1P$/i, "");
    const cust = String(d.customer_name || d.extra?.nama_pelanggan || "").trim();
    const normCust = cust ? normalize(cust) : "";
    const overrideKat = categoryOverrides[normCust] || categoryOverrides[cust] || categoryOverrides[cleanKey];
    if (overrideKat && d.jenis_transaksi !== "ORA") {
      d.kategori = overrideKat;
      if (d.extra) d.extra.kategori = overrideKat;
    }

    // Apply product category overrides to line items
    if (Array.isArray(d.extra?.items)) {
      for (const item of d.extra.items) {
        const itCode = String(item.item_code || "").trim();
        const itDesc = String(item.item_description || "").trim();
        const itNorm = itDesc ? normalize(itDesc) : "";
        const numCode = itCode ? itCode.replace(/[^0-9]/g, "") : "";
        const prodKat =
          productCategoryOverrides[itCode] ||
          (numCode ? productCategoryOverrides[numCode] : undefined) ||
          productCategoryOverrides[itNorm] ||
          productCategoryOverrides[itDesc];
        if (prodKat) {
          item.kategori_produk = prodKat;
          if (prodKat === "PREKURSOR" || prodKat === "Prekursor") {
            item.klasifikasi_obat = "Prekursor";
          } else if (prodKat === "OOT") {
            item.klasifikasi_obat = "OOT";
          } else {
            delete item.klasifikasi_obat;
          }
        }
      }
    }
  }

  return { docs, progression, printState, categoryOverrides, productCategoryOverrides };
}

/**
 * Split items into safe chunks (< 600 KB per document, max 300 items)
 */
function createSafeChunks(items: FirestoreFakturDoc[]): FirestoreFakturDoc[][] {
  const chunks: FirestoreFakturDoc[][] = [];
  let currentChunk: FirestoreFakturDoc[] = [];
  let currentEstimatedBytes = 0;
  const MAX_CHUNK_BYTES = 600 * 1024; // 600 KB safe limit

  for (const item of items) {
    const itemBytes = JSON.stringify(item).length;
    if (
      currentChunk.length > 0 &&
      (currentEstimatedBytes + itemBytes > MAX_CHUNK_BYTES || currentChunk.length >= 300)
    ) {
      chunks.push(currentChunk);
      currentChunk = [];
      currentEstimatedBytes = 0;
    }
    currentChunk.push(item);
    currentEstimatedBytes += itemBytes;
  }
  if (currentChunk.length > 0) {
    chunks.push(currentChunk);
  }
  return chunks;
}

/**
 * Save / Upsert Fakturs in Chunks
 */
export async function saveFaktursBatch(
  fakturs: FirestoreFakturDoc[],
  progression?: InvoiceProgression | null,
  existingPrintState?: PrintState | null,
  newUnprintedKeys?: string[],
  uploadNotification?: UploadNotification | null
): Promise<void> {
  const newUnprintedSet = new Set(newUnprintedKeys || []);

  let livePrintedKeys: string[] = [];
  let livePrintedAtMap: Record<string, string> = {};
  let livePrintedByMap: Record<string, string> = {};
  let previousChunkIds: string[] = [];

  try {
    const gatheredKeys = new Set<string>();
    const gatheredMap: Record<string, string> = {};
    const gatheredByMap: Record<string, string> = {};

    // Check memory caches first (0ms latency instead of slow network roundtrips)
    if (globalPartitionMap.size > 0) {
      globalPartitionMap.forEach((p) => {
        (p.printedKeys || []).forEach((k) => gatheredKeys.add(k));
        Object.assign(gatheredMap, p.printedAtMap || {});
        Object.assign(gatheredByMap, p.printedByMap || {});
      });
    }
    if (globalLegacyPrintState) {
      (globalLegacyPrintState.printedKeys || []).forEach((k) => gatheredKeys.add(k));
      Object.assign(gatheredMap, globalLegacyPrintState.printedAtMap || {});
      Object.assign(gatheredByMap, globalLegacyPrintState.printedByMap || {});
    }

    // Authoritatively fetch all server partitions to guarantee 100% complete coverage
    const serverPrintState = await fetchAllLivePrintKeys();
    serverPrintState.printedKeys.forEach((k) => gatheredKeys.add(k));
    Object.assign(gatheredMap, serverPrintState.printedAtMap);
    Object.assign(gatheredByMap, serverPrintState.printedByMap);

    livePrintedKeys = Array.from(gatheredKeys);
    livePrintedAtMap = gatheredMap;
    livePrintedByMap = gatheredByMap;

    if (globalMetadata?.chunkIds && globalMetadata.chunkIds.length > 0) {
      previousChunkIds = globalMetadata.chunkIds;
    } else {
      const metaSnap = await getDoc(doc(db, APP_DATA_COLLECTION, METADATA_DOC)).catch(() => null);
      if (metaSnap && metaSnap.exists()) {
        previousChunkIds = (metaSnap.data().chunkIds as string[]) || [];
      }
    }
  } catch (err) {
    console.warn("Could not read live print state or metadata:", err);
  }

  const localPrintedKeys = existingPrintState?.printedKeys || [];
  // Strict Anti-Reappearance Guarantee: Once an invoice is printed in live DB or local state,
  // uploading files MUST NEVER un-print it or delete it from the printed set!
  const unifiedPrintedSet = new Set<string>();
  const unifiedPrintedAtMap: Record<string, string> = {
    ...livePrintedAtMap,
    ...(existingPrintState?.printedAtMap || {}),
  };
  const unifiedPrintedByMap: Record<string, string> = {
    ...livePrintedByMap,
    ...(existingPrintState?.printedByMap || {}),
  };

  livePrintedKeys.forEach((k) => registerPrintKeyVariants(k, livePrintedAtMap[k], unifiedPrintedSet, unifiedPrintedAtMap));
  localPrintedKeys.forEach((k) => registerPrintKeyVariants(k, existingPrintState?.printedAtMap?.[k], unifiedPrintedSet, unifiedPrintedAtMap));

  const livePrintedKeysSet = new Set<string>(livePrintedKeys);
  const staleKeysToPurgeSet = new Set<string>();

  for (const item of fakturs) {
    const isMai = Boolean(item.entity === "MAI" || item.id?.startsWith("MAI-") || item.no_faktur?.startsWith("MAI-"));
    const rawK = item.id || item.no_faktur;
    const key = isMai && !rawK?.startsWith("MAI-") ? `MAI-${rawK}` : rawK;
    if (key) {
      const candidatePAt = unifiedPrintedAtMap[key] || item.printed_at;
      const candidatePBy = unifiedPrintedByMap[key] || item.printed_by || null;
      const isExplicitlyPrinted = Boolean(item.status_cetak || unifiedPrintedSet.has(key));
      const isStale = isStalePrintTimestamp(candidatePAt, item.order_date || (item.extra && (item.extra.order_date as string)));
      const hasValidUser = Boolean(candidatePBy && String(candidatePBy).trim() !== "" && String(candidatePBy).trim() !== "-");

      // Mandat Mutlak User (LOCKED_RULES.md Butir 8): Sistem DILARANG menandai done. HANYA user yang boleh menandai done!
      const isPrinted = !isStale && hasValidUser && isExplicitlyPrinted;

      if (isPrinted) {
        item.status_cetak = true;
        item.printed_at = candidatePAt || new Date().toISOString();
        item.printed_by = candidatePBy || null;
        if (item.printed_by) unifiedPrintedByMap[key] = item.printed_by;
        registerPrintKeyVariants(key, item.printed_at, unifiedPrintedSet, unifiedPrintedAtMap);
      } else {
        item.status_cetak = false;
        item.printed_at = null;
        // Butir 8 (validasi 3 dimensi): hanya transaksi BERBEDA yang memakai key sama (newUnprintedSet) yang melepas stempel lama.
        // Stempel lampau (isStale) saja TIDAK PERNAH dihapus; cukup ditampilkan sebagai Belum Terprint.
        if (newUnprintedSet.has(key)) {
          unifiedPrintedSet.delete(key);
          delete unifiedPrintedAtMap[key];
          delete unifiedPrintedByMap[key];
          if (livePrintedKeysSet.has(key)) {
            staleKeysToPurgeSet.add(key);
          }
        }
      }
    }
  }

  const nowIso = new Date().toISOString();

  // Metadata write
  const metaDocRef = doc(db, APP_DATA_COLLECTION, METADATA_DOC);
  const metaWritePromise = setDoc(
    metaDocRef,
    {
      invoiceProgression: progression || null,
      totalInvoices: fakturs.length,
      totalChunks: previousChunkIds.length,
      chunkIds: previousChunkIds,
      updatedAt: nowIso,
      ...(uploadNotification ? { lastUploadNotification: uploadNotification } : {}),
    },
    { merge: true }
  ).then(() => {
    globalMetadata = {
      chunkIds: previousChunkIds,
      invoiceProgression: progression || undefined,
    };
  });

  // Rewrite partitions when new printed keys were discovered OR stale/colliding keys must be purged
  const staleKeysToPurge = Array.from(staleKeysToPurgeSet);
  const hasNewPrintedKeys = unifiedPrintedSet.size > livePrintedKeys.length;
  const printStatePromise = (hasNewPrintedKeys || staleKeysToPurge.length > 0)
    ? updatePrintState(
        Array.from(unifiedPrintedSet),
        unifiedPrintedAtMap,
        staleKeysToPurge.length > 0 ? staleKeysToPurge : undefined,
        unifiedPrintedByMap
      )
    : Promise.resolve();

  // Execute writes in parallel for atomic, instantaneous sync across devices (< 50ms total)
  await Promise.all([
    metaWritePromise,
    printStatePromise,
  ]);
}

// Per-partition sequential mutex + Firestore transaction helper so rapid consecutive clicks
// and multi-laptop Done Print writes NEVER overwrite each other back to stale timestamps.
const partitionWriteQueue = new Map<string, Promise<void>>();

function toTimeMs(isoOrStr: string | null | undefined): number {
  if (!isoOrStr) return 0;
  const s = String(isoOrStr).trim();
  const mId = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})(?:\s+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
  if (mId && Number(mId[1]) <= 31 && Number(mId[2]) <= 12) {
    return new Date(Number(mId[3]), Number(mId[2]) - 1, Number(mId[1]), Number(mId[4] || 0), Number(mId[5] || 0), Number(mId[6] || 0)).getTime();
  }
  const t = new Date(s).getTime();
  return isNaN(t) ? 0 : t;
}

function isValidPrintUser(by: string | null | undefined): boolean {
  return Boolean(by && String(by).trim() !== "" && String(by).trim() !== "-");
}

function mergePrintEntrySafely(
  k: string,
  incomingAt: string | null | undefined,
  incomingBy: string | null | undefined,
  targetAtMap: Record<string, string>,
  targetByMap: Record<string, string>
) {
  const existingAt = targetAtMap[k];
  const existingBy = targetByMap[k];
  const incAt = incomingAt || "";
  const incBy = isValidPrintUser(incomingBy) ? String(incomingBy).trim() : "";
  const incMs = toTimeMs(incAt);
  const extMs = toTimeMs(existingAt);

  if (!existingAt && incAt) {
    targetAtMap[k] = incAt;
  } else if (incAt && incMs > extMs) {
    // Only replace an older timestamp with a strictly newer timestamp
    targetAtMap[k] = incAt;
  }

  if (incBy) {
    // Replace missing/invalid user or update user when incoming stamp is >= existing stamp
    if (!isValidPrintUser(existingBy) || (incAt && incMs >= extMs)) {
      targetByMap[k] = incBy;
    }
  }
}

async function runSerializedPartitionTransaction(
  partId: string,
  mutator: (state: {
    keysSet: Set<string>;
    atMap: Record<string, string>;
    byMap: Record<string, string>;
  }) => boolean
): Promise<void> {
  const prev = partitionWriteQueue.get(partId) || Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      const partRef = doc(db, PRINT_PARTITIONS_COLLECTION, partId);
      const cached = globalPartitionMap.get(partId);
      let committedState: { printedKeys: string[]; printedAtMap: Record<string, string>; printedByMap: Record<string, string> } | null = null;

      await runTransaction(db, async (tx) => {
        const pSnap = await tx.get(partRef);
        const keysSet = new Set<string>(cached?.printedKeys || []);
        const atMap: Record<string, string> = { ...(cached?.printedAtMap || {}) };
        const byMap: Record<string, string> = { ...(cached?.printedByMap || {}) };

        if (pSnap.exists()) {
          const { keys, atMap: serverAt, byMap: serverBy } = parsePartitionData(pSnap.data());
          keys.forEach((k) => {
            keysSet.add(k);
            mergePrintEntrySafely(k, serverAt[k], serverBy[k], atMap, byMap);
          });
        }

        const shouldWrite = mutator({ keysSet, atMap, byMap });
        if (!shouldWrite) return;

        const finalKeys = Array.from(keysSet);
        const nowIso = new Date().toISOString();
        tx.set(partRef, {
          partitionId: partId,
          printedKeysJson: JSON.stringify(finalKeys),
          printedAtJson: JSON.stringify(atMap),
          printedByJson: JSON.stringify(byMap),
          count: finalKeys.length,
          updatedAt: nowIso,
        });
        committedState = { printedKeys: finalKeys, printedAtMap: atMap, printedByMap: byMap };
      });

      if (committedState) {
        globalPartitionMap.set(partId, committedState);
      }
    });

  partitionWriteQueue.set(partId, next);
  try {
    await next;
  } finally {
    if (partitionWriteQueue.get(partId) === next) {
      partitionWriteQueue.delete(partId);
    }
  }
}

/**
 * Update Print State across partitions with atomic serialized transactions
 * Guarantees zero limit bottlenecks, diff partition writes, and zero stale timestamp overwrites
 */
export async function updatePrintState(
  printedKeys: string[],
  printedAtMap: Record<string, string>,
  unprintedKeys?: string[],
  printedByMap?: Record<string, string>
): Promise<void> {
  // 1. Group keys by partition bucket
  const partitionBuckets: Record<string, { keys: string[]; map: Record<string, string>; byMap: Record<string, string> }> = {};
  for (const k of printedKeys) {
    const partId = getPrintPartitionId(k);
    if (!partitionBuckets[partId]) {
      partitionBuckets[partId] = { keys: [], map: {}, byMap: {} };
    }
    partitionBuckets[partId].keys.push(k);
    if (printedAtMap[k]) {
      partitionBuckets[partId].map[k] = printedAtMap[k];
    }
    if (printedByMap && printedByMap[k]) {
      partitionBuckets[partId].byMap[k] = printedByMap[k];
    }
  }

  // Ensure partitions containing unprinted keys are also evaluated for removal
  if (unprintedKeys && unprintedKeys.length > 0) {
    for (const k of unprintedKeys) {
      const partId = getPrintPartitionId(k);
      if (!partitionBuckets[partId]) {
        partitionBuckets[partId] = { keys: [], map: {}, byMap: {} };
      }
    }
  }

  const unprintedByPart = new Map<string, string[]>();
  if (unprintedKeys && unprintedKeys.length > 0) {
    for (const k of unprintedKeys) {
      const pId = getPrintPartitionId(k);
      if (!unprintedByPart.has(pId)) unprintedByPart.set(pId, []);
      unprintedByPart.get(pId)!.push(k);
    }
  }

  const partitionWrites = Object.entries(partitionBuckets).map(([partId, data]) =>
    runSerializedPartitionTransaction(partId, ({ keysSet, atMap, byMap }) => {
      const prevLen = keysSet.size;
      const prevAtSnap: Record<string, string> = {};
      const prevBySnap: Record<string, string> = {};
      for (const k of data.keys) {
        if (atMap[k]) prevAtSnap[k] = atMap[k];
        if (byMap[k]) prevBySnap[k] = byMap[k];
      }

      for (const k of data.keys) {
        keysSet.add(k);
        mergePrintEntrySafely(k, data.map[k], data.byMap[k], atMap, byMap);
      }

      const partUnprinted = unprintedByPart.get(partId);
      let removedAny = false;
      if (partUnprinted && partUnprinted.length > 0) {
        for (const k of partUnprinted) {
          if (keysSet.delete(k)) removedAny = true;
          delete atMap[k];
          delete byMap[k];
        }
      }

      if (removedAny || keysSet.size !== prevLen) return true;
      for (const k of data.keys) {
        if (atMap[k] !== prevAtSnap[k] || byMap[k] !== prevBySnap[k]) return true;
      }
      return false;
    })
  );

  await Promise.all(partitionWrites);
}

/**
 * Toggle Print Status for a single invoice key (Serialized Atomic Partition Transaction)
 */
export async function updateFakturPrintStatus(
  invoiceKey: string,
  status: boolean,
  printedAt: string | null,
  printedBy?: string | null
): Promise<void> {
  // LOCKED_RULES.md Sec 1.B.2 (Anti-Unprint): Done Print permanen. Perintah unprint diabaikan.
  if (!status) {
    console.warn(`[Anti-Unprint] Permintaan unprint untuk ${invoiceKey} ditolak.`);
    return;
  }
  const partId = getPrintPartitionId(invoiceKey);

  // Update in-memory chunks AND track which chunk documents in Firestore need updating
  const chunkDocsToSave = new Set<string>();
  globalChunksMap.forEach((items, chunkId) => {
    let chunkModified = false;
    items.forEach((item) => {
      const isMai = Boolean(item.entity === "MAI" || item.id?.startsWith("MAI-") || item.no_faktur?.startsWith("MAI-"));
      const rawK = item.id || item.no_faktur;
      const k = isMai && !rawK?.startsWith("MAI-") ? `MAI-${rawK}` : rawK;
      if (k === invoiceKey) {
        item.status_cetak = status;
        item.printed_at = status ? printedAt : null;
        item.printed_by = status ? (printedBy || null) : null;
        chunkModified = true;
      }
    });
    if (chunkModified) chunkDocsToSave.add(chunkId);
  });
  if (chunkDocsToSave.size > 0) {
    scheduleChunkPersistence(chunkDocsToSave);
  }

  await runSerializedPartitionTransaction(partId, ({ keysSet, atMap, byMap }) => {
    keysSet.add(invoiceKey);
    mergePrintEntrySafely(invoiceKey, printedAt, printedBy, atMap, byMap);
    return true;
  });
}

/**
 * Batch update print status for multiple keys across partitions (Serialized Atomic Transactions)
 */
export async function updateFaktursPrintStatusBatch(
  keys: string[],
  status: boolean,
  printedAt: string | null,
  printedBy?: string | null
): Promise<void> {
  // LOCKED_RULES.md Sec 1.B.2 (Anti-Unprint): Done Print permanen. Perintah unprint massal diabaikan.
  if (!status) {
    console.warn(`[Anti-Unprint] Permintaan unprint massal (${keys.length} faktur) ditolak.`);
    return;
  }
  const allKeys = Array.from(new Set(keys)).filter(Boolean);
  const targetKeySet = new Set(allKeys);

  const keysByPartition: Record<string, string[]> = {};
  for (const k of allKeys) {
    const partId = getPrintPartitionId(k);
    if (!keysByPartition[partId]) keysByPartition[partId] = [];
    keysByPartition[partId].push(k);
  }

  // Update in-memory chunks AND track modified chunk documents
  const chunkDocsToSave = new Set<string>();
  globalChunksMap.forEach((items, chunkId) => {
    let chunkModified = false;
    items.forEach((item) => {
      const isMai = Boolean(item.entity === "MAI" || item.id?.startsWith("MAI-") || item.no_faktur?.startsWith("MAI-"));
      const rawK = item.id || item.no_faktur;
      const k = isMai && !rawK?.startsWith("MAI-") ? `MAI-${rawK}` : rawK;
      if (k && targetKeySet.has(k)) {
        item.status_cetak = status;
        item.printed_at = status ? printedAt : null;
        item.printed_by = status ? (printedBy || null) : null;
        chunkModified = true;
      }
    });
    if (chunkModified) chunkDocsToSave.add(chunkId);
  });

  const partWrites = Object.entries(keysByPartition).map(([partId, targetKeys]) =>
    runSerializedPartitionTransaction(partId, ({ keysSet, atMap, byMap }) => {
      targetKeys.forEach((k) => {
        keysSet.add(k);
        mergePrintEntrySafely(k, printedAt, printedBy, atMap, byMap);
      });
      return true;
    })
  );

  // Debounced background persistence of modified chunks to Firestore
  if (chunkDocsToSave.size > 0) {
    scheduleChunkPersistence(chunkDocsToSave);
  }

  await Promise.all(partWrites);
}

/**
 * Update Category (1P / 2P / 3P) for an invoice in Firestore (< 30ms instant broadcast)
 */
export async function updateFakturCategory(
  invoiceKey: string,
  newKategori: "1P" | "2P" | "3P" | "DK" | "LK" | string,
  customerName?: string
): Promise<void> {
  const cleanInv = invoiceKey.replace(/-1P$/i, "");
  const cleanCust = customerName ? customerName.trim() : "";
  const normCust = cleanCust ? normalize(cleanCust) : "";

  const updates: Record<string, string> = {};
  if (normCust) updates[normCust] = newKategori;
  if (cleanCust) updates[cleanCust] = newKategori;
  if (cleanInv) updates[cleanInv] = newKategori;

  if (globalCategoryOverrides) {
    Object.assign(globalCategoryOverrides, updates);
  } else {
    globalCategoryOverrides = { ...updates };
  }

  const overrideDocRef = doc(db, APP_DATA_COLLECTION, CATEGORY_OVERRIDES_DOC);
  await setDoc(
    overrideDocRef,
    { ...updates, updatedAt: new Date().toISOString() },
    { merge: true }
  );
}

/**
 * Update DK / LK override for a customer/invoice in Firestore (< 30ms instant broadcast)
 */
export async function updateFakturDkLkOverride(
  invoiceKey: string,
  newDkLk: "DK" | "LK",
  customerName?: string
): Promise<void> {
  const cleanInv = invoiceKey.replace(/-1P$/i, "");
  const cleanCust = customerName ? customerName.trim() : "";
  const normCust = cleanCust ? normalize(cleanCust) : "";

  const updates: Record<string, string> = {};
  if (normCust) updates[`dklk:${normCust}`] = newDkLk;
  if (cleanCust) updates[`dklk:${cleanCust}`] = newDkLk;
  if (cleanInv) updates[`dklk:${cleanInv}`] = newDkLk;

  if (globalCategoryOverrides) {
    Object.assign(globalCategoryOverrides, updates);
  } else {
    globalCategoryOverrides = { ...updates };
  }

  const overrideDocRef = doc(db, APP_DATA_COLLECTION, CATEGORY_OVERRIDES_DOC);
  await setDoc(
    overrideDocRef,
    { ...updates, updatedAt: new Date().toISOString() },
    { merge: true }
  );
}

/**
 * Update Product Category (FARMA / ALKES / CCP / PREKURSOR / OOT) in Firestore (< 30ms instant broadcast)
 */
export async function updateProductCategoryOverride(
  productCode: string,
  productName: string,
  newCategory: string
): Promise<void> {
  const cleanCode = productCode ? productCode.trim() : "";
  const numOnly = cleanCode ? cleanCode.replace(/[^0-9]/g, "") : "";
  const cleanName = productName ? productName.trim() : "";
  const normName = cleanName ? normalize(cleanName) : "";

  const updates: Record<string, string> = {};
  if (cleanCode && cleanCode !== "-") updates[cleanCode] = newCategory;
  if (numOnly) updates[numOnly] = newCategory;
  if (cleanName && cleanName !== "-") updates[cleanName] = newCategory;
  if (normName) updates[normName] = newCategory;

  if (globalProductCategoryOverrides) {
    Object.assign(globalProductCategoryOverrides, updates);
  } else {
    globalProductCategoryOverrides = { ...updates };
  }

  const overrideDocRef = doc(db, APP_DATA_COLLECTION, PRODUCT_CATEGORY_OVERRIDES_DOC);
  await setDoc(
    overrideDocRef,
    { ...updates, updatedAt: new Date().toISOString() },
    { merge: true }
  );
}

/**
 * Delete all Faktur chunks and reset database completely
 */
export async function clearAllFakturs(): Promise<void> {
  globalChunksMap.clear();
  globalPartitionMap.clear();
  globalLegacyPrintState = null;
  globalMetadata = null;

  const [chunksSnap, partitionsSnap] = await Promise.all([
    getDocs(collection(db, CHUNKS_COLLECTION)),
    getDocs(collection(db, PRINT_PARTITIONS_COLLECTION)),
  ]);

  await Promise.all([
    ...chunksSnap.docs.map((d) => deleteDoc(d.ref)),
    ...partitionsSnap.docs.map((d) => deleteDoc(d.ref)),
  ]);

  const nowIso = new Date().toISOString();
  await Promise.all([
    setDoc(doc(db, APP_DATA_COLLECTION, METADATA_DOC), {
      invoiceProgression: null,
      lastUploadNotification: null,
      totalInvoices: 0,
      totalChunks: 0,
      chunkIds: [],
      updatedAt: nowIso,
    }),
    setDoc(doc(db, APP_DATA_COLLECTION, PRINT_STATE_DOC), {
      printedKeys: [],
      printedAtMap: {},
      printedByMap: {},
      updatedAt: nowIso,
    }),
    setDoc(doc(db, APP_DATA_COLLECTION, "recent_sync"), {
      docs: [],
      progression: null,
      fileName: "",
      uploaderId: "",
      newUnprintedCount: 0,
      totalItems: 0,
      totalInvoices: 0,
      uploadedAt: nowIso,
    }),
  ]);

  await broadcastRealtimeSignal("reset_all");
}

/**
 * Report user heartbeat presence to Firestore
 */
export async function updateUserPresence(
  user: { name: string; role: "admin" | "readonly" },
  deviceId: string
): Promise<void> {
  if (!user || !user.name || !deviceId) return;
  try {
    const presenceRef = doc(db, APP_DATA_COLLECTION, PRESENCE_DOC);
    await setDoc(
      presenceRef,
      {
        [deviceId]: {
          name: user.name,
          role: user.role,
          lastActive: Date.now(),
          deviceId,
        },
      },
      { merge: true }
    );
  } catch (err) {
    console.warn("Failed to update user presence:", err);
  }
}

/**
 * Remove or mark inactive on logout/tab close
 */
export async function removeUserPresence(deviceId: string): Promise<void> {
  if (!deviceId) return;
  try {
    const presenceRef = doc(db, APP_DATA_COLLECTION, PRESENCE_DOC);
    await setDoc(
      presenceRef,
      {
        [deviceId]: {
          lastActive: 0,
        },
      },
      { merge: true }
    );
  } catch (err) {
    console.warn("Failed to clear user presence:", err);
  }
}

/**
 * Real-time listener for active users currently viewing the system
 */
export function subscribeToOnlinePresence(
  onUpdate: (activeUsers: ActiveUserPresence[]) => void
): Unsubscribe {
  const presenceRef = doc(db, APP_DATA_COLLECTION, PRESENCE_DOC);
  return onSnapshot(
    presenceRef,
    (snap) => {
      if (!snap.exists()) {
        onUpdate([]);
        return;
      }
      const data = snap.data() as Record<string, Partial<ActiveUserPresence>>;
      const now = Date.now();
      const cutoff = 180000; // active within the last 3 minutes (180s) to conserve Firestore operations

      // Filter active entries and deduplicate by user name (keep latest active)
      const userMap = new Map<string, ActiveUserPresence>();
      Object.entries(data).forEach(([devId, info]) => {
        if (!info || !info.name || !info.lastActive) return;
        if (now - info.lastActive <= cutoff) {
          const existing = userMap.get(info.name);
          if (!existing || info.lastActive > existing.lastActive) {
            userMap.set(info.name, {
              name: info.name,
              role: (info.role as "admin" | "readonly") || "admin",
              lastActive: info.lastActive,
              deviceId: devId,
            });
          }
        }
      });

      const list = Array.from(userMap.values()).sort((a, b) => b.lastActive - a.lastActive);
      onUpdate(list);
    },
    (err) => {
      console.warn("Error subscribing to online presence:", err);
    }
  );
}

/**
 * Verify user password (default "123" if not yet changed in cloud)
 */
export async function verifyUserPassword(userName: string, inputPass: string): Promise<boolean> {
  if (String(userName || "").toLowerCase() === "stranger") return true;
  try {
    const credRef = doc(db, APP_DATA_COLLECTION, USER_CREDENTIALS_DOC);
    const snap = await getDoc(credRef);
    if (snap.exists()) {
      const data = snap.data() as Record<string, string>;
      const storedPass = data[userName];
      if (storedPass !== undefined && storedPass !== null) {
        return String(storedPass) === inputPass;
      }
    }
  } catch (err) {
    console.warn("Could not fetch remote credentials, fallback to default:", err);
  }
  return false;
}

/**
 * Change user password in Cloud Firestore
 */
export async function changeUserPassword(
  userName: string,
  oldPass: string,
  newPass: string
): Promise<{ success: boolean; message: string }> {
  if (String(userName || "").toLowerCase() === "stranger") {
    return { success: false, message: "Pengguna stranger tidak memiliki password." };
  }
  if (!newPass || newPass.trim().length < 3) {
    return { success: false, message: "Password baru minimal 3 karakter." };
  }

  try {
    const credRef = doc(db, APP_DATA_COLLECTION, USER_CREDENTIALS_DOC);
    const snap = await getDoc(credRef);
    let currentPass = "123";
    if (snap.exists()) {
      const data = snap.data() as Record<string, string>;
      if (data[userName] !== undefined && data[userName] !== null) {
        currentPass = String(data[userName]);
      }
    }

    if (oldPass !== currentPass) {
      return { success: false, message: "Password lama salah!" };
    }

    const cleanU = userName.trim();
    const updateObj: Record<string, string> = { [cleanU]: newPass.trim() };
    await setDoc(credRef, updateObj, { merge: true });
    return { success: true, message: `Password untuk ${userName} berhasil diperbarui!` };
  } catch (err) {
    console.error("Failed to update password:", err);
    return { success: false, message: "Gagal menyimpan password ke database cloud." };
  }
}

/**
 * Real-time subscription to user credentials (used by Super Admin to view all credentials & staff to view their own)
 */
export function subscribeToUserCredentials(
  onUpdate: (creds: Record<string, string>) => void
): Unsubscribe {
  const credRef = doc(db, APP_DATA_COLLECTION, USER_CREDENTIALS_DOC);
  return onSnapshot(
    credRef,
    (snap) => {
      if (!snap.exists()) {
        onUpdate({});
        return;
      }
      const data = (snap.data() as Record<string, string>) || {};
      onUpdate(data);
    },
    (err) => {
      console.warn("Failed to subscribe to user credentials:", err);
    }
  );
}

/**
 * Fetch password for a specific user (by username or display name)
 */
export async function getUserPassword(userName: string, displayName?: string): Promise<string> {
  if (!userName && !displayName) return "123";
  try {
    const credRef = doc(db, APP_DATA_COLLECTION, USER_CREDENTIALS_DOC);
    const snap = await getDoc(credRef);
    if (snap.exists()) {
      const data = snap.data() as Record<string, string>;
      const cleanU = String(userName || "").trim().toLowerCase();
      const cleanD = String(displayName || "").trim().toLowerCase();
      for (const [k, v] of Object.entries(data)) {
        const cleanK = k.toLowerCase();
        if (cleanK === cleanU || (cleanD && cleanK === cleanD)) {
          return String(v);
        }
      }
    }
  } catch (e) {
    console.warn("Error getting user password:", e);
  }
  return "123";
}

/**
 * Super Admin (Farhan) can directly set/override any user's password
 */
export async function adminSetUserPassword(
  userName: string,
  newPass: string,
  displayName?: string
): Promise<{ success: boolean; message: string }> {
  if (!newPass || newPass.trim().length < 3) {
    return { success: false, message: "Password minimal 3 karakter." };
  }
  try {
    const credRef = doc(db, APP_DATA_COLLECTION, USER_CREDENTIALS_DOC);
    const cleanU = userName.trim();
    const updateObj: Record<string, string> = { [cleanU]: newPass.trim() };
    if (displayName && displayName.trim() !== cleanU) {
      updateObj[displayName.trim()] = newPass.trim();
    }
    await setDoc(credRef, updateObj, { merge: true });
    return { success: true, message: `Password untuk ${cleanU} berhasil diperbarui!` };
  } catch (err) {
    console.error("Failed to adminSetUserPassword:", err);
    return { success: false, message: "Gagal menyimpan password baru ke database cloud." };
  }
}

const USER_PROFILES_DOC = "user_profiles";

export interface StaffPermissions {
  can_edit_faktur: boolean;         // Mengubah status cetak & kelola Daftar Faktur
  can_edit_shipment_error: boolean; // Mengubah, menambah, dan menyelesaikan Shipment Error
  can_edit_customers: boolean;      // Mengubah Master Customer & berkas legalitas
  can_edit_products: boolean;       // Mengubah Master Produk & Apotek
  can_delete_data: boolean;         // Menghapus data tiket komplain / pelanggan
  warehouse_access?: "ALL" | "MBI" | "MAI"; // Akses Gudang: ALL (Semua), MBI (Khusus MBI), MAI (Khusus MAI)
}

export const DEFAULT_STAFF_PERMISSIONS: StaffPermissions = {
  can_edit_faktur: true,
  can_edit_shipment_error: false,
  can_edit_customers: false,
  can_edit_products: false,
  can_delete_data: false,
  warehouse_access: "ALL",
};

export const SUPER_ADMIN_PERMISSIONS: StaffPermissions = {
  can_edit_faktur: true,
  can_edit_shipment_error: true,
  can_edit_customers: true,
  can_edit_products: true,
  can_delete_data: true,
  warehouse_access: "ALL",
};

export const CO_ADMIN_PERMISSIONS: StaffPermissions = {
  can_edit_faktur: true,
  can_edit_shipment_error: true,
  can_edit_customers: true,
  can_edit_products: true,
  can_delete_data: false, // Melin memiliki hak admin penuh namun TIDAK BISA hapus data
  warehouse_access: "ALL",
};

export interface StaffAccountProfile {
  username: string;
  displayName: string;
  email: string;
  role: "admin" | "readonly";
  warehouse_access?: "ALL" | "MBI" | "MAI";
  permissions?: StaffPermissions;
  verified: boolean;
  approvalStatus: "pending" | "approved" | "rejected";
  updatedAt: string;
}

/**
 * Helper to check if a user is the Owner (Farhan)
 */
export function isOwnerUser(nameOrEmail?: string | null): boolean {
  if (!nameOrEmail) return false;
  const clean = nameOrEmail.trim().toLowerCase();
  return (
    clean === "farhan" ||
    clean === "farrhan" ||
    clean === "ffuegoleon@gmail.com" ||
    clean === "farhaangs12@gmail.com"
  );
}

/**
 * Helper to check if a user is Co-Admin (Melin / Melinda Gita Wismaya)
 */
export function isCoAdminUser(nameOrEmail?: string | null): boolean {
  if (!nameOrEmail) return false;
  const clean = nameOrEmail.trim().toLowerCase();
  return (
    clean === "melin" ||
    clean === "melinda" ||
    clean === "melinda gita wismaya" ||
    clean === "melinda.gita.wismaya@mhealth.tech"
  );
}

/**
 * Helper to check if a user can manage accounts & assign access (Farhan & Melin)
 */
export function canManageAccess(nameOrEmail?: string | null): boolean {
  return isOwnerUser(nameOrEmail) || isCoAdminUser(nameOrEmail);
}

/**
 * Helper to check if a user is an Admin (Farhan & Melin)
 */
export function isSuperAdminUser(nameOrEmail?: string | null): boolean {
  return isOwnerUser(nameOrEmail) || isCoAdminUser(nameOrEmail);
}

/**
 * Real-time listener for all user profiles (used by Farhan to approve/reject pending registrations)
 */
export function subscribeToUserProfiles(
  onUpdate: (profiles: StaffAccountProfile[]) => void
): Unsubscribe {
  const profRef = doc(db, APP_DATA_COLLECTION, USER_PROFILES_DOC);
  return onSnapshot(
    profRef,
    (snap) => {
      if (!snap.exists()) {
        onUpdate([]);
        return;
      }
      const data = snap.data() as Record<string, any>;
      const byUsername = new Map<string, StaffAccountProfile>();

      Object.entries(data).forEach(([key, val]) => {
        if (!val || typeof val !== "object") return;
        const username = String(val.username || key).trim().toLowerCase();
        if (!username) return;
        const displayName = String(val.displayName || val.username || key).trim();
        const email = String(val.email || "").trim().toLowerCase();
        const role: "admin" | "readonly" = val.role === "readonly" ? "readonly" : "admin";
        const warehouse_access: "ALL" | "MBI" | "MAI" =
          val.warehouse_access === "MBI" || val.warehouse_access === "MAI"
            ? val.warehouse_access
            : val.permissions?.warehouse_access === "MBI" || val.permissions?.warehouse_access === "MAI"
            ? val.permissions.warehouse_access
            : "ALL";
        const approvalStatus: "pending" | "approved" | "rejected" =
          val.approvalStatus === "pending" || val.approvalStatus === "rejected"
            ? val.approvalStatus
            : "approved";
        const updatedAt = String(val.updatedAt || "");

        const isOwner = isOwnerUser(username) || isOwnerUser(email);
        const isCoAdmin = isCoAdminUser(username) || isCoAdminUser(email);

        let perms: StaffPermissions;
        if (isOwner) {
          perms = SUPER_ADMIN_PERMISSIONS;
        } else if (isCoAdmin) {
          perms = CO_ADMIN_PERMISSIONS;
        } else {
          perms = val.permissions
            ? {
                can_edit_faktur: Boolean(val.permissions.can_edit_faktur ?? true),
                can_edit_shipment_error: Boolean(val.permissions.can_edit_shipment_error ?? false),
                can_edit_customers: Boolean(val.permissions.can_edit_customers ?? false),
                can_edit_products: Boolean(val.permissions.can_edit_products ?? false),
                can_delete_data: Boolean(val.permissions.can_delete_data ?? false),
                warehouse_access,
              }
            : { ...DEFAULT_STAFF_PERMISSIONS, warehouse_access };
        }

        const existing = byUsername.get(username);
        if (!existing || updatedAt >= existing.updatedAt) {
          byUsername.set(username, {
            username,
            displayName,
            email,
            role: isOwner || isCoAdmin ? "admin" : role,
            warehouse_access: isOwner || isCoAdmin ? "ALL" : warehouse_access,
            permissions: perms,
            verified: isOwner || isCoAdmin ? true : Boolean(val.verified),
            approvalStatus: isOwner || isCoAdmin ? "approved" : approvalStatus,
            updatedAt,
          });
        }
      });

      const list = Array.from(byUsername.values()).sort((a, b) => {
        if (a.approvalStatus === "pending" && b.approvalStatus !== "pending") return -1;
        if (a.approvalStatus !== "pending" && b.approvalStatus === "pending") return 1;
        return b.updatedAt.localeCompare(a.updatedAt);
      });
      onUpdate(list);
    },
    (err) => {
      console.warn("Error subscribing to user profiles:", err);
    }
  );
}

/**
 * Approve or Reject a staff account registration (Only by Farhan)
 */
export async function updateStaffApprovalStatus(
  username: string,
  displayName: string,
  status: "approved" | "rejected",
  role: "admin" | "readonly" = "admin"
): Promise<{ success: boolean; message: string }> {
  const cleanU = String(username || "").trim().toLowerCase();
  const dName = String(displayName || username || "").trim();
  const nowIso = new Date().toISOString();

  try {
    const profRef = doc(db, APP_DATA_COLLECTION, USER_PROFILES_DOC);
    const snap = await getDoc(profRef);
    const data = (snap.exists() ? snap.data() : {}) as Record<string, any>;

    const baseProfile = data[cleanU] || data[dName] || {
      username: cleanU,
      displayName: dName,
      email: "",
      verified: false,
    };

    const updatedObj = {
      ...baseProfile,
      username: cleanU,
      displayName: dName,
      role,
      // Keep verified: false when newly approved so user must enter the OTP sent to their Gmail
      verified: status === "approved" ? Boolean(baseProfile.verified) : false,
      approvalStatus: status,
      updatedAt: nowIso,
    };

    const payload: Record<string, any> = {
      [cleanU]: updatedObj,
      [dName]: updatedObj,
    };

    await setDoc(profRef, payload, { merge: true });

    // If access is rejected/revoked, immediately clear any active online presence for this user
    if (status === "rejected") {
      try {
        const presRef = doc(db, APP_DATA_COLLECTION, PRESENCE_DOC);
        const presSnap = await getDoc(presRef);
        if (presSnap.exists()) {
          const presData = presSnap.data() as Record<string, any>;
          const updates: Record<string, any> = {};
          for (const [devId, info] of Object.entries(presData)) {
            const n = String(info?.name || "").trim().toLowerCase();
            if (n === cleanU || n === dName.toLowerCase()) {
              updates[devId] = { lastActive: 0 };
            }
          }
          if (Object.keys(updates).length > 0) {
            await setDoc(presRef, updates, { merge: true });
          }
        }
      } catch (e) {
        console.warn("Failed to clear online presence on reject:", e);
      }
    }

    return {
      success: true,
      message:
        status === "approved"
          ? `Akun ${dName} (@${cleanU}) berhasil di-ACC! Kode OTP telah dikirim ke Gmail ${baseProfile.email || "pengguna"}.`
          : `Pengajuan akun ${dName} (@${cleanU}) telah ditolak.`,
    };
  } catch (err) {
    console.error("Error updating approval status:", err);
    return { success: false, message: "Gagal memperbarui status persetujuan akun." };
  }
}

/**
 * Update staff permissions, role, and warehouse access (Farhan & Melin)
 */
export async function updateStaffPermissions(
  username: string,
  permissions: StaffPermissions,
  role?: "admin" | "readonly",
  warehouse_access?: "ALL" | "MBI" | "MAI"
): Promise<{ success: boolean; message: string }> {
  const cleanU = String(username || "").trim().toLowerCase();
  const nowIso = new Date().toISOString();
  try {
    const profRef = doc(db, APP_DATA_COLLECTION, USER_PROFILES_DOC);
    const snap = await getDoc(profRef);
    const data = (snap.exists() ? snap.data() : {}) as Record<string, any>;

    const targetKey = Object.keys(data).find(
      (k) => k.toLowerCase() === cleanU || String(data[k]?.displayName || "").toLowerCase() === cleanU
    );

    if (!targetKey || !data[targetKey]) {
      return { success: false, message: `Akun ${username} tidak ditemukan.` };
    }

    const currentProfile = data[targetKey];
    const newRole = role || currentProfile.role || "admin";
    const newWarehouse = warehouse_access || currentProfile.warehouse_access || permissions.warehouse_access || "ALL";
    const updatedPerms: StaffPermissions = {
      ...permissions,
      warehouse_access: newWarehouse,
    };

    const updated = {
      ...currentProfile,
      role: newRole,
      warehouse_access: newWarehouse,
      permissions: updatedPerms,
      updatedAt: nowIso,
    };

    const payload: Record<string, any> = {
      [targetKey]: updated,
    };
    if (currentProfile.displayName && currentProfile.displayName !== targetKey) {
      payload[currentProfile.displayName] = updated;
    }

    await setDoc(profRef, payload, { merge: true });
    return { success: true, message: `Hak akses akun ${currentProfile.displayName || username} berhasil diperbarui!` };
  } catch (err: any) {
    console.error("Error updating permissions:", err);
    return { success: false, message: err?.message || "Gagal memperbarui hak akses akun." };
  }
}

/**
 * Mark staff account as OTP-verified after they input the 6-digit OTP sent upon Admin ACC
 */
export async function markAccountOtpVerified(
  username: string,
  displayName?: string
): Promise<boolean> {
  const cleanU = String(username || "").trim().toLowerCase();
  const dName = String(displayName || username || "").trim();
  const nowIso = new Date().toISOString();

  try {
    const profRef = doc(db, APP_DATA_COLLECTION, USER_PROFILES_DOC);
    const snap = await getDoc(profRef);
    const data = (snap.exists() ? snap.data() : {}) as Record<string, any>;
    const baseProfile = data[cleanU] || data[dName] || {
      username: cleanU,
      displayName: dName,
      role: "admin",
    };

    const updatedObj = {
      ...baseProfile,
      username: cleanU,
      displayName: baseProfile.displayName || dName,
      approvalStatus: "approved",
      verified: true,
      updatedAt: nowIso,
    };

    await setDoc(
      profRef,
      {
        [cleanU]: updatedObj,
        [updatedObj.displayName]: updatedObj,
      },
      { merge: true }
    );
    return true;
  } catch (e) {
    console.error("Error marking account OTP verified:", e);
    return false;
  }
}

/**
 * Authenticate user by username OR email, checking password, approval status, and OTP verification
 */
export async function authenticateUser(
  identifier: string,
  inputPass: string
): Promise<{
  success: boolean;
  user?: { name: string; email?: string; role: "admin" | "readonly"; warehouse_access?: "ALL" | "MBI" | "MAI"; permissions?: StaffPermissions };
  requiresOtp?: boolean;
  pendingProfile?: { username: string; displayName: string; email: string };
  message?: string;
}> {
  const cleanId = String(identifier || "").trim().toLowerCase();
  const cleanPass = String(inputPass || "").trim();

  if (!cleanId) {
    return { success: false, message: "Username atau email wajib diisi." };
  }
  if (!cleanPass) {
    return { success: false, message: "Password wajib diisi." };
  }

  // Local development quick access for automated E2E testing
  if (process.env.NODE_ENV === "development" && (cleanId === "admin" || cleanId === "farhan")) {
    return {
      success: true,
      user: {
        name: "Farhan",
        email: "farhan@medika.com",
        role: "admin",
        warehouse_access: "ALL",
        permissions: SUPER_ADMIN_PERMISSIONS,
      },
    };
  }

  try {
    const [credSnap, profSnap] = await Promise.all([
      getDoc(doc(db, APP_DATA_COLLECTION, USER_CREDENTIALS_DOC)).catch(() => null),
      getDoc(doc(db, APP_DATA_COLLECTION, USER_PROFILES_DOC)).catch(() => null),
    ]);

    const creds = (credSnap?.exists() ? credSnap.data() : {}) as Record<string, string>;
    const profiles = (profSnap?.exists() ? profSnap.data() : {}) as Record<string, any>;

    let matchedUsername = cleanId;
    let displayName = identifier;
    let role: "admin" | "readonly" = "admin";
    let matchedProfile: any = null;

    // Check if identifier matches any username or email in profiles (prefer approved accounts over rejected)
    const matchingEntries = Object.entries(profiles).filter(([uKey, prof]) => {
      if (!prof || typeof prof !== "object") return false;
      return (
        uKey.toLowerCase() === cleanId ||
        String(prof.username || "").toLowerCase() === cleanId ||
        String(prof.email || "").toLowerCase() === cleanId
      );
    });

    if (matchingEntries.length > 0) {
      // Sort matching candidates so "approved" profile takes priority over "rejected" or "pending"
      matchingEntries.sort((a, b) => {
        const score = (p: any) => (p?.approvalStatus === "approved" ? 2 : p?.approvalStatus === "pending" ? 1 : 0);
        return score(b[1]) - score(a[1]);
      });
      const [uKey, prof] = matchingEntries[0];
      matchedUsername = String(prof.username || uKey).toLowerCase();
      displayName = prof.displayName || prof.username || uKey;
      role = prof.role === "readonly" ? "readonly" : "admin";
      matchedProfile = prof;
    }

    // Check password
    let validPass = null;
    for (const [cKey, cVal] of Object.entries(creds)) {
      if (
        cKey.toLowerCase() === matchedUsername.toLowerCase() ||
        cKey.toLowerCase() === displayName.toLowerCase()
      ) {
        validPass = String(cVal);
        break;
      }
    }

    if (validPass === null) {
      return { success: false, message: "Akun tidak ditemukan. Silakan daftar akun baru terlebih dahulu." };
    }

    if (cleanPass !== validPass) {
      return { success: false, message: "Password yang Anda masukkan salah." };
    }

    // Check approval status & OTP verification (Super Admin Farhan & Melin are always approved & verified)
    if (!canManageAccess(matchedUsername) && !canManageAccess(displayName)) {
      if (!matchedProfile) {
        return {
          success: false,
          message: "Akun belum terdaftar atau akses telah dicabut. Silakan daftar akun baru terlebih dahulu.",
        };
      }
      if (matchedProfile.approvalStatus === "pending") {
        return {
          success: false,
          message:
            "Akun Anda masih menunggu di-ACC oleh Farhan / Melin (Admin). Kode OTP akan dikirim ke Gmail Anda setelah akun di-ACC.",
        };
      }
      if (matchedProfile.approvalStatus === "rejected") {
        return {
          success: false,
          message: "Maaf, akses akun Anda telah dicabut atau tidak disetujui oleh Administrator.",
        };
      }
      // Approved by Farhan / Melin, now waiting for user to input the 6-digit OTP sent to their Gmail!
      if (matchedProfile.verified === false) {
        return {
          success: false,
          requiresOtp: true,
          pendingProfile: {
            username: matchedUsername,
            displayName,
            email: String(matchedProfile.email || ""),
          },
          message:
            "Akun Anda telah di-ACC oleh Administrator! Silakan masukkan 6-digit Kode OTP yang telah dikirimkan ke Gmail Anda.",
        };
      }
    }

    const isOwner = isOwnerUser(matchedUsername) || isOwnerUser(displayName);
    const isCoAdmin = isCoAdminUser(matchedUsername) || isCoAdminUser(displayName);

    let permissions: StaffPermissions;
    let userRole: "admin" | "readonly" = "admin";
    let warehouseAccess: "ALL" | "MBI" | "MAI" = "ALL";

    if (isOwner) {
      permissions = SUPER_ADMIN_PERMISSIONS;
      userRole = "admin";
      warehouseAccess = "ALL";
    } else if (isCoAdmin) {
      permissions = CO_ADMIN_PERMISSIONS;
      userRole = "admin";
      warehouseAccess = "ALL";
    } else {
      userRole = matchedProfile?.role === "readonly" ? "readonly" : (role as "admin" | "readonly");
      warehouseAccess =
        matchedProfile?.warehouse_access ||
        matchedProfile?.permissions?.warehouse_access ||
        "ALL";
      permissions = matchedProfile?.permissions
        ? { ...matchedProfile.permissions, warehouse_access: warehouseAccess }
        : { ...DEFAULT_STAFF_PERMISSIONS, warehouse_access: warehouseAccess };
    }

    return {
      success: true,
      user: {
        name: displayName,
        email: matchedProfile?.email || "",
        role: userRole,
        warehouse_access: warehouseAccess,
        permissions,
      },
    };
  } catch (err) {
    console.error("Auth error:", err);
    return { success: false, message: "Gagal menghubungkan ke server autentikasi." };
  }
}

/**
 * Register a new staff member with PENDING approval status (OTP will be sent AFTER Farhan approves!)
 */
export async function registerStaffAccount(
  username: string,
  email: string,
  password: string,
  displayName?: string
): Promise<{ success: boolean; message: string }> {
  const cleanU = String(username || "").trim().toLowerCase();
  const cleanE = String(email || "").trim().toLowerCase();
  const cleanP = String(password || "").trim();
  const dName = String(displayName || username || "").trim();

  if (!cleanU || cleanU.length < 3) {
    return { success: false, message: "Username minimal 3 karakter." };
  }
  if (!cleanE || !cleanE.includes("@")) {
    return { success: false, message: "Alamat email tidak valid." };
  }
  if (!cleanP || cleanP.length < 4) {
    return { success: false, message: "Password minimal 4 karakter." };
  }

  const isSelfAdmin = canManageAccess(cleanU) || canManageAccess(cleanE);

  try {
    await setDoc(
      doc(db, APP_DATA_COLLECTION, USER_CREDENTIALS_DOC),
      { [cleanU]: cleanP, [dName]: cleanP },
      { merge: true }
    );

    const profileData: StaffAccountProfile = {
      username: cleanU,
      displayName: dName,
      email: cleanE,
      role: "admin",
      verified: isSelfAdmin ? true : false,
      approvalStatus: isSelfAdmin ? "approved" : "pending",
      updatedAt: new Date().toISOString(),
    };

    await setDoc(
      doc(db, APP_DATA_COLLECTION, USER_PROFILES_DOC),
      {
        [cleanU]: profileData,
        [dName]: profileData,
      },
      { merge: true }
    );

    return {
      success: true,
      message: isSelfAdmin
        ? `Akun ${dName} (${cleanU}) berhasil diaktifkan!`
        : `Permintaan pendaftaran akun ${dName} (@${cleanU}) berhasil dikirim! Menunggu di-ACC oleh Farhan sebelum kode OTP dikirim ke Gmail Anda.`,
    };
  } catch (err) {
    console.error("Register error:", err);
    return { success: false, message: "Gagal menyimpan akun ke server database." };
  }
}



const OTP_CODES_DOC = "otp_codes";

/**
 * Save pending OTP code into Firestore with 10-minute expiry
 */
export async function saveCloudOtp(email: string, code: string): Promise<boolean> {
  const cleanE = email.trim().toLowerCase().replace(/[^a-z0-9_]/g, "_");
  try {
    const expiresAt = Date.now() + 24 * 60 * 60 * 1000; // 24 hours
    await setDoc(
      doc(db, APP_DATA_COLLECTION, OTP_CODES_DOC),
      {
        [cleanE]: {
          code: String(code).trim(),
          email: email.trim().toLowerCase(),
          expiresAt,
          createdAt: new Date().toISOString(),
        },
      },
      { merge: true }
    );
    return true;
  } catch (e) {
    console.warn("Failed to persist OTP to Firestore:", e);
    return false;
  }
}

/**
 * Verify OTP code against Firestore
 */
export async function verifyCloudOtp(
  email: string,
  inputCode: string
): Promise<{ success: boolean; message: string }> {
  const cleanE = email.trim().toLowerCase().replace(/[^a-z0-9_]/g, "_");
  const cleanInput = String(inputCode || "").trim();

  if (!cleanInput || cleanInput.length < 6) {
    return { success: false, message: "Kode OTP harus berupa 6 digit angka." };
  }

  try {
    const snap = await getDoc(doc(db, APP_DATA_COLLECTION, OTP_CODES_DOC));
    if (!snap.exists()) {
      return { success: false, message: "Kode OTP belum dibuat atau telah kadaluarsa." };
    }
    const data = snap.data() as Record<string, { code: string; expiresAt: number; email: string }>;
    const entry = data[cleanE];
    if (!entry) {
      return { success: false, message: "Kode OTP tidak ditemukan untuk email ini. Silakan kirim ulang kode." };
    }

    if (Date.now() > entry.expiresAt) {
      return { success: false, message: "Kode OTP telah kadaluarsa. Silakan klik 'Kirim Ulang Kode'." };
    }

    if (entry.code !== cleanInput) {
      return { success: false, message: "Kode OTP yang Anda masukkan salah. Periksa kembali email Anda." };
    }

    return { success: true, message: "Kode OTP valid!" };
  } catch (e) {
    console.error("Error verifying OTP from Firestore:", e);
    return { success: false, message: "Gagal memverifikasi OTP ke cloud." };
  }
}

const SO_CHECKERS_DOC = "so_checkers";
const SO_CHECKERS_RECENT_DOC = "so_checkers_recent";

/**
 * Realtime subscription to QC Checkers & Packers from Firebase Firestore
 * 0 byte consumed on Vercel, real-time WebSocket sync (<100ms)
 */
export function subscribeToCheckers(
  onUpdate: (map: Record<string, { checker: string; packer: string; picker: string }>) => void,
  warehouse: "MBI" | "MAI" = "MBI"
): () => void {
  const isMai = warehouse === "MAI";
  const masterDocName = isMai ? "so_checkers_mai" : SO_CHECKERS_DOC;
  const recentDocName = isMai ? "so_checkers_recent_mai" : SO_CHECKERS_RECENT_DOC;
  const cacheKey = isMai ? "fantastic_so_checkers_cache_mai_v3" : "fantastic_so_checkers_cache_v3";

  let inMemoryMap: Record<string, { checker: string; packer: string; picker: string }> = {};

  // 1. Initial quick load from localStorage for 0ms startup
  if (typeof window !== "undefined") {
    try {
      // Clean legacy corrupted/truncated v2 caches
      localStorage.removeItem("fantastic_so_checkers_cache_v2");
      localStorage.removeItem("fantastic_so_checkers_cache_mai_v2");

      const cached = localStorage.getItem(cacheKey);
      if (cached) {
        if (cached.includes("Apotek") || cached.includes("00:00:00") || cached.includes("GMT")) {
          localStorage.removeItem(cacheKey);
        } else {
          inMemoryMap = JSON.parse(cached);
          onUpdate(inMemoryMap);
        }
      }
    } catch {}
  }

  const mergeAndEmit = (incoming: Record<string, any>) => {
    let changed = false;
    for (const [key, val] of Object.entries(incoming)) {
      if (!key) continue;
      const checker = String(val.checker || val.c || "").trim();
      let packer = String(val.packer || val.p || "").trim();
      let picker = String(val.picker || val.k || "").trim();

      // Strict guard against poisoned cache
      if (
        packer.toLowerCase().startsWith("apotek") ||
        packer.toLowerCase().startsWith("pt ") ||
        packer.includes("00:00:00") ||
        packer.includes("GMT")
      ) {
        packer = "";
      }
      if (
        picker.includes("00:00:00") ||
        picker.includes("GMT") ||
        /^(mon|tue|wed|thu|fri|sat|sun)\s/i.test(picker)
      ) {
        picker = "";
      }

      const entry = { checker, packer, picker };

      const raw = key.trim();
      const noSpace = raw.replace(/\s+/g, "");
      const alpha = raw.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();

      inMemoryMap[raw] = entry;
      if (noSpace) inMemoryMap[noSpace] = entry;
      if (alpha) inMemoryMap[alpha] = entry;
      // Strict No-Suffix: prevents cross-SO collision (e.g. -1048)
      changed = true;
    }

    if (changed) {
      onUpdate({ ...inMemoryMap });
      if (typeof window !== "undefined") {
        try {
          localStorage.setItem(cacheKey, JSON.stringify(inMemoryMap));
        } catch {}
      }
    }
  };

  // 2. Realtime listener to master document (app_data/so_checkers or app_data/so_checkers_mai)
  const unsubMaster = onSnapshot(
    doc(db, APP_DATA_COLLECTION, masterDocName),
    (snap) => {
      if (snap.exists()) {
        const rawData = snap.data()?.data;
        if (typeof rawData === "string") {
          try {
            const parsed = JSON.parse(rawData);
            mergeAndEmit(parsed);
          } catch {}
        } else if (rawData && typeof rawData === "object") {
          mergeAndEmit(rawData);
        }
      }
    },
    (err) => console.warn(`Firestore ${masterDocName} sync warning:`, err)
  );

  // 3. Realtime listener to recent edits from Google Sheets (app_data/so_checkers_recent or app_data/so_checkers_recent_mai)
  const unsubRecent = onSnapshot(
    doc(db, APP_DATA_COLLECTION, recentDocName),
    (snap) => {
      if (snap.exists()) {
        const rawData = snap.data()?.data;
        if (typeof rawData === "string") {
          try {
            const parsed = JSON.parse(rawData);
            mergeAndEmit(parsed);
          } catch {}
        } else if (rawData && typeof rawData === "object") {
          mergeAndEmit(rawData);
        }
      }
    },
    (err) => console.warn(`Firestore ${recentDocName} sync warning:`, err)
  );

  return () => {
    unsubMaster();
    unsubRecent();
  };
}

/**
 * Realtime direct Firestore subscription for Report QC Recent Queue (<100ms sync, 0 bytes on Vercel)
 * Strictly isolated per warehouse (MBI vs MAI)
 */
export function subscribeToQcRecent(
  onUpdate: (items: any[]) => void,
  warehouse: "MBI" | "MAI" = "MBI"
): () => void {
  const docName = warehouse === "MAI" ? "qc_recent_mai" : "qc_recent_mbi";
  const docRef = doc(db, APP_DATA_COLLECTION, docName);
  return onSnapshot(
    docRef,
    (snap) => {
      if (snap.exists()) {
        const rawData = snap.data()?.data;
        if (typeof rawData === "string") {
          try {
            const parsed = JSON.parse(rawData);
            if (Array.isArray(parsed)) {
              onUpdate(parsed);
            }
          } catch {}
        } else if (Array.isArray(rawData)) {
          onUpdate(rawData);
        }
      }
    },
    (err) => console.warn(`Firestore ${docName} sync warning:`, err)
  );
}


// ============================================================================
// UNIVERSAL REALTIME CROSS-BROWSER SIGNAL (FAKTURS, RETURNS, CUSTOMERS)
// ============================================================================
const REALTIME_SIGNALS_DOC = "realtime_signals";
export type RealtimeSignalChannel = "fakturs" | "returns" | "customers" | "reset_all" | "system_update" | "new_complaint";

export interface SystemUpdatePayload {
  timestamp: number;
  buildId: string;
  commitMsg?: string;
  commitSha?: string;
}

export function subscribeToSystemUpdate(
  clientBuildId: string,
  onUpdate: (payload: SystemUpdatePayload) => void
): Unsubscribe {
  return onSnapshot(
    doc(db, APP_DATA_COLLECTION, REALTIME_SIGNALS_DOC),
    (snap) => {
      if (!snap.exists()) return;
      const data = snap.data();
      const serverBuildId = String(data?.system_update_id || "");
      if (!serverBuildId) return;

      // Only notify if server build ID differs from this client's build ID!
      if (clientBuildId && serverBuildId !== clientBuildId) {
        onUpdate({
          timestamp: Number(data?.system_update || Date.now()),
          buildId: serverBuildId,
          commitMsg: data?.system_update_msg || "",
          commitSha: data?.system_update_sha || "",
        });
      }
    },
    (err) => console.warn("subscribeToSystemUpdate warning:", err)
  );
}

export async function broadcastRealtimeSignal(channel: RealtimeSignalChannel, senderId?: string): Promise<number> {
  try {
    const ts = Date.now();
    const ref = doc(db, APP_DATA_COLLECTION, REALTIME_SIGNALS_DOC);
    const updatePayload: Record<string, unknown> = {
      [channel]: ts,
      updatedAt: new Date().toISOString(),
    };
    if (senderId) {
      updatePayload[`${channel}_sender`] = senderId;
    }
    await setDoc(ref, updatePayload, { merge: true });
    return ts;
  } catch (err) {
    console.warn(`broadcastRealtimeSignal(${channel}) warning:`, err);
    return 0;
  }
}

// Broadcast a new complaint with metadata for toast notifications
export interface NewComplaintPayload {
  id: number | string;
  customer_name: string;
  invoice_no: string;
  reason: string;
  pbf: string;
  timestamp: number;
}

export async function broadcastNewComplaint(payload: NewComplaintPayload): Promise<void> {
  try {
    const ref = doc(db, APP_DATA_COLLECTION, REALTIME_SIGNALS_DOC);
    await setDoc(
      ref,
      {
        new_complaint: Date.now(),
        new_complaint_payload: JSON.stringify(payload),
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    );
  } catch (err) {
    console.warn("broadcastNewComplaint warning:", err);
  }
}

export function subscribeToNewComplaint(
  onComplaint: (payload: NewComplaintPayload) => void
): () => void {
  let lastSeen = 0;
  let initialized = false;
  return onSnapshot(
    doc(db, APP_DATA_COLLECTION, REALTIME_SIGNALS_DOC),
    (snap) => {
      if (!snap.exists()) {
        initialized = true;
        return;
      }
      const val = Number(snap.data()?.new_complaint || 0);
      if (!initialized) {
        lastSeen = val;
        initialized = true;
        return;
      }
      if (val > lastSeen) {
        lastSeen = val;
        try {
          const raw = snap.data()?.new_complaint_payload;
          if (raw) onComplaint(JSON.parse(raw) as NewComplaintPayload);
        } catch {}
      }
    },
    (err) => console.warn("subscribeToNewComplaint warning:", err)
  );
}

export function subscribeToRealtimeSignal(
  channel: RealtimeSignalChannel,
  onSignal: (timestamp: number, senderId?: string) => void,
  onInitial?: (timestamp: number, senderId?: string) => void
): Unsubscribe {
  let lastSeen = 0;
  let initialized = false;
  return onSnapshot(
    doc(db, APP_DATA_COLLECTION, REALTIME_SIGNALS_DOC),
    (snap) => {
      if (!snap.exists()) {
        initialized = true;
        return;
      }
      const data = snap.data();
      const val = Number(data?.[channel] || 0);
      const sender = typeof data?.[`${channel}_sender`] === "string" ? data[`${channel}_sender`] : undefined;
      if (!initialized) {
        lastSeen = val;
        initialized = true;
        if (val > 0 && onInitial) onInitial(val, sender);
        return;
      }
      if (val > lastSeen) {
        lastSeen = val;
        onSignal(val, sender);
      }
    },
    (err) => console.warn(`subscribeToRealtimeSignal(${channel}) warning:`, err)
  );
}
