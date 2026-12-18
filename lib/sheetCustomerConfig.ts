// Konfigurasi bersama (server + browser) untuk cermin Google Sheet "DATA CUSTOMER MAI & MBI".
// Setiap tab di halaman Master Customer = cerminan 1 tab di sheet.

export type SheetTabId = "MASTER" | "MBI" | "MAI" | "HDP";

export interface SheetTabConfig {
  id: SheetTabId;
  sheetName: string;
  label: string;
  editableInApp: boolean;
  // Kolom kunci baris (nama header sesudah dibersihkan seperti di script).
  keyHeaders: string[];
  nameHeader: string;
  statusHeaders: string[];
  siaExpHeader: string;
  sipaExpHeader: string;
  accent: "indigo" | "blue" | "rose" | "teal";
}

export const SHEET_TABS: SheetTabConfig[] = [
  {
    id: "MASTER",
    sheetName: "MASTER DATA CUSTOMER MAI & MBI",
    label: "MASTER DATA CUSTOMER MAI & MBI",
    editableInApp: true,
    keyHeaders: ["NO ID MAI", "NO ID MBI", "NO ID ORACLE"],
    nameHeader: "NAMA APOTEK/RS/PBF/KLINIK",
    statusHeaders: ["STATUS MERCHANT MAI", "STATUS MERCHANT MBI"],
    siaExpHeader: "EXP SIA",
    sipaExpHeader: "EXP SIPA",
    accent: "indigo",
  },
  {
    id: "MBI",
    sheetName: "DATA CUSTOMER MBI",
    label: "DATA CUSTOMER MBI",
    editableInApp: true,
    keyHeaders: ["CUSTOMER ID"],
    nameHeader: "NAMA APOTEK/RS/PBF/KLINIK",
    statusHeaders: ["STATUS MERCHANT"],
    siaExpHeader: "SIA EXPIRED DATE",
    sipaExpHeader: "SIPA EXPIRED DATE",
    accent: "blue",
  },
  {
    id: "MAI",
    sheetName: "DATA CUSTOMER MAI",
    label: "DATA CUSTOMER MAI",
    editableInApp: true,
    keyHeaders: ["ID Pelanggan"],
    nameHeader: "NAMA APOTEK/RS/PBF/KLINIK",
    statusHeaders: ["STATUS MERCHANT"],
    siaExpHeader: "SIA EXPIRED DATE",
    sipaExpHeader: "SIPA EXPIRED DATE",
    accent: "rose",
  },
  {
    id: "HDP",
    sheetName: "MASTER HDP",
    label: "MASTER HDP",
    editableInApp: false,
    keyHeaders: ["merchant_locations_id"],
    nameHeader: "merchant_locations_name",
    statusHeaders: ["STATUS AKUN HDP"],
    siaExpHeader: "SIA ED",
    sipaExpHeader: "SIPA ED",
    accent: "teal",
  },
];

export const SHEET_TAB_IDS: SheetTabId[] = SHEET_TABS.map((t) => t.id);

export function getSheetTab(id: string): SheetTabConfig | undefined {
  return SHEET_TABS.find((t) => t.id === id);
}

function usableKeyPart(v: unknown): string {
  const s = String(v ?? "").trim();
  if (!s || s === "-" || s.toUpperCase() === "#N/A" || s.startsWith("#REF") || s.startsWith("#ERROR")) return "";
  return s;
}

// HARUS sama persis dengan keyFor_() di script Google Sheet.
// MASTER: NO ID MAI -> "MBI:"+NO ID MBI -> "ORA:"+NO ID ORACLE -> "NAMA:"+nama.
// Tab lain: kolom ID -> "NAMA:"+nama. Duplikat diberi akhiran "#2", "#3" oleh script.
export function computeRowKey(tab: SheetTabConfig, values: Record<string, unknown>): string {
  const prefixes = tab.id === "MASTER" ? ["", "MBI:", "ORA:"] : [""];
  for (let i = 0; i < tab.keyHeaders.length; i++) {
    const v = usableKeyPart(values[tab.keyHeaders[i]]);
    if (v) return `${prefixes[i] || ""}${v}`.toUpperCase();
  }
  const name = usableKeyPart(values[tab.nameHeader]);
  return name ? `NAMA:${name}`.toUpperCase() : "";
}
