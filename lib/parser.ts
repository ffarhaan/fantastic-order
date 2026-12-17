import * as XLSX from "xlsx";
import { FakturRecord } from "./types";
// Data master (±3,4 MB) TIDAK lagi dibundel ke halaman login. Dimuat terpisah lewat ensureParserMastersLoaded()
// (dimulai otomatis di latar belakang begitu modul ini dimuat). Logika pencocokan di bawah TIDAK berubah;
// hanya sumber datanya yang dimuat belakangan.
const apotekMap: Record<string, string> = {};
const apotekMapMAI: Record<string, string> = {};

const normalizeCache = new Map<string, string>();

export function normalize(s: string): string {
  if (!s) return "";
  const raw = String(s);
  const cached = normalizeCache.get(raw);
  if (cached !== undefined) return cached;
  const res = raw
    .toLowerCase()
    .replace(/apotik/g, "apotek")
    .replace(/[^a-z0-9]/g, "");
  if (normalizeCache.size > 50000) normalizeCache.clear();
  normalizeCache.set(raw, res);
  return res;
}


const normMap: Record<string, string> = {};
const normMapMAI: Record<string, string> = {};
const dklkMapMAI: Record<string, "DK" | "LK"> = {};
const normDklkMapMAI: Record<string, "DK" | "LK"> = {};


const dklkMapMBI: Record<string, "DK" | "LK"> = {};
const normDklkMapMBI: Record<string, "DK" | "LK"> = {};


const dklkCache = new Map<string, "DK" | "LK" | "-">();

export function getDkLk(customerName?: string, entity: "MBI" | "MAI" = "MBI"): "DK" | "LK" | "-" {
  if (!customerName) return "-";
  const cacheKey = `${entity}|${customerName}`;
  const cached = dklkCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const c = customerName.toLowerCase().trim();
  const n = normalize(c);
  const upper = customerName.toUpperCase().trim();

  let result: "DK" | "LK" | "-" = "-";

  // === MAI WAREHOUSE ===
  if (entity === "MAI") {
    if (dklkMapMAI[c]) result = dklkMapMAI[c];
    else if (normDklkMapMAI[n]) result = normDklkMapMAI[n];
    else if (upper.startsWith("HAK ") || upper.startsWith("HAK-")) {
      const branch = upper.replace(/^HAK[\s-]+/, "").toLowerCase().trim();
      for (const [k, v] of Object.entries(dklkMapMAI)) {
        if (k.includes(branch)) {
          result = v;
          break;
        }
      }
    }
    if (dklkCache.size > 30000) dklkCache.clear();
    dklkCache.set(cacheKey, result);
    return result;
  }

  // === MBI WAREHOUSE (DEFAULT) ===
  if (dklkMapMBI[c]) result = dklkMapMBI[c];
  else if (normDklkMapMBI[n]) result = normDklkMapMBI[n];
  else if (upper.startsWith("HAK ") || upper.startsWith("HAK-")) {
    const branch = upper.replace(/^HAK[\s-]+/, "").toLowerCase().trim();
    if (
      branch.includes("tirta raya") ||
      branch.includes("cicendo") ||
      branch.includes("denpasar") ||
      branch.includes("malang") ||
      branch.includes("dukuh pakis") ||
      branch.includes("gejayan") ||
      branch.includes("rancasari") ||
      branch.includes("medan baru")
    ) {
      result = "LK";
    } else {
      result = "DK";
      for (const [k, v] of Object.entries(dklkMapMBI)) {
        if (k.includes(branch)) {
          result = v;
          break;
        }
      }
    }
  } else if (dklkMapMAI[c]) {
    result = dklkMapMAI[c];
  } else if (normDklkMapMAI[n]) {
    result = normDklkMapMAI[n];
  }

  if (dklkCache.size > 30000) dklkCache.clear();
  dklkCache.set(cacheKey, result);
  return result;
}


// 2P lookup structures (MBI)
const master2PCodeMap = new Set<string>();
const master2PNameSet = new Set<string>();


// 2P lookup structures (MAI)
const master2PNameSetMAI = new Set<string>();

// Product Category lookup structures (FARMA / ALKES / CCP / PREKURSOR / OOT / PKRT)
const productCodeMap: Record<string, string> = {};
const productNameMap: Record<string, string> = {};
const productList: Array<{ norm: string; cat: string }> = [];

export interface MasterProductItem {
  kodeBarang?: string;
  kodeOracle?: string | number;
  kodeAccurate?: string | number;
  namaBarang: string;
  kategori: string;
  klasifikasi?: string;
  kategoriWarehouse?: string;
  aktifOracle?: string;
  cekLasa?: string;
}

/** Daftar master produk yang sedang dipakai (bawaan aplikasi, atau versi yang diunggah ke database). */
let activeProductMaster: MasterProductItem[] = [];
let activeProductMasterInfo: { version: number; created_at?: string; created_by?: string; source_note?: string } = { version: 0 };

function rebuildProductMaps(list: MasterProductItem[]): void {
  for (const k of Object.keys(productCodeMap)) delete productCodeMap[k];
  for (const k of Object.keys(productNameMap)) delete productNameMap[k];
  productList.length = 0;
  list.forEach((p) => {
    const cat = String(p.kategori || "").trim().toUpperCase();
    const codes = [p.kodeBarang, p.kodeOracle, p.kodeAccurate].filter(Boolean);
    codes.forEach((c) => {
      const cleanCode = String(c).trim();
      if (cleanCode) {
        productCodeMap[cleanCode] = cat;
        const numOnly = cleanCode.replace(/[^0-9]/g, "");
        if (numOnly) productCodeMap[numOnly] = cat;
      }
    });

    if (p.namaBarang) {
      const norm = normalize(p.namaBarang);
      productNameMap[norm] = cat;
      if (norm.length >= 8) {
        productList.push({ norm, cat });
      }
    }
  });
  activeProductMaster = list;
}

function clearProductCategoryCaches(): void {
  prekOotCache.clear();
  baseProductCategoryCache.clear();
}

/** Master produk yang sedang aktif (untuk halaman Master Produk). */
export function getActiveProductMaster(): MasterProductItem[] {
  return activeProductMaster;
}
export function getActiveProductMasterInfo() {
  return activeProductMasterInfo;
}

/**
 * Pakai master produk versi database (hasil upload Owner/Admin). Hanya mengganti kamus kode/nama produk;
 * override kategori manual (productOverrides) tetap diprioritaskan di getProductCategory (LOCKED_RULES H.2).
 */
export async function applyProductMaster(
  list: MasterProductItem[],
  info: { version: number; created_at?: string; created_by?: string; source_note?: string }
): Promise<void> {
  await ensureParserMastersLoaded();
  rebuildProductMaps(list);
  activeProductMasterInfo = info;
  clearProductCategoryCaches();
}

// Sinkronisasi master produk yang sedang berjalan; parseExcelFile menunggu ini agar upload memakai master terbaru.
let pendingProductMasterSync: Promise<unknown> | null = null;
export function setPendingProductMasterSync(p: Promise<unknown> | null): void {
  pendingProductMasterSync = p;
}
export async function waitForProductMasterSync(): Promise<void> {
  if (pendingProductMasterSync) {
    try {
      await pendingProductMasterSync;
    } catch {
      /* kegagalan ditampilkan oleh masterProductService */
    }
  }
}

const prekOotCache = new Map<string, "Prekursor" | "OOT" | null>();
const baseProductCategoryCache = new Map<string, string>();

