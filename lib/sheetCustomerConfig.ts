// Konfigurasi bersama (server + browser) untuk cermin Google Sheet "DATA CUSTOMER MAI & MBI".
// Setiap tab di halaman Master Customer = cerminan 1 tab di sheet.
//
// KEPATUHAN ISBP (data pribadi): aplikasi HANYA menyimpan, mengirim ke laptop, menampilkan,
// mencari, dan mengekspor 14 kolom di DISPLAY_COLUMNS. NIK, NPWP, KTP, nama/alamat pemilik
// NPWP, dll. tidak pernah keluar dari Google Sheet ke laptop pengguna.

export type SheetTabId = "MASTER" | "MBI" | "MAI" | "HDP";

export const DISPLAY_COLUMNS = [
  "NO ID MAI",
  "NO ID MBI",
  "NO ID ORACLE",
  "NAMA APOTEK/RS/PBF/KLINIK",
  "STATUS MERCHANT MAI",
  "STATUS MERCHANT MBI",
  "NO TELEPON",
  "ALAMAT EMAIL",
  "ALAMAT DEFAULT",
  "NO SIA",
  "EXP SIA",
  "NO SIPA",
  "EXP SIPA",
  "STATUS DATA",
] as const;
export type DisplayColumn = (typeof DISPLAY_COLUMNS)[number];

export interface SheetTabConfig {
  id: SheetTabId;
  sheetName: string;
  label: string;
  editableInApp: boolean;
  // Kolom tampilan -> nama kolom asli di sheet (null = tab ini tidak punya kolom tersebut).
  columnMap: Record<DisplayColumn, string | null>;
  // Kolom kunci baris (nama kolom TAMPILAN), urutan sama dengan keyFor_() di script.
  keyColumns: DisplayColumn[];
  statusColumn: DisplayColumn;
  accent: "indigo" | "blue" | "rose" | "teal";
}

const NAMA = "NAMA APOTEK/RS/PBF/KLINIK";

export const SHEET_TABS: SheetTabConfig[] = [
  {
    id: "MASTER",
    sheetName: "MASTER DATA CUSTOMER MAI & MBI",
    label: "MASTER DATA CUSTOMER MAI & MBI",
    editableInApp: true,
    columnMap: {
      "NO ID MAI": "NO ID MAI",
      "NO ID MBI": "NO ID MBI",
      "NO ID ORACLE": "NO ID ORACLE",
      "NAMA APOTEK/RS/PBF/KLINIK": NAMA,
      "STATUS MERCHANT MAI": "STATUS MERCHANT MAI",
      "STATUS MERCHANT MBI": "STATUS MERCHANT MBI",
      "NO TELEPON": "NO TELEPON",
      "ALAMAT EMAIL": "ALAMAT EMAIL",
      "ALAMAT DEFAULT": "ALAMAT DEFAULT",
      "NO SIA": "NO SIA",
      "EXP SIA": "EXP SIA",
      "NO SIPA": "NO SIPA",
      "EXP SIPA": "EXP SIPA",
      "STATUS DATA": "STATUS DATA",
    },
    keyColumns: ["NO ID MAI", "NO ID MBI", "NO ID ORACLE"],
    statusColumn: "STATUS MERCHANT MAI",
    accent: "indigo",
  },
  {
    id: "MBI",
    sheetName: "DATA CUSTOMER MBI",
    label: "DATA CUSTOMER MBI",
    editableInApp: true,
    columnMap: {
      "NO ID MAI": null,
      "NO ID MBI": "CUSTOMER ID",
      "NO ID ORACLE": "CUSTOMER ID ORACLE",
      "NAMA APOTEK/RS/PBF/KLINIK": NAMA,
      "STATUS MERCHANT MAI": null,
      "STATUS MERCHANT MBI": "STATUS MERCHANT",
      "NO TELEPON": "NO TELF APJ",
      "ALAMAT EMAIL": "Alamat email",
      "ALAMAT DEFAULT": "Default Billing Address",
      "NO SIA": "IZIN APOTEK/KLINIK/PBF/RS NUMBER",
      "EXP SIA": "SIA EXPIRED DATE",
      "NO SIPA": "SIPA NUMBER",
      "EXP SIPA": "SIPA EXPIRED DATE",
      "STATUS DATA": "REMARKS DOKUMEN",
    },
    keyColumns: ["NO ID MBI"],
    statusColumn: "STATUS MERCHANT MBI",
    accent: "blue",
  },
  {
    id: "MAI",
    sheetName: "DATA CUSTOMER MAI",
    label: "DATA CUSTOMER MAI",
    editableInApp: true,
    columnMap: {
      "NO ID MAI": "ID Pelanggan",
      "NO ID MBI": null,
      "NO ID ORACLE": "CUSTOMER ID ORACLE",
      "NAMA APOTEK/RS/PBF/KLINIK": NAMA,
      "STATUS MERCHANT MAI": "STATUS MERCHANT",
      "STATUS MERCHANT MBI": null,
      "NO TELEPON": "PHONE NUMBER",
      "ALAMAT EMAIL": "Alamat email",
      "ALAMAT DEFAULT": "Default Billing Address",
      "NO SIA": "IZIN APOTEK/KLINIK/PBF/RS",
      "EXP SIA": "SIA EXPIRED DATE",
      "NO SIPA": "SIPA NUMBER",
      "EXP SIPA": "SIPA EXPIRED DATE",
      "STATUS DATA": "REMARKS DOKUMEN",
    },
    keyColumns: ["NO ID MAI"],
    statusColumn: "STATUS MERCHANT MAI",
    accent: "rose",
  },
  {
    id: "HDP",
    sheetName: "MASTER HDP",
    label: "MASTER HDP",
    editableInApp: false,
    columnMap: {
      "NO ID MAI": null,
      "NO ID MBI": null,
      "NO ID ORACLE": "CUST ID ORACLE",
      "NAMA APOTEK/RS/PBF/KLINIK": "merchant_locations_name",
      "STATUS MERCHANT MAI": "STATUS AKUN HDP",
      "STATUS MERCHANT MBI": "STATUS AKUN HDP",
      "NO TELEPON": null,
      "ALAMAT EMAIL": "EMAIL",
      "ALAMAT DEFAULT": "Alamat",
      "NO SIA": "NO SIA",
      "EXP SIA": "SIA ED",
      "NO SIPA": "SIPA",
      "EXP SIPA": "SIPA ED",
      "STATUS DATA": null,
    },
    keyColumns: [],
    statusColumn: "STATUS MERCHANT MAI",
    accent: "teal",
  },
];

