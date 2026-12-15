/**
 * High-Speed IndexedDB Cache Engine for Master Customer
 * Provides 0ms instant loading, zero TiDB RU, and zero Vercel Fast Origin bandwidth.
 */

const DB_NAME = "fantastic_master_customers_db_v2";
const STORE_NAME = "dataset";
const KEY_DATA = "master_customers_v2";

export interface CustomerRow {
  _id: string;
  id: string;
  customer_id_oracle: string;
  name: string;
  status_merchant: string;
  phone: string;
  email: string;
  address: string;
  npwp: string;
  nik: string;
  nitku: string;
  nama_pemilik_npwp: string;
  alamat_wajib_pajak: string;
  sia_number: string;
  sia_expired: string;
  sipa_number: string;
  sipa_expired: string;
  apj_name: string;
  kode_sipnap: string;
  note_kelengkapan: string;
  document_remarks: string;
  remarks_apotek: string;
  source_sheet?: string;
}

export interface DashboardMetricRow {
  no: number | string;
  tabName: string;
  total: string | number;
  gudang: string;
  status: string;
  keterangan: string;
}

export interface MasterCustomerDataset {
  version: string;
  generatedAt: string;
  dashboard: DashboardMetricRow[];
  counts: {
    mbi: number;
    mai: number;
    gabungan: number;
    double: number;
    singleMbi: number;
    singleMai: number;
  };
  tabs: {
    mbi: CustomerRow[];
    mai: CustomerRow[];
    gabungan: CustomerRow[];
    double: CustomerRow[];
    singleMbi: CustomerRow[];
    singleMai: CustomerRow[];
  };
}

function openDB(): Promise<IDBDatabase> {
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

export async function getCachedMasterCustomers(): Promise<MasterCustomerDataset | null> {
  try {
    const db = await openDB();
    const raw = await new Promise<any>((resolve) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(KEY_DATA);

      tx.oncomplete = () => {
        if (req.result && typeof req.result === "object" && req.result.tabs) {
          resolve(req.result);
        } else {
          resolve(null);
        }
      };
      tx.onerror = () => resolve(null);
    });
    if (!raw) return null;
    const { dataset, repaired } = normalizeMasterCustomerDatasetWithStatus(raw);
    if (dataset && repaired) {
      // Heal legacy un-unpacked tuple cache in IndexedDB silently
      saveCachedMasterCustomers(dataset).catch(() => {});
    }
    return dataset;
  } catch {
    return null;
  }
}

export async function saveCachedMasterCustomers(data: MasterCustomerDataset): Promise<void> {
  try {
    const db = await openDB();
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    store.put(data, KEY_DATA);
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn("[saveCachedMasterCustomers error]:", err);
  }
}

/**
 * Update Remarks Dokumen in IndexedDB locally for instant persistence
 */
export async function updateCachedCustomerRemarkInIDB(
  targetId: string,
  newRemarks: string
): Promise<void> {
  try {
    const cached = await getCachedMasterCustomers();
    if (!cached || !cached.tabs) return;

    let modified = false;
    const tabKeys: (keyof typeof cached.tabs)[] = [
      "mbi",
      "mai",
      "gabungan",
      "double",
      "singleMbi",
      "singleMai",
    ];

    for (const key of tabKeys) {
      const list = cached.tabs[key];
      if (Array.isArray(list)) {
        for (const item of list) {
          if (
            item.id === targetId ||
            item.customer_id_oracle === targetId ||
            item._id === targetId
          ) {
            item.document_remarks = newRemarks;
            modified = true;
          }
        }
      }
    }

    if (modified) {
      await saveCachedMasterCustomers(cached);
    }
  } catch (err) {
    console.warn("[updateCachedCustomerRemarkInIDB error]:", err);
  }
}

/**
 * Convert compact tuple row into a CustomerRow object
 */
export function tupleToCustomerRow(
  tuple: any[],
  tabName: string,
  index: number
): CustomerRow {
  const safeTuple = Array.isArray(tuple) ? tuple : [];
  return {
    _id: `${tabName}_${index}_${safeTuple[0] || safeTuple[1] || index}`,
    id: String(safeTuple[0] || safeTuple[1] || "-"),
    customer_id_oracle: String(safeTuple[1] || "-"),
    name: String(safeTuple[2] || "-"),
    status_merchant: String(safeTuple[3] || "ACTIVE"),
    phone: String(safeTuple[4] || "-"),
    email: String(safeTuple[5] || "-"),
    address: String(safeTuple[6] || "-"),
    npwp: String(safeTuple[7] || "-"),
    nik: String(safeTuple[8] || "-"),
    nitku: String(safeTuple[9] || "-"),
    nama_pemilik_npwp: String(safeTuple[10] || "-"),
    alamat_wajib_pajak: String(safeTuple[11] || "-"),
    sia_number: String(safeTuple[12] || "-"),
    sia_expired: String(safeTuple[13] || "-"),
    sipa_number: String(safeTuple[14] || "-"),
    sipa_expired: String(safeTuple[15] || "-"),
    apj_name: String(safeTuple[16] || "-"),
    kode_sipnap: String(safeTuple[17] || "-"),
    note_kelengkapan: String(safeTuple[18] || "-"),
    document_remarks: String(safeTuple[19] || ""),
    remarks_apotek: String(safeTuple[20] || "-"),
    source_sheet: tabName,
  };
}