export function getPrekursorOOTClassification(itemDescription?: string, itemCode?: string): "Prekursor" | "OOT" | null {
  const cacheKey = `${itemCode || ""}|${itemDescription || ""}`;
  const cached = prekOotCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const compute = (): "Prekursor" | "OOT" | null => {
    if (itemCode) {
      const cleanCode = String(itemCode).trim();
      const cat = productCodeMap[cleanCode] || productCodeMap[cleanCode.replace(/[^0-9]/g, "")];
      if (cat === "PREKURSOR") return "Prekursor";
      if (cat === "OOT") return "OOT";
      if (cat === "FARMA" || cat === "ALKES" || cat === "CCP" || cat === "PKRT") return null;
    }

    if (itemDescription) {
      const norm = normalize(itemDescription);
      if (productNameMap[norm]) {
        const cat = productNameMap[norm];
        if (cat === "PREKURSOR") return "Prekursor";
        if (cat === "OOT") return "OOT";
        if (cat === "FARMA" || cat === "ALKES" || cat === "CCP" || cat === "PKRT") return null;
      }
    }

    if (!itemDescription || itemDescription === "-" || itemDescription === "Data DOO") return null;
    const s = " " + String(itemDescription).toUpperCase().replace(/[\t\r\n\s]+/g, " ") + " ";

    // OOT Matchers
    if (/\bLAPISIV[- ]?T\b/.test(s)) return "OOT";
    if (/\bSILADEX\s+(ANTITUSSIVE|DMP)\b/.test(s)) return "OOT";
    if (/\bPANADOL\s+(FLU\s*(&|\+|DAN)\s*BATUK|BATUK\s*(&|\+|DAN)\s*FLU)\b/.test(s)) return "OOT";
    if (/\bWOODS(\s+PEPPERMINT)?\s+ANTITUSSIVE\b/.test(s)) return "OOT";
    if (/\bOB[H]?\s+COMBI\s+ANTITUSSIVE\b/.test(s)) return "OOT";
    if (/\b(GRANTUSIF|IFARSYL|PROMEDEX|LODECON\s+FORTE)\b/.test(s)) return "OOT";
    if (/\bBODREX\s+FLU\s+(DAN|&|\+)\s*BATUK\b/.test(s)) return "OOT";
    if (/\bMIXAGRIP\s+FLU\s+(DAN|&|\+)\s*BATUK\b/.test(s)) return "OOT";
    if (/\bPROCOLD\s+FLU\s+(DAN|&|\+)\s*BATUK\b/.test(s)) return "OOT";
    if (/\bVICKS\s+FORMULA\s+44\b/.test(s) || /\bFORMULA\s+44\b/.test(s)) return "OOT";
    if (/\bKONIDIN\b/.test(s) && !/\bANAKONIDIN\b/.test(s)) return "OOT";

    // Prekursor Matchers
    if (/\bACTIFED\b/.test(s)) return "Prekursor";
    if (/\bALCO\b(?!\s*(HOL|KOHOL|N\b))/.test(s) && !/\bVALCOR\b/.test(s) && !/\bALCON\b/.test(s)) return "Prekursor";
    if (/\bALLERIN\b/.test(s)) return "Prekursor";
    if (/\bALPARA\b/.test(s)) return "Prekursor";
    if (/\bANADEX\b/.test(s) && !/\bLANADEXON\b/.test(s)) return "Prekursor";
    if (/\bANAKONIDIN\b/.test(s)) return "Prekursor";
    if (/\bCALORTUSIN\b/.test(s)) return "Prekursor";
    if (/\bCOPARCETIN\b/.test(s)) return "Prekursor";
    if (/\bDEMACOLIN\b/.test(s)) return "Prekursor";
    if (/\bDICOM\b/.test(s)) return "Prekursor";
    if (/\bDISUDRIN\b/.test(s)) return "Prekursor";
    if (/\bFLUTOP\b/.test(s)) return "Prekursor";
    if (/\bFLUVIR\b/.test(s)) return "Prekursor";
    if (/\bCROFED\b/.test(s)) return "Prekursor";
    if (/\bDECOLGEN\b/.test(s)) return "Prekursor";
    if (/\bINTUNAL\b/.test(s)) return "Prekursor";
    if (/\bLACOLDIN\b/.test(s)) return "Prekursor";
    if (/\bLANOS\b/.test(s) && !/\bLANOXIN\b/.test(s)) return "Prekursor";
    if (/\bDEXTRAL\b/.test(s) && !/\bDEXTROSE\b/.test(s)) return "Prekursor";
    if (/\bLAPIFED\b/.test(s)) return "Prekursor";
    if (/\bLAPISIV\b/.test(s) && !/\bLAPISIV[- ]?T\b/.test(s)) return "Prekursor";
    if (/\bMOLEXFLU\b/.test(s)) return "Prekursor";
    if (/\bFLUCADEX\b/.test(s)) return "Prekursor";
    if (/\bNEOZEP\b/.test(s)) return "Prekursor";
    if (/\bOBH\s+COMBI\b/.test(s) && /\b(BATUK\s*(PLUS|\&|\+)\s*FLU|BATUK\s*FLU|FLU)\b/.test(s)) return "Prekursor";
    if (/\bPANADOL\b.*\bCOLD\b/.test(s)) return "Prekursor";
    if (/\bPARATUSIN\b/.test(s)) return "Prekursor";
    if (/\bHUFAGRIPP\b.*\b(BP|BATUK\s*BERDAHAK\s*&\s*PILEK|BATUK\s*KERING\s*&\s*PILEK|FLU|PILEK)\b/.test(s)) return "Prekursor";
    if (/\bRHINOFED\b/.test(s)) return "Prekursor";
    if (/\bRHINOS\b/.test(s)) return "Prekursor";
    if (/\bRYVEL\s+PLUS\b/.test(s)) return "Prekursor";
    if (/\bSILADEX\b.*\b(COUGH\s*(&|\+|AND)\s*(COLD|FLU)|FLU)\b/.test(s) && !/\bHERBAL\b/.test(s)) return "Prekursor";
    if (/\bTELFAST\s+PLUS\b/.test(s)) return "Prekursor";
    if (/\bTRIAMINIC\b/.test(s)) return "Prekursor";
    if (/\bTRIFED\b/.test(s)) return "Prekursor";
    if (/\bTRIFEDRIN\b/.test(s)) return "Prekursor";
    if (/\bNALGESTAN\b/.test(s)) return "Prekursor";
    if (/\bSTOP\s+COLD\b/.test(s)) return "Prekursor";
    if (/\bDECOLSIN\b/.test(s)) return "Prekursor";
    if (/\bPIM[- ]?TRA[- ]?KOL\b/.test(s)) return "Prekursor";
    if (/\bFLUTROP\b/.test(s)) return "Prekursor";
    if (/\bNOZA\b/.test(s)) return "Prekursor";
    if (/\bINZA\b/.test(s)) return "Prekursor";
    if (/\bCOMTUSI\b.*\b(PILEK|ALERGI)\b/.test(s)) return "Prekursor";
    if (/\bEFLIN\b/.test(s)) return "Prekursor";
    if (/\bERICAF\b/.test(s)) return "Prekursor";
    if (/\bTERA[- ]?F\b/.test(s)) return "Prekursor";

    return null;
  };

  const res = compute();
  if (prekOotCache.size > 40000) prekOotCache.clear();
  prekOotCache.set(cacheKey, res);
  return res;
}

export function getProductCategory(
  itemCode?: string,
  itemDescription?: string,
  productOverrides?: Record<string, string>
): string {
  if (productOverrides) {
    if (itemCode) {
      const cleanCode = String(itemCode).trim();
      if (productOverrides[cleanCode]) return productOverrides[cleanCode].toUpperCase();
      const numOnly = cleanCode.replace(/[^0-9]/g, "");
      if (numOnly && productOverrides[numOnly]) return productOverrides[numOnly].toUpperCase();
    }
    if (itemDescription) {
      const normDesc = normalize(itemDescription);
      if (productOverrides[normDesc]) return productOverrides[normDesc].toUpperCase();
      const trimmed = itemDescription.trim();
      if (productOverrides[trimmed]) return productOverrides[trimmed].toUpperCase();
    }
  }

  const cacheKey = `${itemCode || ""}|${itemDescription || ""}`;
  const cached = baseProductCategoryCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const computeBase = (): string => {
    if (itemCode) {
      const cleanCode = String(itemCode).trim();
      if (productCodeMap[cleanCode]) return productCodeMap[cleanCode];
      const numOnly = cleanCode.replace(/[^0-9]/g, "");
      if (numOnly && productCodeMap[numOnly]) return productCodeMap[numOnly];
    }

    if (itemDescription) {
      const normDesc = normalize(itemDescription);
      if (productNameMap[normDesc]) return productNameMap[normDesc];
    }

    if (itemDescription || itemCode) {
      const prekOot = getPrekursorOOTClassification(itemDescription, itemCode);
      if (prekOot === "Prekursor") return "PREKURSOR";
      if (prekOot === "OOT") return "OOT";
    }

    if (itemDescription) {
      const normDesc = normalize(itemDescription);
      if (normDesc.length >= 8) {
        for (const item of productList) {
          if (normDesc.includes(item.norm) || item.norm.includes(normDesc)) {
            return item.cat;
          }
        }
      }

      const s = " " + String(itemDescription).toUpperCase() + " ";
      if (/\b(TABLET|TAB\b|KAPSUL|CAPSUL|CAP\b|KAPLET|PIL\b|SIRUP|SYRUP|DROP|DROPS|INJEKSI|INJ\b|CREAM|KRIM|SALEP|OINTMENT|SUSPENSI|EMULSI|SUSP\b|LARUTAN|INFUS\b|PULVIS|SACHET|GEL\b|LOTION|OBAT|VITAMIN|SUPLEMEN)\b/.test(s)) {
        return "FARMA";
      }
      if (/\b(ALCOHOL|ALKOHOL|KASA|SPUIT|SYRINGE|JARUM|UNDERPAD|MASKER|INFUSION\s+SET|IV\s+CATHETER|HANDSCOON|GLOVES|TEST\s+PACK|URINE\s+BAG|THERMOMETER|TENSIMETER|SURGICAL|COTTON\s+BALL|KAPAS\s+PEMBALUT|SAFETY\s+BOX|ABOCATH|WINGS\s+NEEDLE|SURGICAL\s+TAPE|DERMAFIX|HYPAFIX|MICROPORE|KONDOM|LUBRICANT|LUBE\b|PLESTER|PATCH|TES\s+KEHAMILAN|RAPID\s+TEST|SWAB\b|LANCET|LANCETS|NEBULIZER|SUCTION|CATHETER|STETOSKOP|CORONG|URINAL|POPOK|DIAPER|HOT\s*\/?\s*COLD\s*PACK|ICE\s*BAG)\b/.test(s)) {
        return "ALKES";
      }
    }

    return "FARMA";
  };

  const res = computeBase();
  if (baseProductCategoryCache.size > 40000) baseProductCategoryCache.clear();
  baseProductCategoryCache.set(cacheKey, res);
  return res;
}