export const SHEET_TAB_IDS: SheetTabId[] = SHEET_TABS.map((t) => t.id);

export function getSheetTab(id: string): SheetTabConfig | undefined {
  return SHEET_TABS.find((t) => t.id === id);
}

// Baris sheet (kunci = nama kolom asli) -> baris tampilan (hanya 14 kolom yang diizinkan).
export function toDisplayRow(tab: SheetTabConfig, source: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const col of DISPLAY_COLUMNS) {
    const src = tab.columnMap[col];
    if (!src) continue;
    const v = String(source?.[src] ?? "").trim();
    if (v) out[col] = v;
  }
  return out;
}

// Pengaman: buang semua kolom di luar 14 kolom yang diizinkan.
export function onlyDisplayColumns(obj: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const col of DISPLAY_COLUMNS) {
    const v = String(obj?.[col] ?? "").trim();
    if (v) out[col] = v;
  }
  return out;
}

// Semua nama kolom asli sheet yang boleh dikirim script ke aplikasi untuk tab ini.
export function allowedSourceColumns(tab: SheetTabConfig): string[] {
  return Array.from(new Set(Object.values(tab.columnMap).filter((v): v is string => Boolean(v))));
}

function usableKeyPart(v: unknown): string {
  const s = String(v ?? "").trim();
  if (!s || s === "-" || s.toUpperCase() === "#N/A" || s.startsWith("#REF") || s.startsWith("#ERROR")) return "";
  return s;
}

// HARUS sama dengan keyFor_() di script Google Sheet (nilai kolomnya sama, hanya nama tampilannya beda).
// MASTER: NO ID MAI -> "MBI:"+NO ID MBI -> "ORA:"+NO ID ORACLE -> "NAMA:"+nama.
// MBI/MAI: kolom ID -> "NAMA:"+nama. Duplikat diberi akhiran "#2", "#3" oleh script.
export function computeRowKey(tab: SheetTabConfig, displayValues: Record<string, unknown>): string {
  const prefixes = tab.id === "MASTER" ? ["", "MBI:", "ORA:"] : [""];
  for (let i = 0; i < tab.keyColumns.length; i++) {
    const v = usableKeyPart(displayValues[tab.keyColumns[i]]);
    if (v) return `${prefixes[i] || ""}${v}`.toUpperCase();
  }
  const name = usableKeyPart(displayValues[NAMA]);
  return name ? `NAMA:${name}`.toUpperCase() : "";
}
