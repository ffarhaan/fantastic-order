/**
 * Master Produk versi database.
 * - Owner/Admin mengunggah file Excel master produk di halaman Master Produk (tanpa deploy).
 * - Setiap laptop hanya mengunduh master sekali per versi lalu menyimpannya di browser (IndexedDB).
 *   Nomor versi terbaru ikut di respons `/api/tidb?action=check` yang sudah ada, jadi tidak ada request tambahan
 *   saat aplikasi dibuka (LOCKED_RULES Sec 10).
 * - Gagal memuat master → tetap memakai master sebelumnya / bawaan dan pesan ditampilkan (zero silent failures).
 */
import * as XLSX from "xlsx";
import {
  applyProductMaster,
  getActiveProductMaster,
  getActiveProductMasterInfo,
  normalize,
  setPendingProductMasterSync,
  type MasterProductItem,
} from "./parser";
import { setMasterProductVersionListener } from "./tidbService";
import { recordActivityLog } from "./activityLogger";

export type MasterProductInfo = { version: number; created_at?: string; created_by?: string; source_note?: string };

const DB_NAME = "master_product_cache_db";
const STORE = "kv";
const KEY = "active";

type StatusListener = (message: string) => void;
const statusListeners = new Set<StatusListener>();
export function subscribeMasterProductStatus(cb: StatusListener): () => void {
  statusListeners.add(cb);
  return () => statusListeners.delete(cb);
}
function emitStatus(message: string) {
  statusListeners.forEach((cb) => {
    try {
      cb(message);
    } catch {}
  });
}