/**
 * ATURAN BAKU KATEGORI PRODUK DOMINAN (Dominant Category Majority Rule - LOCKED_RULES.md E.3):
 * - Kategori produk pada faktur dihitung berdasarkan kategori terbanyak dari seluruh item obat/barang:
 *   - Mayoritas FARMA -> FARMA
 *   - Mayoritas ALKES -> ALKES
 *   - Begitu juga CCP, PREKURSOR, OOT, PKRT.
 * - DILARANG menghakimi sepihak mencap faktur sebagai ALKES hanya karena ada 1 item alkes di antara obat-obatan farma.
 * - Prioritas Tie-Breaker: CCP > PREKURSOR > OOT > PKRT > FARMA > ALKES (PKRT ditambahkan 17-12-2026 atas persetujuan user).
 */
export function calculateDominantCategory(
  items: Array<{ kategori_produk?: string; kategoriProduk?: string; [key: string]: unknown }>
): string {
  if (!items || items.length === 0) return "FARMA";

  const katCounts: Record<string, number> = {};
  for (const it of items) {
    const raw = String(it.kategori_produk || it.kategoriProduk || "FARMA").trim().toUpperCase();
    const k = raw || "FARMA";
    katCounts[k] = (katCounts[k] || 0) + 1;
  }

  const priorityOrder = ["CCP", "PREKURSOR", "OOT", "PKRT", "FARMA", "ALKES"];
  let dominantKat = "FARMA";
  let maxCount = -1;

  for (const [k, count] of Object.entries(katCounts)) {
    if (count > maxCount) {
      maxCount = count;
      dominantKat = k;
    } else if (count === maxCount) {
      const currIdx = priorityOrder.indexOf(dominantKat);
      const newIdx = priorityOrder.indexOf(k);
      if (newIdx !== -1 && (currIdx === -1 || newIdx < currIdx)) {
        dominantKat = k;
      }
    }
  }

  return dominantKat;
}

/**
 * ATURAN BAKU KLASIFIKASI TRANSAKSI (LOCKED):
 * - ORA: HANYA untuk PT Helios Alchemist Kesehatan / HAK / 1001.
 * - DOO: Semua transaksi reguler DOO.
 */
const isOraCache = new Map<string, boolean>();

export function isOraCustomer(customerName?: string): boolean {
  if (!customerName) return false;
  const cached = isOraCache.get(customerName);
  if (cached !== undefined) return cached;
  const upperCust = String(customerName).toUpperCase().trim();
  const res =
    upperCust.includes("HELIOS") ||
    upperCust.startsWith("HAK") ||
    upperCust.startsWith("IHC") ||
    upperCust.includes("CA-900001") ||
    upperCust === "1001";
  if (isOraCache.size > 30000) isOraCache.clear();
  isOraCache.set(customerName, res);
  return res;
}

/**
 * ATURAN BAKU KATEGORI PRIORITAS (LOCKED):
 * - 1P: PT Helios (ORA) + Apotek Prioritas 1 DOO (Medika Prima, SBS, Pasti Hemat, Halomedika, Medika Akses).
 * - 2P: Apotek Prioritas 2 (dicek via master 2P MBI vs MAI terpisah).
 * - 3P: Apotek Reguler lainnya.
 * 
 * Strict Warehouse Separation (LOCKED_RULES.md 1.M):
 * - Jika entity === "MAI": dievaluasi strictly menggunakan Master Apotek MAI.
 * - Jika entity === "MBI" (default): dievaluasi strictly menggunakan Master Apotek MBI.
 */
const categorizeCache = new Map<string, "1P" | "2P" | "3P">();

export function categorize(
  jenisTransaksi: string,
  customerName: string,
  sourceFile?: string,
  shipToSite?: string,
  billToSite?: string,
  entity?: "MBI" | "MAI"
): "1P" | "2P" | "3P" {
  const cacheKey = `${entity || "MBI"}|${jenisTransaksi || ""}|${customerName || ""}|${sourceFile || ""}|${shipToSite || ""}|${billToSite || ""}`;
  const cached = categorizeCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const computeKat = (): "1P" | "2P" | "3P" => {
    const cust = String(customerName || "").trim();
    const upper = cust.toUpperCase();
    const rawJenis = String(jenisTransaksi || "").toUpperCase();
    const rawSource = String(sourceFile || "").toUpperCase();

    // 1P: Konsorsium Helios/ORA + Pelanggan DOO 1P Prioritas
    if (
      rawSource.includes("ORA") ||
      rawJenis === "ORA" ||
      upper.includes("HELIOS") ||
      upper.startsWith("HAK") ||
      upper.startsWith("IHC") ||
      upper.includes("CA-900001") ||
      upper === "1001" ||
      upper.includes("HALOMEDIKA") ||
      upper.includes("MEDIKA PRIMA") ||
      upper.includes("MEDIKA RAYA INDONESIA") ||
      upper.startsWith("MRI") ||
      upper.includes(" MRI") ||
      upper === "MRI" ||
      upper.includes("SBS") ||
      upper.includes("SEHAT BAKTI SENTOSA") ||
      upper.includes("PASTI HEMAT") ||
      upper.includes("MEDIKA AKSES")
    ) {
      return "1P";
    }

    const normCust = normalize(cust);

    // === MAI WAREHOUSE ISOLATION ===
    if (entity === "MAI") {
      const exactMAI = apotekMapMAI[cust.toLowerCase()];
      if (exactMAI) return (exactMAI.replace(/\s*\(.*?\)/, "").trim() as "1P" | "2P" | "3P") || "3P";

      const normMAI = normMapMAI[normCust];
      if (normMAI) return (normMAI.replace(/\s*\(.*?\)/, "").trim() as "1P" | "2P" | "3P") || "3P";

      if (master2PNameSetMAI.has(normCust)) return "2P";

      return "3P";
    }

    // === MBI WAREHOUSE (DEFAULT) ===
    if (shipToSite) {
      const num = String(shipToSite).replace(/[^0-9]/g, "").replace(/^0+/, "");
      if (num && master2PCodeMap.has(num)) return "2P";
    }

    if (billToSite) {
      const num = String(billToSite).replace(/[^0-9]/g, "").replace(/^0+/, "");
      if (num && master2PCodeMap.has(num)) return "2P";
    }

    if (master2PNameSet.has(normCust)) return "2P";

    const exact = apotekMap[cust.toLowerCase()];
    if (exact) return (exact as "1P" | "2P" | "3P") || "3P";

    const norm = normMap[normCust];
    if (norm) return (norm as "1P" | "2P" | "3P") || "3P";

    return "3P";
  };

  const res = computeKat();
  if (categorizeCache.size > 30000) categorizeCache.clear();
  categorizeCache.set(cacheKey, res);
  return res;
}

function detectDoubleInvoices(records: FakturRecord[]): void {
  const soInvMap: Record<string, Set<string>> = {};
  for (const r of records) {
    if (r.orderNumber && r.orderNumber !== "-") {
      if (!soInvMap[r.orderNumber]) soInvMap[r.orderNumber] = new Set();
      if (r.invoiceNumber && r.invoiceNumber !== "-") {
        soInvMap[r.orderNumber].add(r.invoiceNumber);
      }
    }
  }
  for (const r of records) {
    if (r.orderNumber && r.orderNumber !== "-" && soInvMap[r.orderNumber]?.size > 1) {
      r.isDoubleInv = true;
    }
  }
}

let parserMastersLoaded = false;
let parserMastersPromise: Promise<void> | null = null;

/** true bila data master sudah siap dipakai. */
export function areParserMastersLoaded(): boolean {
  return parserMastersLoaded;
}

/**
 * Muat data master apotek/produk (sekali saja). Wajib di-await sebelum membaca file upload
 * atau menghitung kategori untuk faktur yang belum punya kategori tersimpan.
 */