function normalizeCustomerRowObject(raw: any, tabName: string, index: number): CustomerRow {
  const obj = raw && typeof raw === "object" ? raw : {};
  return {
    _id: String(obj._id || `${tabName}_${index}_${obj.id || obj.customer_id_oracle || index}`),
    id: String(obj.id ?? obj.customer_id_oracle ?? "-"),
    customer_id_oracle: String(obj.customer_id_oracle ?? "-"),
    name: String(obj.name ?? "-"),
    status_merchant: String(obj.status_merchant || "ACTIVE"),
    phone: String(obj.phone ?? "-"),
    email: String(obj.email ?? "-"),
    address: String(obj.address ?? "-"),
    npwp: String(obj.npwp ?? "-"),
    nik: String(obj.nik ?? "-"),
    nitku: String(obj.nitku ?? "-"),
    nama_pemilik_npwp: String(obj.nama_pemilik_npwp ?? "-"),
    alamat_wajib_pajak: String(obj.alamat_wajib_pajak ?? "-"),
    sia_number: String(obj.sia_number ?? "-"),
    sia_expired: String(obj.sia_expired ?? "-"),
    sipa_number: String(obj.sipa_number ?? "-"),
    sipa_expired: String(obj.sipa_expired ?? "-"),
    apj_name: String(obj.apj_name ?? "-"),
    kode_sipnap: String(obj.kode_sipnap ?? "-"),
    note_kelengkapan: String(obj.note_kelengkapan ?? "-"),
    document_remarks: String(obj.document_remarks ?? ""),
    remarks_apotek: String(obj.remarks_apotek ?? "-"),
    source_sheet: obj.source_sheet ? String(obj.source_sheet) : tabName,
  };
}

export function normalizeMasterCustomerDatasetWithStatus(json: any): {
  dataset: MasterCustomerDataset | null;
  repaired: boolean;
} {
  if (!json || typeof json !== "object" || !json.tabs || typeof json.tabs !== "object") {
    return { dataset: null, repaired: false };
  }

  let repaired = Boolean(json.cols);
  const unpack = (list: any, tabName: string): CustomerRow[] => {
    if (!Array.isArray(list)) {
      repaired = true;
      return [];
    }
    if (list.length === 0) return [];
    const first = list[0];
    if (Array.isArray(first)) {
      repaired = true;
      return list.map((item, i) =>
        Array.isArray(item)
          ? tupleToCustomerRow(item, tabName, i)
          : normalizeCustomerRowObject(item, tabName, i)
      );
    }
    if (!first || typeof first !== "object" || typeof first.id !== "string" || typeof first.status_merchant !== "string") {
      repaired = true;
      return list.map((item, i) =>
        Array.isArray(item)
          ? tupleToCustomerRow(item, tabName, i)
          : normalizeCustomerRowObject(item, tabName, i)
      );
    }
    return list as CustomerRow[];
  };

  const mbi = unpack(json.tabs.mbi, "MASTER CUSTOMER MBI");
  const mai = unpack(json.tabs.mai, "MASTER CUSTOMER MAI");
  const gabungan = unpack(json.tabs.gabungan, "CUSTOMER MAI & MBI (pisah)");
  const double = unpack(json.tabs.double, "CUSTOMER DOUBLE MAI & MBI");
  const singleMbi = unpack(json.tabs.singleMbi, "SINGLE MBI");
  const singleMai = unpack(json.tabs.singleMai, "SINGLE MAI");

  const dataset: MasterCustomerDataset = {
    version: String(json.version || "2.1"),
    generatedAt: String(json.generatedAt || new Date().toISOString()),
    dashboard: Array.isArray(json.dashboard) ? json.dashboard : [],
    counts: {
      mbi: Number(json.counts?.mbi ?? mbi.length) || mbi.length,
      mai: Number(json.counts?.mai ?? mai.length) || mai.length,
      gabungan: Number(json.counts?.gabungan ?? gabungan.length) || gabungan.length,
      double: Number(json.counts?.double ?? double.length) || double.length,
      singleMbi: Number(json.counts?.singleMbi ?? singleMbi.length) || singleMbi.length,
      singleMai: Number(json.counts?.singleMai ?? singleMai.length) || singleMai.length,
    },
    tabs: {
      mbi,
      mai,
      gabungan,
      double,
      singleMbi,
      singleMai,
    },
  };

  return { dataset, repaired };
}

export function normalizeMasterCustomerDataset(json: any): MasterCustomerDataset | null {
  return normalizeMasterCustomerDatasetWithStatus(json).dataset;
}