const changeListeners = new Set<() => void>();
export function subscribeMasterProductChange(cb: () => void): () => void {
  changeListeners.add(cb);
  return () => changeListeners.delete(cb);
}
function emitChange() {
  changeListeners.forEach((cb) => {
    try {
      cb();
    } catch {}
  });
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function readCache(): Promise<{ info: MasterProductInfo; products: MasterProductItem[] } | null> {
  try {
    const db = await openDb();
    const val = await new Promise<any>((resolve, reject) => {
      const q = db.transaction(STORE).objectStore(STORE).get(KEY);
      q.onsuccess = () => resolve(q.result);
      q.onerror = () => reject(q.error);
    });
    db.close();
    if (val && val.info && Array.isArray(val.products)) return val;
  } catch {}
  return null;
}
async function writeCache(info: MasterProductInfo, products: MasterProductItem[]): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put({ info, products }, KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {}
}

let syncChain: Promise<void> = Promise.resolve();

async function syncToVersion(version: number): Promise<void> {
  if (!version || version <= 0) return; // belum pernah ada upload → master bawaan
  if (getActiveProductMasterInfo().version === version) return;
  const cached = await readCache();
  if (cached && cached.info.version === version) {
    await applyProductMaster(cached.products, cached.info);
    emitChange();
    return;
  }
  try {
    const res = await fetch(`/api/tidb?action=master_product_get&version=${version}`);
    const data = await res.json();
    if (!res.ok || !data.success || !Array.isArray(data.products)) {
      throw new Error(data?.error || `HTTP ${res.status}`);
    }
    const info: MasterProductInfo = {
      version: Number(data.version),
      created_at: data.created_at,
      created_by: data.created_by,
      source_note: data.source_note,
    };
    await applyProductMaster(data.products, info);
    await writeCache(info, data.products);
    emitChange();
  } catch (err) {
    const current = getActiveProductMasterInfo().version;
    emitStatus(
      `⚠️ Master produk versi ${version} gagal dimuat (${(err as Error).message}). Aplikasi tetap memakai ${
        current ? `master versi ${current}` : "master produk bawaan"
      }.`
    );
  }
}

function queueSync(version: number) {
  syncChain = syncChain.then(() => syncToVersion(version)).catch(() => {});
  setPendingProductMasterSync(syncChain);
}

let initialized = false;
/** Dipanggil sekali setelah login: pakai master yang tersimpan di browser, lalu ikuti versi dari respons check. */
export function initMasterProductService(): void {
  if (initialized || typeof window === "undefined") return;
  initialized = true;
  setMasterProductVersionListener((v) => queueSync(v));
  syncChain = (async () => {
    const cached = await readCache();
    if (cached && cached.info.version > 0 && getActiveProductMasterInfo().version === 0) {
      await applyProductMaster(cached.products, cached.info);
      emitChange();
    }
  })().catch(() => {});
  setPendingProductMasterSync(syncChain);
}

// ==========================================
// Membaca file Excel master produk + pratinjau penggabungan
// ==========================================

export const PRODUCT_CATEGORIES = ["FARMA", "ALKES", "CCP", "PREKURSOR", "OOT", "PKRT"] as const;

/** Nilai kategori di file → kategori aplikasi. Tidak dikenal → null (baris dilaporkan, tidak disimpan). */
export function normalizeProductCategory(raw: unknown): string | null {
  const v = String(raw ?? "").trim().toUpperCase();
  if (!v) return null;
  if (v === "FARMA") return "FARMA";
  if (v === "ALKES") return "ALKES";
  if (v === "CCP") return "CCP";
  if (v === "PRE" || v === "PREKURSOR") return "PREKURSOR";
  if (v === "OOT") return "OOT";
  if (v === "PKRT") return "PKRT";
  return null;
}

export interface MasterPreviewRow {
  code: string;
  name: string;
  oldCategory?: string;
  newCategory?: string;
  reason?: string;
  sheet?: string;
  rowNumber?: number;
}

export interface MasterPreview {
  fileName: string;
  sheetsRead: Array<{ name: string; rows: number; used: boolean; note?: string }>;
  totalRowsRead: number;
  validRows: number;
  added: MasterPreviewRow[];
  categoryChanged: MasterPreviewRow[];
  updatedOther: number;
  notInFile: MasterPreviewRow[];
  problems: MasterPreviewRow[];
  duplicates: MasterPreviewRow[];
  merged: MasterProductItem[];
  baseCount: number;
}

const findCol = (header: string[], ...names: string[]) => {
  const h = header.map((x) => String(x || "").trim().toLowerCase());
  for (const n of names) {
    const i = h.indexOf(n.toLowerCase());
    if (i >= 0) return i;
  }
  for (const n of names) {
    const i = h.findIndex((x) => x.includes(n.toLowerCase()));
    if (i >= 0) return i;
  }
  return -1;
};

/** Baca SELURUH sheet & baris file (mandat full-read), lalu gabungkan dengan master aktif (produk lama tetap disimpan). */
export async function buildMasterPreview(file: File): Promise<MasterPreview> {
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: "array" });
  const base = getActiveProductMaster().map((p) => ({ ...p }));
  const byCode = new Map<string, MasterProductItem>();
  const byName = new Map<string, MasterProductItem>();
  for (const p of base) {
    for (const c of [p.kodeOracle, p.kodeBarang, p.kodeAccurate]) {
      const k = String(c ?? "").trim();
      if (k && !byCode.has(k)) byCode.set(k, p);
    }
    const n = normalize(p.namaBarang || "");
    if (n && !byName.has(n)) byName.set(n, p);
  }

  const preview: MasterPreview = {
    fileName: file.name,
    sheetsRead: [],
    totalRowsRead: 0,
    validRows: 0,
    added: [],
    categoryChanged: [],
    updatedOther: 0,
    notInFile: [],
    problems: [],
    duplicates: [],
    merged: base,
    baseCount: base.length,
  };
  const seenCodes = new Map<string, number>();
  const fileCodes = new Set<string>();

  for (const sheetName of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[sheetName], { header: 1, defval: "" });
    const nonEmpty = rows.filter((r) => Array.isArray(r) && r.some((c) => String(c ?? "").trim() !== ""));
    preview.totalRowsRead += nonEmpty.length;
    const headerIdx = rows.findIndex(
      (r) => Array.isArray(r) && findCol(r as string[], "nama barang") >= 0 && findCol(r as string[], "kategori farma dan alkes", "kategori") >= 0
    );
    if (headerIdx < 0) {
      preview.sheetsRead.push({ name: sheetName, rows: nonEmpty.length, used: false, note: "kolom Nama Barang / Kategori tidak ditemukan" });
      continue;
    }
    const header = rows[headerIdx] as string[];
    const cCode = findCol(header, "kode oracle", "kode barang", "kode");
    const cName = findCol(header, "nama barang");
    const cCat = findCol(header, "kategori farma dan alkes", "kategori");
    const cKlas = findCol(header, "klasifikasi");
    const cAktif = findCol(header, "aktif oracle");
    const cLasa = findCol(header, "cek lasa", "lasa");
    let used = 0;
    for (let i = headerIdx + 1; i < rows.length; i++) {
      const r = rows[i] as unknown[];
      if (!Array.isArray(r) || !r.some((c) => String(c ?? "").trim() !== "")) continue;
      const code = cCode >= 0 ? String(r[cCode] ?? "").trim() : "";
      const name = String(r[cName] ?? "").trim();
      const rawCat = r[cCat];
      const cat = normalizeProductCategory(rawCat);
      const rowNumber = i + 1;
      if (!name) {
        preview.problems.push({ code, name: "-", reason: "Nama Barang kosong", sheet: sheetName, rowNumber });
        continue;
      }
      if (!cat) {
        preview.problems.push({
          code,
          name,
          reason: `Kategori "${String(rawCat ?? "").trim() || "(kosong)"}" tidak dikenal`,
          sheet: sheetName,
          rowNumber,
        });
        continue;
      }
      if (code) {
        if (seenCodes.has(code)) {
          preview.duplicates.push({ code, name, reason: `Kode sama dengan baris ${seenCodes.get(code)} (baris terakhir dipakai)`, sheet: sheetName, rowNumber });
        }
        seenCodes.set(code, rowNumber);
        fileCodes.add(code);
      }
      used++;
      preview.validRows++;
      const klas = cKlas >= 0 ? String(r[cKlas] ?? "").trim() : "";
      const aktif = cAktif >= 0 ? String(r[cAktif] ?? "").trim() : "";
      const lasa = cLasa >= 0 ? String(r[cLasa] ?? "").trim() : "";
      const normName = normalize(name);
      const existing = (code && byCode.get(code)) || (!code ? byName.get(normName) : undefined);
      if (existing) {
        const oldCat = String(existing.kategori || "").trim().toUpperCase();
        if (oldCat !== cat) preview.categoryChanged.push({ code, name, oldCategory: oldCat || "-", newCategory: cat });
        else if (existing.namaBarang !== name || (klas && existing.klasifikasi !== klas)) preview.updatedOther++;
        existing.namaBarang = name;
        existing.kategori = cat;
        if (klas) existing.klasifikasi = klas;
        if (aktif) existing.aktifOracle = aktif;
        if (lasa) existing.cekLasa = lasa;
        if (code && !String(existing.kodeOracle ?? "").trim()) existing.kodeOracle = code;
      } else {
        const item: MasterProductItem = {
          kodeBarang: code,
          kodeOracle: code,
          kodeAccurate: "",
          namaBarang: name,
          kategori: cat,
          klasifikasi: klas,
          kategoriWarehouse: "",
          ...(aktif ? { aktifOracle: aktif } : {}),
          ...(lasa ? { cekLasa: lasa } : {}),
        };
        base.push(item);
        if (code) byCode.set(code, item);
        if (normName) byName.set(normName, item);
        preview.added.push({ code: code || "-", name, newCategory: cat });
      }
    }
    preview.sheetsRead.push({ name: sheetName, rows: nonEmpty.length, used: used > 0 });
  }

  for (const p of getActiveProductMaster()) {
    const oc = String(p.kodeOracle ?? "").trim();
    if (oc && !fileCodes.has(oc)) {
      preview.notInFile.push({ code: oc, name: p.namaBarang, oldCategory: String(p.kategori || "").toUpperCase() });
    }
  }
  preview.merged = base;
  return preview;
}