export function ensureParserMastersLoaded(): Promise<void> {
  if (parserMastersLoaded) return Promise.resolve();
  if (parserMastersPromise) return parserMastersPromise;
  parserMastersPromise = Promise.all([
    import("./masterApotek.json"),
    import("./master2P.json"),
    import("./masterApotek_MAI.json"),
    import("./master2P_MAI.json"),
    import("./masterProduct.json"),
    import("./masterApotekList_MAI.json"),
    import("./masterApotekList.json"),
  ])
    .then(([mApotek, m2P, mApotekMAI, m2P_MAI, mProduct, mListMAI, mListMBI]) => {
      const masterApotek = ((mApotek as any).default ?? mApotek) as Record<string, string>;
      const master2P = ((m2P as any).default ?? m2P) as Array<{ codeNum?: string; namaApotekMBI?: string; namaMerchant?: string }>;
      const masterApotekMAI = ((mApotekMAI as any).default ?? mApotekMAI) as Record<string, string>;
      const master2P_MAI = ((m2P_MAI as any).default ?? m2P_MAI) as Array<{ namaApotek?: string }>;
      const masterProduct = ((mProduct as any).default ?? mProduct) as unknown[];
      const masterApotekListMAI = ((mListMAI as any).default ?? mListMAI) as unknown[];
      const masterApotekListMBI = ((mListMBI as any).default ?? mListMBI) as unknown[];

      Object.assign(apotekMap, masterApotek);
      Object.assign(apotekMapMAI, masterApotekMAI);
      for (const [k, v] of Object.entries(apotekMap)) {
        normMap[normalize(k)] = v;
      }

      // Enrich MAI apotek mapping & DK/LK lookups
      (masterApotekListMAI as Array<{ namaApotek: string; kategori?: string; dklk?: string }>).forEach((item) => {
        const baseKat = item.kategori || "3P";
        if (item.namaApotek) {
          apotekMapMAI[item.namaApotek.toLowerCase().trim()] = baseKat;
          normMapMAI[normalize(item.namaApotek)] = baseKat;
          if (item.dklk === "DK" || item.dklk === "LK") {
            dklkMapMAI[item.namaApotek.toLowerCase().trim()] = item.dklk;
            normDklkMapMAI[normalize(item.namaApotek)] = item.dklk;
          }
        }
      });

      // Enrich MBI apotek DK/LK lookups from masterApotekList.json
      (masterApotekListMBI as Array<{ namaApotek: string; dklk?: string }>).forEach((item) => {
        if (item.namaApotek && (item.dklk === "DK" || item.dklk === "LK")) {
          dklkMapMBI[item.namaApotek.toLowerCase().trim()] = item.dklk;
          normDklkMapMBI[normalize(item.namaApotek)] = item.dklk;
        }
      });

      for (const [k, v] of Object.entries(masterApotekMAI as Record<string, string>)) {
        const normKey = normalize(k);
        if (!normMapMAI[normKey]) {
          normMapMAI[normKey] = v;
        }
      }

      master2P.forEach((item) => {
        if (item.codeNum) master2PCodeMap.add(item.codeNum);
        if (item.namaApotekMBI) master2PNameSet.add(normalize(item.namaApotekMBI));
        if (item.namaMerchant) master2PNameSet.add(normalize(item.namaMerchant));
      });

      (master2P_MAI as Array<{ namaApotek?: string }>).forEach((item) => {
        if (item.namaApotek) master2PNameSetMAI.add(normalize(item.namaApotek));
      });

      // Master produk bawaan; bila versi database sudah diterapkan lebih dulu, versi itu yang tetap dipakai.
      if (activeProductMasterInfo.version === 0) {
        rebuildProductMaps(masterProduct as MasterProductItem[]);
      }

      // Kosongkan cache hasil hitung yang mungkin dibuat sebelum master siap.
      dklkCache.clear();
      prekOotCache.clear();
      baseProductCategoryCache.clear();
      isOraCache.clear();
      categorizeCache.clear();
      parserMastersLoaded = true;
    })
    .catch((err) => {
      parserMastersPromise = null;
      throw err;
    });
  return parserMastersPromise;
}

// Tidak dimuat otomatis di halaman login: app/page.tsx memanggil ensureParserMastersLoaded() setelah user login,
// dan parseExcelFile() selalu menunggunya sebelum membaca file.

export function parseNumeric(val: unknown): number {
  if (typeof val === "number") return isNaN(val) ? 0 : val;
  if (!val) return 0;
  let s = String(val).trim();
  if (!s || s === "-" || s === "0") return 0;
  const isNegative = /^\(.*\)$/.test(s) || s.startsWith("-");
  s = s.replace(/[()]/g, "");
  s = s.replace(/^(rp|idr|\$)\s*/i, "").trim();

  if (s.includes(".") && s.includes(",")) {
    if (s.indexOf(".") < s.lastIndexOf(",")) {
      // Indonesian/EU: 1.234.567,89
      s = s.replace(/\./g, "").replace(",", ".");
    } else {
      // US: 1,234,567.89
      s = s.replace(/,/g, "");
    }
  } else if (s.includes(",")) {
    if (/,\d{3}$/.test(s) && !/,\d{1,2}$/.test(s)) {
      s = s.replace(/,/g, "");
    } else {
      s = s.replace(",", ".");
    }
  } else if (s.includes(".")) {
    if (/\.\d{3}(\.\d{3})*$/.test(s) || /^\d{1,3}\.\d{3}$/.test(s)) {
      s = s.replace(/\./g, "");
    }
  }

  const n = parseFloat(s.replace(/[^0-9.-]/g, ""));
  if (isNaN(n)) return 0;
  return isNegative ? -Math.abs(n) : n;
}

const dateStrCache = new Map<string | number, string>();

