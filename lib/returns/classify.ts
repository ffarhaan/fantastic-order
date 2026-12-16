import type { ShipmentReturnRecord, FakturRecord } from "@/lib/types";

export type ReturnReasonCategory = "operational" | "ed" | "damage";

// Kata utuh saja: "ed" tidak boleh cocok di tengah kata (mis. "tertinggal", "seed", "packed").
const ED_PATTERN = /\b(ed|expire[ds]?|expiry|kadaluarsa|kadaluwarsa|kedaluwarsa)\b/i;
// Kata kerusakan cukup panjang sehingga pencocokan substring tetap aman
// (mis. "kerusakan" -> "rusak", "terkontaminasi" -> "kontaminasi").
const DAMAGE_WORDS = ["damage", "rusak", "bocor", "penyok", "pecah", "seal", "kontaminasi"];

/**
 * Mengklasifikasikan alasan shipment return ke dalam 3 kelompok utama:
 * 1. "operational": Kesalahan fisik/picking/packing/pengiriman gudang (salah, kurang, lebih, tertinggal, salah SKU, dll)
 * 2. "ed": Masalah Expired Date / Kadaluarsa (ED < 1 tahun, kadaluarsa pabrik)
 * 3. "damage": Masalah kerusakan fisik produk/kemasan (damage, pecah, penyok, bocor, rusak, seal, kontaminasi)
 */
export function classifyReasonCategory(reason?: string | null): ReturnReasonCategory {
  // Underscore diperlakukan sebagai pemisah kata (mis. "ED_DEKAT").
  const r = (reason || "").replace(/_+/g, " ").trim().toLowerCase();
  if (!r) return "operational";
  if (ED_PATTERN.test(r)) return "ed";
  if (DAMAGE_WORDS.some((w) => r.includes(w))) return "damage";
  return "operational";
}

/** Aturan reject yang sama dengan yang dipakai di seluruh modul Shipment Error. */
export function isRejectedReturn(r: Pick<ShipmentReturnRecord, "confirm" | "status">): boolean {
  const conf = (r.confirm || "").toLowerCase();
  const stat = (r.status || "").toLowerCase();
  return conf.includes("reject") || conf.includes("tolak") || stat.includes("reject");
}

/**
 * Kasus yang dihitung di kartu "Approve only": bukan reject DAN kolom konfirmasi kosong atau "Approve".
 * Sama persis dengan hitungan server (maiApproved / mbiApproved di /api/tidb?action=returns).
 * Kasus berkonfirmasi lain (mis. "Pending") tidak ikut dihitung.
 */
export function isApprovedReturn(r: Pick<ShipmentReturnRecord, "confirm" | "status">): boolean {
  if (isRejectedReturn(r)) return false;
  const conf = (r.confirm || "").trim().toLowerCase();
  return conf === "" || conf === "approve";
}

/** PBF kasus shipment error: "MAI" bila kolom pbf menyebut MAI, selain itu "MBI". */
export function getReturnPbf(r: Pick<ShipmentReturnRecord, "pbf">): "MAI" | "MBI" {
  return String(r.pbf || "MBI").toUpperCase().includes("MAI") ? "MAI" : "MBI";
}

/**
 * Gudang sebuah faktur. Sumber kebenaran: field `entity` ("MAI" | "MBI"),
 * dengan cadangan prefix kunci faktur MAI (`MAI-...`) atau No Invoice Cetakan (`MAI/...`).
 */
export function getRecordWarehouse(rec: FakturRecord | Record<string, unknown>): "MAI" | "MBI" {
  const anyRec = rec as Record<string, unknown>;
  const entity = String(anyRec.entity || "").toUpperCase();
  if (entity === "MAI") return "MAI";
  if (entity === "MBI") return "MBI";
  const key = String(anyRec.invoiceKey || anyRec.key || "").toUpperCase();
  if (key.startsWith("MAI-")) return "MAI";
  const cetakan = String(anyRec.noInvoiceCetakan || "").toUpperCase();
  if (cetakan.startsWith("MAI/")) return "MAI";
  return "MBI";
}

/** Identitas unik faktur untuk menghitung jumlah faktur (penyebut error rate). */
export function getRecordInvoiceId(rec: FakturRecord | Record<string, unknown>): string {
  const anyRec = rec as Record<string, unknown>;
  return String(anyRec.invoiceKey || anyRec.key || anyRec.invoiceNumber || anyRec.no_faktur || anyRec.id || "").trim();
}

/** Jenis kesalahan fisik dari teks alasan (untuk grafik "Tren jenis kesalahan fisik"). */
export type PhysicalErrorType = "salah" | "kurang" | "tidak_ada" | "lebih";

export function classifyPhysicalError(reason?: string | null): PhysicalErrorType | null {
  const r = (reason || "").toLowerCase().replace(/\s+/g, " ");
  if (!r.includes("fisik")) return null;
  if (/\btidak ada\b|\btdk ada\b|\bgak ada\b/.test(r)) return "tidak_ada";
  if (/\bkurang\b/.test(r)) return "kurang";
  if (/\blebih\b/.test(r)) return "lebih";
  if (/\bsalah\b/.test(r)) return "salah";
  return null;
}