export async function saveMasterProduct(
  preview: MasterPreview,
  user: { name: string; role: string }
): Promise<{ ok: boolean; message: string }> {
  try {
    const note = `${preview.fileName} · ${preview.added.length} baru · ${preview.categoryChanged.length} ganti kategori`;
    const res = await fetch("/api/tidb?action=master_product_save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "master_product_save",
        user_name: user.name,
        user_role: user.role,
        source_note: note,
        products: preview.merged,
      }),
    });
    const data = await res.json();
    if (!res.ok || !data.success) return { ok: false, message: data?.error || `Gagal menyimpan (HTTP ${res.status}).` };
    const info: MasterProductInfo = { version: Number(data.version), created_by: user.name, created_at: new Date().toISOString(), source_note: note };
    await applyProductMaster(preview.merged, info);
    await writeCache(info, preview.merged);
    emitChange();
    recordActivityLog({
      user_name: user.name,
      action_type: "GENERAL",
      module: "PRODUCTS",
      target_id: `master_product_v${data.version}`,
      details: `Upload master produk versi ${data.version}: ${data.product_count} produk (${note}).`,
    }).catch(() => {});
    return { ok: true, message: `Master produk versi ${data.version} tersimpan (${Number(data.product_count).toLocaleString("id-ID")} produk).` };
  } catch (err) {
    return { ok: false, message: `Gagal menyimpan: ${(err as Error).message}` };
  }
}

export async function listMasterProductVersions(): Promise<
  Array<{ version: number; created_at: string; created_by: string; product_count: number; source_note: string; restored_from: number | null }>
> {
  const res = await fetch(`/api/tidb?action=master_product_versions&_t=${Date.now()}`);
  const data = await res.json();
  if (!res.ok || !data.success) throw new Error(data?.error || `HTTP ${res.status}`);
  return data.versions || [];
}

export async function restoreMasterProductVersion(
  version: number,
  user: { name: string; role: string }
): Promise<{ ok: boolean; message: string }> {
  try {
    const res = await fetch("/api/tidb?action=master_product_restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "master_product_restore", version, user_name: user.name, user_role: user.role }),
    });
    const data = await res.json();
    if (!res.ok || !data.success) return { ok: false, message: data?.error || `Gagal mengembalikan (HTTP ${res.status}).` };
    queueSync(Number(data.version));
    await syncChain;
    recordActivityLog({
      user_name: user.name,
      action_type: "GENERAL",
      module: "PRODUCTS",
      target_id: `master_product_v${data.version}`,
      details: `Master produk dikembalikan dari versi ${version} menjadi versi ${data.version} (${data.product_count} produk).`,
    }).catch(() => {});
    return { ok: true, message: `Master produk versi ${version} dipakai lagi (sebagai versi ${data.version}).` };
  } catch (err) {
    return { ok: false, message: `Gagal mengembalikan: ${(err as Error).message}` };
  }
}