export function normalizeDateStr(v: unknown): string {
  if (!v) return "-";
  if (typeof v === "number" || typeof v === "string") {
    const cached = dateStrCache.get(v);
    if (cached !== undefined) return cached;
  }
  const computeDate = (): string => {
    if (typeof v === "number") {
      const d = new Date(Math.round((v - 25569) * 86400 * 1000));
      if (!isNaN(d.getTime())) {
        const pad = (n: number) => String(n).padStart(2, "0");
        return `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
      }
    }
    const s = String(v).trim();
    if (!s || s === "-" || s === "0") return "-";
    const mIso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (mIso) {
      const pad = (n: number) => String(n).padStart(2, "0");
      return `${pad(Number(mIso[3]))}/${pad(Number(mIso[2]))}/${mIso[1]}`;
    }
    const mSlash = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (mSlash) {
      const pad = (n: number) => String(n).padStart(2, "0");
      return `${pad(Number(mSlash[1]))}/${pad(Number(mSlash[2]))}/${mSlash[3]}`;
    }
    const mDash = s.match(/^(\d{1,2})-(\d{1,2})-(\d{4})/);
    if (mDash) {
      const pad = (n: number) => String(n).padStart(2, "0");
      return `${pad(Number(mDash[1]))}/${pad(Number(mDash[2]))}/${mDash[3]}`;
    }
    const mMon = s.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})/);
    if (mMon) {
      const months: Record<string, string> = {
        jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
        jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12",
        mei: "05", ags: "08", agu: "08", okt: "10", des: "12"
      };
      const pad = (n: number) => String(n).padStart(2, "0");
      const mon = months[mMon[2].toLowerCase()] || "01";
      return `${pad(Number(mMon[1]))}/${mon}/${mMon[3]}`;
    }
    const m2Digit = s.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{2})$/);
    if (m2Digit) {
      const pad = (n: number) => String(n).padStart(2, "0");
      const yr = Number(m2Digit[3]) < 70 ? `20${m2Digit[3]}` : `19${m2Digit[3]}`;
      return `${pad(Number(m2Digit[1]))}/${pad(Number(m2Digit[2]))}/${yr}`;
    }
    return s;
  };
  const res = computeDate();
  if (typeof v === "number" || typeof v === "string") {
    if (dateStrCache.size > 10000) dateStrCache.clear();
    dateStrCache.set(v, res);
  }
  return res;
}

function parseXXCUST(
  data: unknown[][],
  headerIdx: number,
  productOverrides?: Record<string, string>
): FakturRecord[] {
  // 1. Scan top metadata rows (rows 0 to headerIdx) for Entity (e.g. "Entity : MBI LE" or "Entity : MAI LE")
  let fileEntity: "MAI" | "MBI" | null = null;
  for (let r = 0; r < Math.min(headerIdx, 25); r++) {
    const row = data[r];
    if (!row) continue;
    for (const cell of row) {
      const s = String(cell || "").toUpperCase().trim();
      if (s.includes("MAI LE") || s.includes("MAI_LE") || s.includes("MAI BUSINESS UNIT")) {
        fileEntity = "MAI";
        break;
      } else if (s.includes("MBI LE") || s.includes("MBI_LE") || s.includes("MBI BUSINESS UNIT")) {
        fileEntity = "MBI";
        break;
      }
    }
    if (fileEntity) break;
  }

  // Fallback: If not found in metadata title rows, scan rows around header and first data rows
  if (!fileEntity) {
    for (let r = headerIdx; r < Math.min(data.length, headerIdx + 25); r++) {
      const row = data[r];
      if (!row) continue;
      for (const cell of row) {
        const s = String(cell || "").toUpperCase().trim();
        if (s.includes("MAI LE") || s.includes("MAI_LE") || s.includes("MAI BUSINESS UNIT")) {
          fileEntity = "MAI";
          break;
        } else if (s.includes("MBI LE") || s.includes("MBI_LE") || s.includes("MBI BUSINESS UNIT")) {
          fileEntity = "MBI";
          break;
        }
      }
      if (fileEntity) break;
    }
  }

  const header = data[headerIdx] as string[];
  const colMap: Record<string, number> = {};
  header.forEach((h: string, i: number) => {
    if (h) {
      const key = String(h).trim().toLowerCase();
      if (!colMap[key]) colMap[key] = i;
      const cleanKey = key.replace(/[^a-z0-9]/g, "");
      if (!colMap[cleanKey]) colMap[cleanKey] = i;
    }
  });

  const getCol = (...keys: string[]): number | undefined => {
    for (const k of keys) {
      const lk = k.toLowerCase().trim();
      const ck = lk.replace(/[^a-z0-9]/g, "");
      if (colMap[lk] !== undefined) return colMap[lk];
      if (colMap[ck] !== undefined) return colMap[ck];
    }
    // Partial substring match if exact key not found
    for (const k of keys) {
      const lk = k.toLowerCase().trim();
      for (const [colName, idx] of Object.entries(colMap)) {
        if (colName.includes(lk) || lk.includes(colName)) return idx;
      }
    }
    return undefined;
  };

  const idx = {
    entity: getCol("entity", "legal entity", "legal_entity", "le", "nama entity", "company"),
    businessUnit: getCol("business unit", "bu", "operating unit", "ou"),
    jenisTransaksi: getCol("jenis transaksi", "jenis", "transaction type", "trx type", "tipe transaksi", "source"),
    customerName: getCol("nama pelanggan", "customer name", "pelanggan", "customer", "customer / supplier name", "cust name", "nama customer", "nama apotek", "apotek", "ship-to customer", "bill-to customer", "nama pembeli"),
    customerCode: getCol("kode pelanggan", "customer code", "kode cust", "cust code", "customer / supplier number", "cust number", "kode apotek", "kode outlet", "customer no", "cust no"),
    invoiceNumber: getCol(
      "no invoice ar", "ar number", "ar no", "no ar", "invoice number", "no invoice",
      "no faktur", "nomor faktur", "no. faktur", "faktur", "invoice", "inv number",
      "inv no", "no inv", "no. inv", "nomor inv", "trx number", "transaction number",
      "no transaksi", "nomor transaksi", "doc number", "document number", "no dokumen",
      "nomor dokumen", "ar invoice", "no. invoice", "inv"
    ),
    transactionDate: getCol("transaction date", "tanggal transaksi", "tgl transaksi", "tanggal faktur", "tgl faktur", "invoice date", "inv date", "tanggal inv", "tgl inv", "trx date", "tx date"),
    orderDate: getCol("order date", "tanggal order", "date", "accounting date", "tgl order", "tgl so", "tanggal so", "so date", "tanggal pesanan", "tgl pesanan", "tanggal", "tgl"),
    accountingDate: getCol("accounting date", "tanggal akuntansi", "tgl akuntansi"),
    orderNumber: getCol("order number", "order no", "no order", "no so", "so number", "nomor order", "nomor pesanan", "no pesanan", "so no", "order", "sales order", "sales order no", "sales order number", "no sales order", "nomor sales order", "reference", "no ref", "ref no"),
    referenceOrderNumber: getCol("reference order number", "ref order number", "ref order no", "reference order no", "nomor order referensi", "no ref order"),
    itemCode: getCol("item code", "kode barang", "kode produk", "kode item", "item", "item number", "item no", "product code", "part number", "kode obat", "sku", "kode"),
    itemDescription: getCol("item description", "nama barang", "deskripsi barang", "description", "item desc", "nama produk", "deskripsi produk", "item name", "nama item", "nama obat", "deskripsi", "product name"),
    qty: getCol("qty", "quantity", "jumlah", "kuantiti", "qty ordered", "ordered quantity", "shipped quantity", "qty shipped", "banyak", "vol", "volume"),
    uom: getCol("uom", "satuan", "unit", "unit of measure", "kemasan"),
    lotNumber: getCol("lot number", "batch number", "lot", "batch", "no lot", "no batch", "nomor lot", "nomor batch", "no. lot", "no. batch"),
    totalHarga: getCol("total harga", "total amount", "amount", "total", "nilai faktur", "harga total", "net amount", "line amount", "entered amount", "extended amount", "subtotal", "nilai", "grand total", "dpp", "total net"),
    segmentation: getCol("segmentation", "segmen", "segmentasi"),
    kategoriPPIC: getCol("nama kategori product", "kategori product", "kategori produk", "product category", "category"),
    noInvoiceCetakan: getCol("no invoice cetakan", "invoice cetakan", "no. invoice cetakan", "nomor invoice cetakan", "cetakan invoice", "cetakan", "no cetakan", "cetakan faktur", "no faktur cetakan", "nomor cetakan"),
  };

  const records: FakturRecord[] = [];
  let lastOrderNumber = "";
  let lastReferenceOrderNumber = "";
  let lastInvoiceNumber = "";
  let lastCustomerName = "";
  let lastCustomerCode = "";
  let lastOrderDate = "";
  let lastTxDate = "";

  for (let i = headerIdx + 1; i < data.length; i++) {
    const row = data[i];
    if (!row || row.length === 0) continue;

    const val = (cIdx: number | undefined) => (cIdx !== undefined && cIdx >= 0 ? String(row[cIdx] ?? "").trim() : "");
    const rawVal = (cIdx: number | undefined) => (cIdx !== undefined && cIdx >= 0 ? row[cIdx] : undefined);

    const rawOrderNum = val(idx.orderNumber);
    let referenceOrderNumber = idx.referenceOrderNumber !== undefined ? val(idx.referenceOrderNumber) : "";
    let orderNumber = rawOrderNum || referenceOrderNumber;
    let invoiceNumber = val(idx.invoiceNumber);
    const cetakanRaw = val(idx.noInvoiceCetakan);
    let cetakanEntity: "MAI" | "MBI" | null = null;
    let cetakanIsOra: boolean | null = null;
    let cetakanInv: string | null = null;

    const parseCetakan = (str: string) => {
      if (str && str.includes("/")) {
        const parts = str.split("/").map((p) => p.trim());
        // Segmen 1: Gudang / Entity (MBI vs MAI)
        if (parts[0].toUpperCase().includes("MAI")) {
          cetakanEntity = "MAI";
        } else if (parts[0].toUpperCase().includes("MBI")) {
          cetakanEntity = "MBI";
        }
        // Segmen 3: Sumber / Jenis Transaksi (CFO = ORA, DOO = DOO)
        if (parts.length >= 3) {
          const seg3 = parts[2].toUpperCase();
          if (seg3 === "CFO" || seg3 === "ORA") {
            cetakanIsOra = true;
          } else if (seg3 === "DOO") {
            cetakanIsOra = false;
          }
        }
        // Segmen 5: Nomor Faktur Cetakan
        if (parts.length >= 5 && parts[4] && /^\d+$/.test(parts[4])) {
          cetakanInv = parts[4];
        }
      }
    };

    let cetakanCandidate = cetakanRaw;
    if (!cetakanCandidate) {
      for (let c = 0; c < row.length; c++) {
        const cellStr = String(row[c] || "").trim();
        if (/^M[AB]I\/INV\//i.test(cellStr)) {
          cetakanCandidate = cellStr;
          break;
        }
      }
    }

    if (cetakanCandidate) parseCetakan(cetakanCandidate);
    if (!cetakanInv && invoiceNumber && invoiceNumber.includes("/")) {
      parseCetakan(invoiceNumber);
    }

    if ((!invoiceNumber || invoiceNumber === "-" || invoiceNumber.includes("/")) && cetakanInv) {
      invoiceNumber = cetakanInv;
    }

    const itemCode = val(idx.itemCode);
    const itemDescription = val(idx.itemDescription);
    const rawQty = rawVal(idx.qty) ?? val(idx.qty);
    const rawTotal = rawVal(idx.totalHarga) ?? val(idx.totalHarga);
    const hasItemData = Boolean(itemCode || itemDescription || rawQty || rawTotal);

    // Support merged cells / continuation rows where invoiceNumber is not repeated on each sub-item row
    if (!orderNumber && !invoiceNumber) {
      if (hasItemData && (lastInvoiceNumber || lastOrderNumber)) {
        orderNumber = lastOrderNumber;
        invoiceNumber = lastInvoiceNumber;
      } else {
        continue;
      }
    }

    // Fallback: if invoiceNumber is empty but orderNumber exists, use orderNumber
    if (!invoiceNumber && orderNumber) {
      invoiceNumber = orderNumber;
    }

    // Carry-forward orderNumber for multiple items in the same invoice if orderNumber was only specified on first row
    if (!orderNumber && invoiceNumber && invoiceNumber === lastInvoiceNumber && lastOrderNumber && lastOrderNumber !== "-") {
      orderNumber = lastOrderNumber;
    }
    if ((!referenceOrderNumber || referenceOrderNumber === "-") && invoiceNumber && invoiceNumber === lastInvoiceNumber && lastReferenceOrderNumber && lastReferenceOrderNumber !== "-") {
      referenceOrderNumber = lastReferenceOrderNumber;
    }

    if (!orderNumber && invoiceNumber) {
      orderNumber = "-";
    }

    let customerName = val(idx.customerName);
    let customerCode = val(idx.customerCode);
    if (!customerName && lastCustomerName && invoiceNumber === lastInvoiceNumber) {
      customerName = lastCustomerName;
      customerCode = lastCustomerCode;
    }

    const rawEntity = (val(idx.entity) || val(idx.businessUnit) || fileEntity || "").toUpperCase();
    let rowEntity: "MAI" | "MBI" = cetakanEntity || "MBI";
    if (!cetakanEntity) {
      if (rawEntity.includes("MAI") || rawEntity.includes("ALKESINDO")) {
        rowEntity = "MAI";
      } else if (rawEntity.includes("MBI") || rawEntity.includes("INVESTAMA")) {
        rowEntity = "MBI";
      }
    }

    const rawJenisCol = val(idx.jenisTransaksi).toUpperCase().trim();
    const isOra =
      cetakanIsOra !== null
        ? cetakanIsOra
        : (rawJenisCol === "ORA" ||
          rawJenisCol.includes("ORA_") ||
          isOraCustomer(customerName) ||
          isOraCustomer(customerCode) ||
          customerCode === "CA-900001");
    const jenisTransaksi: "ORA" | "DOO" = isOra ? "ORA" : "DOO";
    const kategori = categorize(jenisTransaksi, customerName, jenisTransaksi, undefined, undefined, rowEntity);

    const cleanInv = invoiceNumber.replace(/-1P$/i, "");
    const baseKey = isOra ? `${cleanInv}-1P` : cleanInv;
    const invoiceKey = rowEntity === "MAI" ? `MAI-${baseKey}` : baseKey;

    let orderDate = normalizeDateStr(rawVal(idx.orderDate) ?? val(idx.orderDate));
    let txDate = idx.transactionDate !== undefined ? normalizeDateStr(rawVal(idx.transactionDate) ?? val(idx.transactionDate)) : undefined;
    if ((!orderDate || orderDate === "-") && lastOrderDate && invoiceNumber === lastInvoiceNumber) {
      orderDate = lastOrderDate;
    }
    if ((!txDate || txDate === "-") && lastTxDate && invoiceNumber === lastInvoiceNumber) {
      txDate = lastTxDate;
    }

    // Cache last valid headers for subsequent line items
    if (orderNumber && orderNumber !== "-") {
      lastOrderNumber = orderNumber;
    }
    if (referenceOrderNumber && referenceOrderNumber !== "-") {
      lastReferenceOrderNumber = referenceOrderNumber;
    } else if (invoiceNumber !== lastInvoiceNumber) {
      lastReferenceOrderNumber = "";
    }
    lastInvoiceNumber = invoiceNumber;
    lastCustomerName = customerName;
    lastCustomerCode = customerCode;
    lastOrderDate = orderDate;
    lastTxDate = txDate || orderDate;

    const rawSeg = val(idx.segmentation).toUpperCase();
    const rawPPIC = val(idx.kategoriPPIC).toUpperCase();
    let kategoriProduk = getProductCategory(itemCode, itemDescription, productOverrides) || undefined;

    // Official Oracle PPIC Category Mapping
    if (rawPPIC.includes("CCP") || rawSeg.includes("CCP")) {
      kategoriProduk = "CCP";
    } else if (rawSeg.includes("ALAT KESEHATAN") || rawSeg.includes("MEDIS HABIS PAKAI")) {
      kategoriProduk = "ALKES";
    } else if (
      rawSeg.includes("OBAT") ||
      rawSeg.includes("HERBAL") ||
      rawSeg.includes("VITAMIN") ||
      rawSeg.includes("SUPLEMEN") ||
      rawSeg.includes("KONSUMEN")
    ) {
      if (kategoriProduk !== "PREKURSOR" && kategoriProduk !== "OOT") {
        kategoriProduk = "FARMA";
      }
    }

    const klasifikasiObat =
      kategoriProduk === "PREKURSOR"
        ? "Prekursor"
        : kategoriProduk === "OOT"
        ? "OOT"
        : getPrekursorOOTClassification(itemDescription, itemCode) || undefined;

    const parsedQty = parseNumeric(rawVal(idx.qty) ?? val(idx.qty));
    const parsedTotal = parseNumeric(rawVal(idx.totalHarga) ?? val(idx.totalHarga));

    records.push({
      orderDate: orderDate || "-",
      transactionDate: txDate,
      orderNumber: orderNumber || "-",
      ...(referenceOrderNumber && referenceOrderNumber !== "-" && referenceOrderNumber !== orderNumber ? { referenceOrderNumber } : {}),
      invoiceNumber: invoiceNumber || "-",
      invoiceKey,
      jenisTransaksi,
      customerName: customerName || "-",
      itemCode: itemCode || "-",
      itemDescription: itemDescription || "-",
      qty: parsedQty || (rawVal(idx.qty) as number | string) || 0,
      uom: val(idx.uom) || "-",
      lotNumber: val(idx.lotNumber) || "-",
      totalHarga: parsedTotal,
      kategori,
      dklk: getDkLk(customerName, rowEntity),
      kategoriProduk,
      klasifikasiObat,
      entity: rowEntity,
      noInvoiceCetakan: cetakanCandidate || cetakanRaw || undefined,
      isDoubleInv: false,
      sourceFile: "XXCUST",
      rowIndex: i,
    });
  }

  if (records.length === 0) {
    throw new Error("⚠️ File Ditolak: File tidak memiliki baris data transaksi yang valid.");
  }

  // Strict Validation: File MUST contain Entity (MBI LE or MAI LE or No Invoice Cetakan)
  const hasRecognizedEntity = fileEntity !== null || (idx.entity !== undefined) || (idx.businessUnit !== undefined) || (idx.noInvoiceCetakan !== undefined);
  if (!hasRecognizedEntity) {
    throw new Error("⚠️ File Ditolak: Hanya file XXCUST resmi yang memiliki kolom Entity (MBI LE / MAI LE) yang diizinkan untuk diupload.");
  }

  detectDoubleInvoices(records);
  return records;
}

function parseHTMLTable(html: string): FakturRecord[] {
  const htmlUpper = html.toUpperCase();
  let htmlEntity: "MAI" | "MBI" = "MBI";
  if (htmlUpper.includes("MAI LE") || htmlUpper.includes("MAI_LE") || htmlUpper.includes("MAI BUSINESS UNIT")) {
    htmlEntity = "MAI";
  } else if (htmlUpper.includes("MBI LE") || htmlUpper.includes("MBI_LE") || htmlUpper.includes("MBI BUSINESS UNIT")) {
    htmlEntity = "MBI";
  }

  const trRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  const cellRegex = /<(?:td|th)[^>]*>([\s\S]*?)<\/(?:td|th)>/gi;
  const stripHtml = (s: string) =>
    s
      .replace(/<[^>]*>/g, "")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&#39;/g, "'")
      .replace(/&quot;/gi, '"')
      .trim();

  let headerCells: string[] = [];
  let trMatch: RegExpExecArray | null;
  const rawRows: string[][] = [];

  while ((trMatch = trRegex.exec(html)) !== null) {
    const rowContent = trMatch[1];
    const cells: string[] = [];
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRegex.exec(rowContent)) !== null) {
      cells.push(stripHtml(cellMatch[1]));
    }
    if (cells.length > 0) rawRows.push(cells);
  }

  // Support XML Spreadsheet 2003 (<Row> ... <Cell> ... <Data>)
  if (rawRows.length === 0) {
    const rowRegex = /<Row[^>]*>([\s\S]*?)<\/Row>/gi;
    const dataCellRegex = /<(?:Cell|Data)[^>]*>([\s\S]*?)<\/(?:Cell|Data)>/gi;
    let rMatch: RegExpExecArray | null;
    while ((rMatch = rowRegex.exec(html)) !== null) {
      const rowContent = rMatch[1];
      const cells: string[] = [];
      let cMatch: RegExpExecArray | null;
      while ((cMatch = dataCellRegex.exec(rowContent)) !== null) {
        cells.push(stripHtml(cMatch[1]));
      }
      if (cells.length > 0) rawRows.push(cells);
    }
  }

  // Support unclosed <tr> tags (split by <tr)
  if (rawRows.length === 0 && (html.includes("<tr") || html.includes("<TR"))) {
    const parts = html.split(/<tr[^>]*>/i);
    for (let p = 1; p < parts.length; p++) {
      const chunk = parts[p].split(/<\/tr>/i)[0];
      const cells: string[] = [];
      let cellMatch: RegExpExecArray | null;
      while ((cellMatch = cellRegex.exec(chunk)) !== null) {
        cells.push(stripHtml(cellMatch[1]));
      }
      if (cells.length > 0) rawRows.push(cells);
    }
  }

  let dataStartIdx = 0;
  for (let i = 0; i < rawRows.length; i++) {
    const texts = rawRows[i];
    if (texts.some((t) => {
      const s = t.toLowerCase();
      return (
        s.includes("reference") ||
        s.includes("transaction number") ||
        s.includes("order number") ||
        s.includes("no invoice") ||
        s.includes("no faktur") ||
        s.includes("entered amount")
      );
    })) {
      headerCells = texts;
      dataStartIdx = i + 1;
      break;
    }
  }

  if (!headerCells.length && rawRows.length > 0) {
    headerCells = rawRows[0];
    dataStartIdx = 1;
  }

  if (!headerCells.length) return [];

  const colMap: Record<string, number> = {};
  headerCells.forEach((h, i) => {
    const s = h.toLowerCase().trim();
    if (s.includes("transaction date") || s.includes("tanggal transaksi") || s.includes("tanggal faktur")) {
      if (colMap["txDate"] === undefined) colMap["txDate"] = i;
    }
    if (s.includes("accounting date") || s.includes("order date") || s.includes("tanggal order") || s === "date" || s === "tanggal") {
      if (colMap["date"] === undefined) colMap["date"] = i;
    }
    if (s.includes("reference") || s.includes("order number") || s.includes("no order") || s.includes("no so") || s.includes("so number") || s.includes("sales order")) {
      if (colMap["so"] === undefined) colMap["so"] = i;
    }
    if (s.includes("transaction number") || s.includes("invoice number") || s.includes("no invoice") || s.includes("no faktur") || s.includes("nomor faktur") || s.includes("ar number") || s.includes("no inv") || s === "faktur" || s === "invoice") {
      if (colMap["inv"] === undefined) colMap["inv"] = i;
    }
    if (s.includes("ship-to customer") || s.includes("customer name") || s.includes("nama pelanggan") || s.includes("pelanggan") || s.includes("customer")) {
      if (colMap["customer"] === undefined) colMap["customer"] = i;
    }
    if (s.includes("bill-to customer") || s.includes("bill to")) {
      if (colMap["billTo"] === undefined) colMap["billTo"] = i;
    }
    if (s.includes("ship-to site")) colMap["shipSite"] = i;
    if (s.includes("bill-to customer site") || s.includes("bill-to site")) colMap["billSite"] = i;
    if (s.includes("transaction source") || s.includes("source") || s.includes("jenis")) colMap["source"] = i;
    if (s.includes("entered amount") || s.includes("total amount") || s.includes("amount") || s.includes("total") || s.includes("total harga") || s.includes("nilai faktur")) {
      if (colMap["amount"] === undefined) colMap["amount"] = i;
    }
  });

  const records: FakturRecord[] = [];
  for (let i = dataStartIdx; i < rawRows.length; i++) {
    const texts = rawRows[i];
    if (!texts || texts.length < 2) continue;
    if (texts[0] === "Context Value") continue;

    const soVal = (colMap["so"] !== undefined ? texts[colMap["so"]] : texts[1]) || "";
    const invVal = (colMap["inv"] !== undefined ? texts[colMap["inv"]] : texts[2]) || "";
    if (!soVal && !invVal) continue;

    const customerName = (colMap["customer"] !== undefined && texts[colMap["customer"]])
      ? texts[colMap["customer"]]
      : (colMap["billTo"] !== undefined && texts[colMap["billTo"]])
      ? texts[colMap["billTo"]]
      : "";
    const rawSource = String((colMap["source"] !== undefined ? texts[colMap["source"]] : "") || "").trim().toUpperCase();
    const isOra = rawSource.includes("ORA_") || isOraCustomer(customerName);
    const jenisTransaksi: "ORA" | "DOO" = isOra ? "ORA" : "DOO";

    const shipSite = colMap["shipSite"] !== undefined ? texts[colMap["shipSite"]] : "";
    const billSite = colMap["billSite"] !== undefined ? texts[colMap["billSite"]] : "";

    const kategori = isOra ? "1P" : categorize(jenisTransaksi, customerName, jenisTransaksi, shipSite, billSite, htmlEntity);
    const finalInv = invVal || soVal;
    const cleanInv = finalInv.replace(/-1P$/i, "");
    const baseKey = isOra ? `${cleanInv}-1P` : cleanInv;
    const invoiceKey = htmlEntity === "MAI" ? `MAI-${baseKey}` : baseKey;
    const finalSO = soVal || "-";
    const txVal = colMap["txDate"] !== undefined ? texts[colMap["txDate"]] : undefined;
    const rawAmt = colMap["amount"] !== undefined ? texts[colMap["amount"]] : texts[11];
    const totalHarga = parseNumeric(rawAmt);

    records.push({
      orderDate: normalizeDateStr(texts[colMap["date"] ?? 0] || ""),
      transactionDate: txVal ? normalizeDateStr(txVal) : undefined,
      orderNumber: finalSO,
      invoiceNumber: finalInv,
      invoiceKey,
      jenisTransaksi,
      customerName,
      itemCode: "-",
      itemDescription: "-",
      qty: 1,
      uom: "-",
      lotNumber: "-",
      totalHarga,
      kategori,
      dklk: getDkLk(customerName, htmlEntity),
      entity: htmlEntity,
      isDoubleInv: false,
      sourceFile: "EXPORT",
      rowIndex: i,
    });
  }

  detectDoubleInvoices(records);
  return records;
}

function parseExportArray(data: unknown[][], headerIdx: number): FakturRecord[] {
  let fileEntity: "MAI" | "MBI" = "MBI";
  for (let r = 0; r < Math.min(data.length, 30); r++) {
    const row = data[r];
    if (!row) continue;
    for (const cell of row) {
      const s = String(cell || "").toUpperCase().trim();
      if (s.includes("MAI LE") || s.includes("MAI_LE") || s.includes("MAI BUSINESS UNIT")) {
        fileEntity = "MAI";
        break;
      } else if (s.includes("MBI LE") || s.includes("MBI_LE") || s.includes("MBI BUSINESS UNIT")) {
        fileEntity = "MBI";
        break;
      }
    }
    if (fileEntity === "MAI") break;
  }

  const header = data[headerIdx] as string[];
  const colMap: Record<string, number> = {};
  header.forEach((h, i) => {
    if (!h) return;
    const s = String(h || "").toLowerCase().trim();
    if (s.includes("transaction date") || s.includes("tanggal transaksi") || s.includes("tanggal faktur")) {
      if (colMap["txDate"] === undefined) colMap["txDate"] = i;
    }
    if (s.includes("accounting date") || s.includes("order date") || s.includes("tanggal order") || s === "date" || s === "tanggal") {
      if (colMap["date"] === undefined) colMap["date"] = i;
    }
    if (s.includes("reference") || s.includes("order number") || s.includes("no order") || s.includes("no so") || s.includes("so number") || s.includes("sales order")) {
      if (colMap["so"] === undefined) colMap["so"] = i;
    }
    if (s.includes("transaction number") || s.includes("invoice number") || s.includes("no invoice") || s.includes("no faktur") || s.includes("nomor faktur") || s.includes("ar number") || s.includes("no inv") || s === "faktur" || s === "invoice") {
      if (colMap["inv"] === undefined) colMap["inv"] = i;
    }
    if (s.includes("ship-to customer") || s.includes("customer name") || s.includes("nama pelanggan") || s.includes("pelanggan") || s.includes("customer")) {
      if (colMap["customer"] === undefined) colMap["customer"] = i;
    }
    if (s.includes("bill-to customer") || s.includes("bill to")) {
      if (colMap["billTo"] === undefined) colMap["billTo"] = i;
    }
    if (s.includes("ship-to site")) colMap["shipSite"] = i;
    if (s.includes("bill-to customer site") || s.includes("bill-to site")) colMap["billSite"] = i;
    if (s.includes("transaction source") || s.includes("source") || s.includes("jenis")) colMap["source"] = i;
    if (s.includes("entered amount") || s.includes("total amount") || s.includes("amount") || s.includes("total") || s.includes("total harga") || s.includes("nilai faktur")) {
      if (colMap["amount"] === undefined) colMap["amount"] = i;
    }
  });

  const records: FakturRecord[] = [];
  for (let i = headerIdx + 1; i < data.length; i++) {
    const row = data[i];
    if (!row || row.length < 2) continue;

    const soVal = String((colMap["so"] !== undefined ? row[colMap["so"]] : row[1]) ?? "").trim();
    const invVal = String((colMap["inv"] !== undefined ? row[colMap["inv"]] : row[2]) ?? "").trim();
    if (!soVal && !invVal) continue;
    if (soVal.toLowerCase() === "reference" || invVal.toLowerCase().includes("transaction number")) continue;

    const customerName = String(
      (colMap["customer"] !== undefined && row[colMap["customer"]] ? row[colMap["customer"]] : "") ||
      (colMap["billTo"] !== undefined && row[colMap["billTo"]] ? row[colMap["billTo"]] : "") ||
      row[3] || ""
    ).trim();

    const rawSource = String((colMap["source"] !== undefined ? row[colMap["source"]] : row[4]) || "").trim().toUpperCase();
    const isOra = rawSource.includes("ORA_") || isOraCustomer(customerName);
    const jenisTransaksi: "ORA" | "DOO" = isOra ? "ORA" : "DOO";

    const shipSite = String((colMap["shipSite"] !== undefined ? row[colMap["shipSite"]] : "") || "");
    const billSite = String((colMap["billSite"] !== undefined ? row[colMap["billSite"]] : "") || "");

    const kategori = isOra ? "1P" : categorize(jenisTransaksi, customerName, jenisTransaksi, shipSite, billSite, fileEntity);
    const finalInv = invVal || soVal;
    const cleanInv = finalInv.replace(/-1P$/i, "");
    const baseKey = isOra ? `${cleanInv}-1P` : cleanInv;
    const invoiceKey = fileEntity === "MAI" ? `MAI-${baseKey}` : baseKey;
    const rawAmount = colMap["amount"] !== undefined ? row[colMap["amount"]] : row[11];
    const totalHarga = parseNumeric(rawAmount);
    const finalSO = soVal || "-";
    const txVal = colMap["txDate"] !== undefined ? row[colMap["txDate"]] : undefined;

    records.push({
      orderDate: normalizeDateStr(row[colMap["date"] ?? 0]),
      transactionDate: txVal ? normalizeDateStr(txVal) : undefined,
      orderNumber: finalSO,
      invoiceNumber: finalInv,
      invoiceKey,
      jenisTransaksi,
      customerName,
      itemCode: "-",
      itemDescription: "-",
      qty: 1,
      uom: "-",
      lotNumber: "-",
      totalHarga,
      kategori,
      dklk: getDkLk(customerName, fileEntity),
      entity: fileEntity,
      isDoubleInv: false,
      sourceFile: "EXPORT",
      rowIndex: i,
    });
  }

  detectDoubleInvoices(records);
  return records;
}

export async function parseExcelFile(
  file: File,
  productOverrides?: Record<string, string>
): Promise<FakturRecord[]> {
  // Data master wajib siap sebelum membaca file (Full-Read & Zero-Assumption Mandate).
  await ensureParserMastersLoaded();
  await waitForProductMasterSync();
  // Prevent browser crash / OOM on massive multi-month Oracle files (> 30 MB)
  if (file.size > 30 * 1024 * 1024) {
    throw new Error(
      `⚠️ File Terlalu Besar (${(file.size / (1024 * 1024)).toFixed(1)} MB): Rentang tanggal export dari Oracle terlalu panjang (misal: ditarik dari September s/d November). Harap filter rentang tanggal di Oracle untuk 1-3 hari terakhir saja (contoh: 08-Nov-2026 s/d 10-Nov-2026) agar ukuran file normal (~1-2 MB) dan bisa langsung selesai diproses dalam 2 detik.`
    );
  }

  const buffer = await file.arrayBuffer();

  // 1. Try HTML format for Oracle .xls exports
  const headerSample = new TextDecoder().decode(buffer.slice(0, 4096)).toLowerCase();
  const isLikelyHtmlOrXml =
    headerSample.includes("<table") ||
    headerSample.includes("<tr") ||
    headerSample.includes("<html") ||
    headerSample.includes("<!doctype") ||
    headerSample.includes("xmlns:") ||
    headerSample.includes("<?xml");

  if (isLikelyHtmlOrXml) {
    try {
      const fullText = new TextDecoder().decode(buffer);
      const parsedHtml = parseHTMLTable(fullText);
      if (parsedHtml && parsedHtml.length > 0) {
        return parsedHtml;
      }
    } catch (htmlErr) {
      console.warn("[parseExcelFile] parseHTMLTable fallback to SheetJS XLSX engine:", htmlErr);
    }
  }

  // 2. Binary Excel format (.xlsx / .xls / XML Spreadsheet via SheetJS)
  try {
    const wb = XLSX.read(buffer, {
      type: "array",
      dense: true,
      cellFormula: false,
      cellHTML: false,
      cellText: false,
      cellStyles: false,
    });
    // Prioritize tab "Rekap Lengkap" if present in the workbook (Order Proses GSheet requirement)
    const sheetNames = wb.SheetNames;
    // Order sheets to check: prioritized first, then all others
    const prioritizedSheetNames = [
      ...sheetNames.filter((s) => {
        const l = s.toLowerCase();
        return l.includes("rekap") || l.includes("xxcust") || l.includes("gross") || l.includes("profit") || l.includes("data");
      }),
      ...sheetNames.filter((s) => {
        const l = s.toLowerCase();
        return !l.includes("rekap") && !l.includes("xxcust") && !l.includes("gross") && !l.includes("profit") && !l.includes("data");
      }),
    ];

    const allRecords: FakturRecord[] = [];
    const processedSheets = new Set<string>();

    // Find sheets and robust header rows that contain actual transactions (read all sheets completely!)
    for (const sheetName of prioritizedSheetNames) {
      if (processedSheets.has(sheetName)) continue;
      processedSheets.add(sheetName);
      const ws = wb.Sheets[sheetName];
      if (!ws) continue;
      const data = (ws["!data"]
        ? (ws["!data"] as Array<Array<{ v: unknown } | undefined>>).map((row) =>
            row ? row.map((c) => (c ? c.v : undefined)) : []
          )
        : XLSX.utils.sheet_to_json(ws, { header: 1, raw: true })) as unknown[][];

      if (!data || data.length < 2) continue;

      // Find robust table header: At least 2 columns indicating a real data table
      // (prevents mistakenly matching top metadata title rows like "Entity : MBI LE")
      let headerIdx = data.findIndex((row) => {
        if (!row || row.length < 2) return false;
        let score = 0;
        for (const cell of row) {
          const s = String(cell || "").toLowerCase().trim();
          if (
            s.includes("no invoice") ||
            s.includes("ar number") ||
            s.includes("no faktur") ||
            s.includes("nomor faktur") ||
            s.includes("invoice number") ||
            s.includes("order number") ||
            s.includes("no so") ||
            s.includes("no order") ||
            s.includes("so number")
          ) {
            score += 2;
          } else if (
            s.includes("nama pelanggan") ||
            s.includes("customer name") ||
            s.includes("nama barang") ||
            s.includes("item description") ||
            s.includes("kode barang") ||
            s.includes("item code") ||
            s.includes("total harga") ||
            s.includes("total amount") ||
            s.includes("jenis transaksi")
          ) {
            score += 1;
          }
        }
        return score >= 2;
      });

      // Fallback: search for explicit invoice or order header
      if (headerIdx === -1) {
        headerIdx = data.findIndex(
          (row) =>
            row &&
            row.some((cell) => {
              const s = String(cell || "").toLowerCase().trim();
              return (
                s.includes("no invoice cetakan") ||
                s.includes("invoice cetakan") ||
                s.includes("no invoice ar") ||
                s.includes("no invoice") ||
                s.includes("ar number") ||
                s.includes("order number") ||
                s.includes("no faktur") ||
                s.includes("nomor faktur") ||
                s.includes("invoice number")
              );
            })
        );
      }

      if (headerIdx !== -1) {
        try {
          const parsed = parseXXCUST(data, headerIdx, productOverrides);
          if (parsed && parsed.length > 0) {
            allRecords.push(...parsed);
          }
        } catch (parseErr: any) {
          if (parseErr && parseErr.message && parseErr.message.includes("File Ditolak: Anda sedang membuka Gudang")) {
            throw parseErr;
          }
          // Try parseExportArray fallback if it is an Export Oracle table
          try {
            const expParsed = parseExportArray(data, headerIdx);
            if (expParsed && expParsed.length > 0) {
              allRecords.push(...expParsed);
            }
          } catch {}
        }
      } else {
        // Fallback: try parseExportArray with row 0 as header
        try {
          const expParsed = parseExportArray(data, 0);
          if (expParsed && expParsed.length > 0) {
            allRecords.push(...expParsed);
          }
        } catch {}
      }
    }

    if (allRecords.length > 0) {
      detectDoubleInvoices(allRecords);
      return allRecords;
    }

    throw new Error("⚠️ File Ditolak: Hanya file XXCUST resmi yang memiliki kolom Entity (MBI LE / MAI LE) yang diizinkan untuk diupload.");
  } catch (err: any) {
    if (err && err.message) {
      if (err.message.includes("File Ditolak") || err.message.includes("File Terlalu Besar")) {
        throw err;
      }
      throw new Error(`⚠️ Gagal Membaca File: ${err.message}`);
    }
    throw new Error("⚠️ File Ditolak: Hanya file XXCUST resmi yang memiliki kolom Entity (MBI LE / MAI LE) yang diizinkan untuk diupload.");
  }
}
