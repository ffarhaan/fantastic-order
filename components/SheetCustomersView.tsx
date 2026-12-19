"use client";

// =====================================================================
// MASTER CUSTOMER = cermin 4 tab Google Sheet "DATA CUSTOMER MAI & MBI".
// - Data tiap tab dimuat saat tab dibuka (lazy), disimpan di IndexedDB.
// - Laptop lain ikut berubah lewat sinyal realtime Firebase "customers"
//   (tanpa polling): hanya baris yang berubah yang diambil (op=delta).
// - Edit di aplikasi -> /api/sheet-customers (app_update) -> sheet.
// =====================================================================
import { Component, ErrorInfo, ReactNode, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppUser } from "@/components/LoginModal";
import { subscribeToRealtimeSignal, isSuperAdminUser } from "@/lib/firestoreService";
import {
  SHEET_TABS,
  SheetTabConfig,
  SheetTabId,
  DISPLAY_COLUMNS,
  DisplayColumn,
  computeRowKey,
  getSheetTab,
} from "@/lib/sheetCustomerConfig";
import {
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Search,
  X,
  RefreshCw,
  FileSpreadsheet,
  ChevronLeft,
  ChevronRight,
  Pencil,
  Plus,
  Save,
  Lock,
  Columns,
  CloudOff,
  Cloud,
  Building2,
} from "lucide-react";
import * as XLSX from "xlsx";

type RowObj = Record<string, string>;
interface SheetRow {
  key: string;
  rowNo: number;
  data: RowObj;
  search: string;
}
interface TabMeta {
  synced: boolean;
  formulaCols: string[];
  rowCount: number;
  updatedMs: number;
}
interface TabState {
  rows: Map<string, SheetRow>;
  since: number;
  loaded: boolean;
}

interface Props {
  onSelectCustomerForFilter?: (name: string) => void;
  currentUser?: AppUser | null;
}

const API = "/api/sheet-customers";
const NAMA_COL = "NAMA APOTEK/RS/PBF/KLINIK";
const ALL_COLUMNS: string[] = [...DISPLAY_COLUMNS];

// ---------------------------------------------------------------------
// Tanggal kedaluwarsa (format sheet: dd/mm/yyyy atau angka tanggal Excel)
// ---------------------------------------------------------------------
const MONTHS_ID: Record<string, number> = {
  jan: 0, januari: 0, feb: 1, februari: 1, mar: 2, maret: 2, apr: 3, april: 3, mei: 4, may: 4, jun: 5, juni: 5,
  jul: 6, juli: 6, agu: 7, agt: 7, agustus: 7, aug: 7, sep: 8, september: 8, okt: 9, oktober: 9, oct: 9,
  nov: 10, november: 10, des: 11, desember: 11, dec: 11,
};

const STATUS_FILTERS: Array<{ column: DisplayColumn; label: string }> = [
  { column: "STATUS MERCHANT MAI", label: "Status MAI" },
  { column: "STATUS MERCHANT MBI", label: "Status MBI" },
  { column: "STATUS DATA", label: "Status Data" },
];

function parseSheetDate(val: unknown): Date | null {
  const s = String(val ?? "").trim();
  if (!s || s === "-") return null;
  const num = Number(s);
  if (!isNaN(num) && num > 20000 && num < 80000) return new Date(Math.round((num - 25569) * 86400 * 1000));
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/);
  if (m) return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
  m = s.match(/^(\d{1,2})[\s-]+([A-Za-z]+)[\s-]+(\d{4})/);
  if (m && MONTHS_ID[m[2].toLowerCase()] !== undefined) return new Date(Number(m[3]), MONTHS_ID[m[2].toLowerCase()], Number(m[1]));
  return null;
}

function daysUntil(val: unknown): number | null {
  const d = parseSheetDate(val);
  if (!d || isNaN(d.getTime())) return null;
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  d.setHours(0, 0, 0, 0);
  return Math.round((d.getTime() - now.getTime()) / 86400000);
}

function licenseState(data: RowObj): "EXPIRED" | "EXPIRING" | "SAFE" {
  const a = daysUntil(data["EXP SIA"]);
  const b = daysUntil(data["EXP SIPA"]);
  if ((a !== null && a < 0) || (b !== null && b < 0)) return "EXPIRED";
  if ((a !== null && a <= 90) || (b !== null && b <= 90)) return "EXPIRING";
  return "SAFE";
}

function toSheetRow(key: string, rowNo: number, data: RowObj): SheetRow {
  return { key, rowNo, data, search: Object.values(data).join(" \u0001 ").toLowerCase() };
}

// ---------------------------------------------------------------------
// IndexedDB (cache per tab) — terpisah dari cache faktur.
// ---------------------------------------------------------------------
// v2: hanya 14 kolom (ISBP). Cache lama "sheet_customer_cache_db" berisi kolom pribadi -> dihapus.
const IDB_NAME = "sheet_customer_cache_v2";
const OLD_IDB_NAMES = ["sheet_customer_cache_db"];
function purgeOldCaches() {
  try {
    for (const n of OLD_IDB_NAMES) indexedDB.deleteDatabase(n);
  } catch {}
}
const IDB_STORE = "tabs";

function openIdb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) req.result.createObjectStore(IDB_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGet(tab: SheetTabId): Promise<{ since: number; rows: Array<[string, number, RowObj]> } | null> {
  const db = await openIdb();
  if (!db) return null;
  return new Promise((resolve) => {
    const req = db.transaction(IDB_STORE, "readonly").objectStore(IDB_STORE).get(tab);
    req.onsuccess = () => {
      resolve(req.result || null);
      db.close();
    };
    req.onerror = () => {
      resolve(null);
      db.close();
    };
  });
}

const idbTimers: Partial<Record<SheetTabId, ReturnType<typeof setTimeout>>> = {};
function idbSaveSoon(tab: SheetTabId, state: TabState) {
  if (idbTimers[tab]) clearTimeout(idbTimers[tab]);
  idbTimers[tab] = setTimeout(async () => {
    const db = await openIdb();
    if (!db) return;
    const rows = Array.from(state.rows.values()).map((r) => [r.key, r.rowNo, r.data] as [string, number, RowObj]);
    const tx = db.transaction(IDB_STORE, "readwrite");
    tx.objectStore(IDB_STORE).put({ since: state.since, rows }, tab);
    tx.oncomplete = () => db.close();
    tx.onerror = () => db.close();
  }, 600);
}

// ---------------------------------------------------------------------
// Error boundary (sama seperti halaman lama)
// ---------------------------------------------------------------------
class ViewErrorBoundary extends Component<{ children: ReactNode; onReset: () => void }, { hasError: boolean; msg: string }> {
  state = { hasError: false, msg: "" };
  static getDerivedStateFromError(err: Error) {
    return { hasError: true, msg: err?.message || String(err) };
  }
  componentDidCatch(err: Error, info: ErrorInfo) {
    console.error("[SheetCustomersView]", err, info);
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="p-6 rounded-2xl border border-rose-300 bg-rose-50 dark:bg-rose-950/30 dark:border-rose-800 text-sm">
          <p className="font-bold text-rose-700 dark:text-rose-300">Halaman Master Customer mengalami kendala.</p>
          <p className="text-xs text-rose-600 dark:text-rose-400 mt-1">{this.state.msg}</p>
          <button
            type="button"
            onClick={() => {
              this.setState({ hasError: false, msg: "" });
              this.props.onReset();
            }}
            className="mt-3 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold"
          >
            Muat Ulang Master Customer
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function SheetCustomersView(props: Props) {
  const [resetKey, setResetKey] = useState(0);
  return (
    <ViewErrorBoundary onReset={() => setResetKey((k) => k + 1)}>
      <SheetCustomersContent key={resetKey} {...props} />
    </ViewErrorBoundary>
  );
}

const ACCENT: Record<SheetTabConfig["accent"], { active: string; ring: string }> = {
  indigo: { active: "bg-indigo-600 text-white shadow-md shadow-indigo-500/20", ring: "text-indigo-600" },
  blue: { active: "bg-blue-600 text-white shadow-md shadow-blue-500/20", ring: "text-blue-600" },
  rose: { active: "bg-rose-600 text-white shadow-md shadow-rose-500/20", ring: "text-rose-600" },
  teal: { active: "bg-teal-600 text-white shadow-md shadow-teal-500/20", ring: "text-teal-600" },
};

// Baris tabel terisolasi agar mengetik di pencarian tidak me-render ulang semua sel.
const TableRow = memo(function TableRow({
  row,
  num,
  headers,
  onOpen,
}: {
  row: SheetRow;
  num: number;
  headers: string[];
  onOpen: (r: SheetRow) => void;
}) {
  return (
    <tr className="hover:bg-zinc-50/80 dark:hover:bg-zinc-900/40 transition-colors cursor-pointer" onClick={() => onOpen(row)}>
      <td className="py-2 px-3 text-center font-mono text-[11px] text-zinc-400 border-r border-zinc-200 dark:border-zinc-800 sticky left-0 bg-white dark:bg-[#0a0f1c]">
        {num}
      </td>
      {headers.map((h) => (
        <td
          key={h}
          className="py-2 px-3 border-r border-zinc-200 dark:border-zinc-800 text-zinc-800 dark:text-zinc-200 max-w-[260px] truncate"
          title={row.data[h] || ""}
        >
          {row.data[h] || <span className="text-zinc-300 dark:text-zinc-600">-</span>}
        </td>
      ))}
    </tr>
  );
});

function SheetCustomersContent({ onSelectCustomerForFilter, currentUser }: Props) {
  const isSuper = isSuperAdminUser(currentUser?.name) || isSuperAdminUser(currentUser?.email);
  const canEdit = isSuper || Boolean((currentUser as any)?.permissions?.can_edit_customers);
  const userName = String(currentUser?.name || currentUser?.email || "").trim();

  const [activeTab, setActiveTab] = useState<SheetTabId>("MASTER");
  const [meta, setMeta] = useState<Record<string, TabMeta>>({});
  const [sheetConnected, setSheetConnected] = useState<boolean | null>(null);
  const [version, setVersion] = useState(0); // naik setiap data tab berubah (memicu render)
  const [loadingTab, setLoadingTab] = useState<SheetTabId | null>(null);
  const [loadError, setLoadError] = useState("");
  const [syncNote, setSyncNote] = useState("");

  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [statusFilters, setStatusFilters] = useState<Record<string, string>>({});
  const [licenseFilter, setLicenseFilter] = useState<"ALL" | "EXPIRING" | "EXPIRED" | "SAFE">("ALL");
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(50);
  const [hiddenCols, setHiddenCols] = useState<Record<string, string[]>>({});
  const [showColPicker, setShowColPicker] = useState(false);

  const [editing, setEditing] = useState<{ tab: SheetTabConfig; row: SheetRow | null } | null>(null);
  const [form, setForm] = useState<RowObj>({});
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<{ msg: string; tone: "ok" | "warn" | "err" } | null>(null);

  const tabsRef = useRef<Partial<Record<SheetTabId, TabState>>>({});
  const metaRef = useRef<Record<string, TabMeta>>({});
  const loadingRef = useRef<Partial<Record<SheetTabId, Promise<void>>>>({});

  const showToast = useCallback((msg: string, tone: "ok" | "warn" | "err" = "ok") => {
    setToast({ msg, tone });
    setTimeout(() => setToast(null), tone === "ok" ? 3500 : 7000);
  }, []);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim().toLowerCase()), 180);
    return () => clearTimeout(t);
  }, [search]);
  useEffect(() => setPage(0), [debounced, statusFilters, licenseFilter, activeTab, pageSize]);

  const fetchMeta = useCallback(async () => {
    const res = await fetch(`${API}?op=meta`, { cache: "no-store" });
    const json = await res.json();
    if (!json?.success) throw new Error(json?.error || "Gagal membaca info Master Customer.");
    metaRef.current = json.tabs || {};
    setMeta(json.tabs || {});
    setSheetConnected(Boolean(json.sheetConnected));
    return json;
  }, []);

  const applyDelta = useCallback(async (tab: SheetTabId) => {
    const st = tabsRef.current[tab];
    if (!st || !st.loaded) return;
    const res = await fetch(`${API}?op=delta&tab=${tab}&since=${Math.max(0, st.since - 2000)}`, { cache: "no-store" });
    const json = await res.json();
    if (!json?.success) throw new Error(json?.error || "Gagal mengambil perubahan terbaru.");
    if (json.tooMany) {
      // Perubahan terlalu banyak: muat ulang tab ini dari awal.
      delete tabsRef.current[tab];
      await loadTab(tab, true);
      return;
    }
    if (Array.isArray(json.rows) && json.rows.length) {
      for (const [key, rowNo, data] of json.rows as Array<[string, number, RowObj | null]>) {
        if (data === null) st.rows.delete(key);
        else st.rows.set(key, toSheetRow(key, rowNo || st.rows.get(key)?.rowNo || 999999, data));
      }
      st.since = Number(json.serverMs || Date.now());
      setVersion((v) => v + 1);
      // Simpan ke cache lokal HANYA jika ada baris yang berubah (hindari menulis ulang 44 ribu baris tanpa perlu).
      idbSaveSoon(tab, st);
    } else {
      st.since = Number(json.serverMs || Date.now());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadTab = useCallback(
    async (tab: SheetTabId, force = false): Promise<void> => {
      if (!force && tabsRef.current[tab]?.loaded) return;
      if (loadingRef.current[tab]) return loadingRef.current[tab];
      const p = (async () => {
        setLoadingTab(tab);
        setLoadError("");
        try {
          // 1. Cache lokal (instan)
          if (!force) {
            const cached = await idbGet(tab);
            if (cached && Array.isArray(cached.rows) && cached.rows.length) {
              const rows = new Map<string, SheetRow>();
              for (const [k, n, d] of cached.rows) rows.set(k, toSheetRow(k, n, d));
              tabsRef.current[tab] = { rows, since: Number(cached.since || 0), loaded: true };
              setVersion((v) => v + 1);
              await applyDelta(tab);
              return;
            }
          }
          // 2. Belum ada cache: unduh per halaman (disimpan CDN per hari, 0 RU untuk laptop berikutnya)
          const day = new Date().toISOString().slice(0, 10).replace(/-/g, "");
          const rows = new Map<string, SheetRow>();
          let cursor = "";
          let minAsOf = Number.MAX_SAFE_INTEGER;
          for (let guard = 0; guard < 40; guard++) {
            const res = await fetch(`${API}?op=snapshot&tab=${tab}&cursor=${encodeURIComponent(cursor)}&v=s2-${day}`);
            const json = await res.json();
            if (!json?.success) throw new Error(json?.error || "Gagal memuat data tab.");
            minAsOf = Math.min(minAsOf, Number(json.asOf || Date.now()));
            for (const [k, n, d] of json.rows as Array<[string, number, RowObj]>) rows.set(k, toSheetRow(k, n, d));
            tabsRef.current[tab] = { rows, since: minAsOf, loaded: true };
            setVersion((v) => v + 1);
            if (!json.nextCursor) break;
            cursor = json.nextCursor;
          }
          idbSaveSoon(tab, tabsRef.current[tab]!);
          await applyDelta(tab);
        } catch (err: any) {
          setLoadError(`Gagal memuat ${getSheetTab(tab)?.label}: ${err?.message || err}`);
        } finally {
          setLoadingTab((cur) => (cur === tab ? null : cur));
          delete loadingRef.current[tab];
        }
      })();
      loadingRef.current[tab] = p;
      return p;
    },
    [applyDelta]
  );

  // Muat awal: info tab + tab yang aktif.
  useEffect(() => {
    purgeOldCaches();
    fetchMeta().catch((e) => setLoadError(String(e?.message || e)));
  }, [fetchMeta]);
  useEffect(() => {
    loadTab(activeTab);
  }, [activeTab, loadTab]);

  // Realtime: sinyal "customers" -> ambil hanya baris yang berubah untuk tab yang sudah dimuat.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsub = subscribeToRealtimeSignal("customers", () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(async () => {
        try {
          await fetchMeta();
          const loaded = (Object.keys(tabsRef.current) as SheetTabId[]).filter((t) => tabsRef.current[t]?.loaded);
          for (const t of loaded) await applyDelta(t);
          setSyncNote(`Diperbarui ${new Date().toLocaleTimeString("id-ID")}`);
        } catch (e: any) {
          setLoadError(`Sinkron terbaru gagal: ${e?.message || e}`);
        }
      }, 400);
    });
    return () => {
      if (timer) clearTimeout(timer);
      unsub();
    };
  }, [applyDelta, fetchMeta]);

  // Tombol Escape menutup jendela edit / pilihan kolom.
  useEffect(() => {
    if (!editing && !showColPicker) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (editing && !saving) setEditing(null);
      setShowColPicker(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editing, showColPicker, saving]);

  const tab = getSheetTab(activeTab)!;
  const tabMeta = meta[activeTab];
  // ISBP: semua tab menampilkan 14 kolom yang sama. Kolom yang tidak dimiliki tab (mis. NO ID MAI di tab MBI) kosong & terkunci.
  const headers = ALL_COLUMNS;
  const formulaSet = useMemo(() => new Set(tabMeta?.formulaCols || []), [tabMeta]);
  const visibleHeaders = useMemo(() => {
    const hidden = new Set(hiddenCols[activeTab] || []);
    return headers.filter((h) => !hidden.has(h));
  }, [headers, hiddenCols, activeTab]);

  const allRows = useMemo(() => {
    const st = tabsRef.current[activeTab];
    if (!st) return [] as SheetRow[];
    return Array.from(st.rows.values()).sort((a, b) => a.rowNo - b.rowNo || a.key.localeCompare(b.key));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, version]);

  // 3 filter terpisah; pilihan diambil dari isi data, filter tanpa isi disembunyikan.
  const statusFilterDefs = useMemo(() => {
    return STATUS_FILTERS.map((def) => {
      const m = new Map<string, number>();
      for (const r of allRows) {
        const v = (r.data[def.column] || "").trim().toUpperCase();
        if (v) m.set(v, (m.get(v) || 0) + 1);
      }
      const options = Array.from(m.entries()).sort((a, b) => b[1] - a[1]).slice(0, 20);
      return { ...def, options };
    }).filter((d) => d.options.length > 0);
  }, [allRows]);

  const counts = useMemo(() => {
    let expiring = 0, expired = 0, safe = 0;
    for (const r of allRows) {
      const s = licenseState(r.data);
      if (s === "EXPIRED") expired++;
      else if (s === "EXPIRING") expiring++;
      else safe++;
    }
    return { expiring, expired, safe };
  }, [allRows, tab]);

  const filtered = useMemo(() => {
    let list = allRows;
    if (debounced) list = list.filter((r) => r.search.includes(debounced));
    for (const [col, val] of Object.entries(statusFilters)) {
      if (!val || val === "ALL") continue;
      list = list.filter((r) => (r.data[col] || "").trim().toUpperCase() === val);
    }
    if (licenseFilter !== "ALL") list = list.filter((r) => licenseState(r.data) === licenseFilter);
    return list;
  }, [allRows, debounced, statusFilters, licenseFilter, tab]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const pageRows = useMemo(() => filtered.slice(page * pageSize, page * pageSize + pageSize), [filtered, page, pageSize]);

  const openRow = useCallback(
    (r: SheetRow) => {
      setEditing({ tab, row: r });
      setForm({ ...r.data });
    },
    [tab]
  );

  const exportExcel = () => {
    try {
      const data = filtered.map((r) => {
        const o: Record<string, string> = {};
        for (const h of headers) o[h] = r.data[h] || "";
        return o;
      });
      const ws = XLSX.utils.json_to_sheet(data, { header: headers });
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, tab.label.slice(0, 31));
      XLSX.writeFile(wb, `${tab.label}_${new Date().toISOString().slice(0, 10)}.xlsx`);
    } catch (e: any) {
      showToast(`Gagal ekspor Excel: ${e?.message || e}`, "err");
    }
  };

  const saveForm = async () => {
    if (!editing) return;
    const t = editing.tab;
    const isCreate = !editing.row;
    const changes: RowObj = {};
    for (const h of headers) {
      if (formulaSet.has(h)) continue;
      if (!isCreate && t.keyColumns.includes(h as DisplayColumn)) continue;
      if (!t.columnMap[h as DisplayColumn]) continue;
      const before = editing.row?.data[h] || "";
      const after = String(form[h] ?? "").trim();
      if (after !== before) changes[h] = after;
    }
    if (Object.keys(changes).length === 0) {
      showToast("Tidak ada perubahan.", "warn");
      return;
    }
    const rowKey = isCreate ? computeRowKey(t, form) : editing.row!.key;
    if (isCreate) {
      if (!rowKey || !String(form[NAMA_COL] || "").trim()) {
        showToast(`Isi ${t.keyColumns.join(" / ")} dan ${NAMA_COL} dulu.`, "warn");
        return;
      }
      if (tabsRef.current[t.id]?.rows.has(rowKey)) {
        showToast("ID ini sudah ada di tab tersebut.", "warn");
        return;
      }
    }
    setSaving(true);
    try {
      const res = await fetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ op: "app_update", tab: t.id, rowKey, changes, create: isCreate, user: userName }),
      });
      const json = await res.json();
      if (!json?.success) throw new Error(json?.error || `Server menjawab ${res.status}`);
      const st = tabsRef.current[t.id];
      if (st) {
        const prev = st.rows.get(rowKey);
        st.rows.set(rowKey, toSheetRow(rowKey, prev?.rowNo || 999999, json.row || { ...form }));
        idbSaveSoon(t.id, st);
        setVersion((v) => v + 1);
      }
      setEditing(null);
      const skipped: string[] = json.skippedFormulaCells || [];
      if (json.sheetDelivered) {
        showToast(
          skipped.length
            ? `Tersimpan & sheet ikut berubah. Kolom rumus tidak diubah: ${skipped.join(", ")}`
            : "✓ Tersimpan & Google Sheet ikut berubah.",
          skipped.length ? "warn" : "ok"
        );
      } else {
        showToast(
          json.sheetQueued && !json.sheetError
            ? "✓ Tersimpan. Akan masuk ke Google Sheet dalam ±1 menit."
            : `Tersimpan di aplikasi, tapi belum sampai ke Google Sheet (${json.sheetError || "antre"}). Akan dikirim otomatis.`,
          json.sheetQueued && !json.sheetError ? "ok" : "warn"
        );
      }
    } catch (e: any) {
      showToast(`Gagal menyimpan: ${e?.message || e}`, "err");
    } finally {
      setSaving(false);
    }
  };

  const tabCount = (id: SheetTabId) => {
    const st = tabsRef.current[id];
    if (st?.loaded) return st.rows.size;
    return meta[id]?.rowCount || 0;
  };

  const st = tabsRef.current[activeTab];
  const isLoadingActive = loadingTab === activeTab && !st?.loaded;
  const neverSynced = Boolean(tabMeta) && !tabMeta.synced;

  return (
    <div className="space-y-4">
      {toast && (
        <div
          className={`fixed bottom-6 right-6 z-50 max-w-md flex items-start gap-2 px-4 py-3 rounded-2xl shadow-2xl border text-white ${
            toast.tone === "ok" ? "bg-zinc-900 border-zinc-700" : toast.tone === "warn" ? "bg-amber-700 border-amber-500" : "bg-rose-700 border-rose-500"
          }`}
        >
          {toast.tone === "ok" ? <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0 mt-0.5" /> : <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />}
          <span className="text-xs font-semibold">{toast.msg}</span>
        </div>
      )}

      {/* ─── 4 TAB = 4 TAB GOOGLE SHEET ─── */}
      <div className="p-2 rounded-2xl bg-white dark:bg-[#0c0d14] border border-zinc-200 dark:border-zinc-800 shadow-xs">
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          {SHEET_TABS.map((t) => {
            const isActive = t.id === activeTab;
            const n = tabCount(t.id);
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setActiveTab(t.id);
                  setLicenseFilter("ALL");
                  setStatusFilters({});
                }}
                className={`flex items-center gap-2 px-3 sm:px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  isActive ? ACCENT[t.accent].active : "bg-zinc-100 dark:bg-zinc-900 text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white"
                }`}
              >
                <span>{t.label}</span>
                {!t.editableInApp && <Lock className="w-3 h-3 opacity-70" />}
                {n > 0 && (
                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${isActive ? "bg-white/20 text-white" : "bg-zinc-200 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300"}`}>
                    {n.toLocaleString("id-ID")}
                  </span>
                )}
              </button>
            );
          })}
          <div className="ml-auto flex items-center gap-1.5 text-[11px] font-semibold px-2">
            {sheetConnected === null ? null : sheetConnected ? (
              <span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                <Cloud className="w-3.5 h-3.5" /> Tersambung Google Sheet{syncNote ? ` · ${syncNote}` : ""}
              </span>
            ) : (
              <span className="flex items-center gap-1 text-amber-600 dark:text-amber-400" title="Script Google Sheet belum dipasang / Web App belum terdaftar">
                <CloudOff className="w-3.5 h-3.5" /> Google Sheet belum tersambung
              </span>
            )}
          </div>
        </div>
      </div>

      {loadError && (
        <div className="p-3 rounded-xl border border-rose-300 bg-rose-50 dark:bg-rose-950/30 dark:border-rose-800 text-xs font-semibold text-rose-700 dark:text-rose-300 flex items-center gap-2">
          <XCircle className="w-4 h-4 shrink-0" />
          <span className="flex-1">{loadError}</span>
          <button type="button" onClick={() => loadTab(activeTab, true)} className="px-2.5 py-1 rounded-lg bg-rose-600 text-white">
            Coba Lagi
          </button>
        </div>
      )}

      {/* ─── 3 KARTU IZIN ─── */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {[
          { id: "EXPIRING" as const, label: "SIA / SIPA Mau Habis", badge: "≤ 90 Hari", n: counts.expiring, c: "amber", Icon: AlertTriangle },
          { id: "EXPIRED" as const, label: "Izin Sudah Expired", badge: "Lewat Tanggal", n: counts.expired, c: "rose", Icon: XCircle },
          { id: "SAFE" as const, label: "Izin Aktif Aman", badge: "Masa Berlaku Aman", n: counts.safe, c: "emerald", Icon: CheckCircle2 },
        ].map((k) => {
          const on = licenseFilter === k.id;
          const cls: Record<string, { box: string; on: string; text: string; badge: string }> = {
            amber: { box: "bg-amber-500/10 border-amber-500/30 hover:border-amber-400/60 dark:bg-amber-950/20", on: "bg-amber-500/20 border-amber-500 ring-2 ring-amber-400/50", text: "text-amber-700 dark:text-amber-300", badge: "bg-amber-500/20 text-amber-800 dark:text-amber-200 border-amber-500/30" },
            rose: { box: "bg-rose-500/10 border-rose-500/30 hover:border-rose-400/60 dark:bg-rose-950/20", on: "bg-rose-500/20 border-rose-500 ring-2 ring-rose-400/50", text: "text-rose-700 dark:text-rose-300", badge: "bg-rose-500/20 text-rose-800 dark:text-rose-200 border-rose-500/30" },
            emerald: { box: "bg-emerald-500/10 border-emerald-500/30 hover:border-emerald-400/60 dark:bg-emerald-950/20", on: "bg-emerald-500/20 border-emerald-500 ring-2 ring-emerald-400/50", text: "text-emerald-700 dark:text-emerald-300", badge: "bg-emerald-500/20 text-emerald-800 dark:text-emerald-200 border-emerald-500/30" },
          };
          const s = cls[k.c];
          return (
            <button
              key={k.id}
              type="button"
              onClick={() => setLicenseFilter(on ? "ALL" : k.id)}
              className={`p-3 rounded-2xl border text-left transition-all cursor-pointer shadow-xs ${on ? s.on : s.box}`}
            >
              <div className="flex items-center justify-between">
                <span className={`text-[11px] font-black uppercase tracking-wider flex items-center gap-1.5 ${s.text}`}>
                  <k.Icon className="w-4 h-4" />
                  <span>{k.label}</span>
                </span>
                <span className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded-full border ${s.badge}`}>{k.badge}</span>
              </div>
              <div className="mt-2 flex items-baseline justify-between">
                <div className={`text-2xl font-black font-mono ${s.text}`}>
                  {k.n.toLocaleString("id-ID")} <span className="text-xs font-semibold text-zinc-500 font-sans">Baris</span>
                </div>
                <span className={`text-[10px] font-bold ${s.text}`}>{on ? "● Aktif Filter" : "Klik untuk Filter ↗"}</span>
              </div>
            </button>
          );
        })}
      </div>

      {/* ─── PENCARIAN & AKSI ─── */}
      <div className="rounded-2xl p-2.5 sm:p-3 bg-white dark:bg-[#0c121f]/90 border border-zinc-200 dark:border-zinc-800/80 shadow-xs flex flex-wrap gap-2.5 items-center justify-between">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={`Cari di ${tab.label} (nama, ID, NPWP, alamat, ...)`}
            className="w-full bg-zinc-50 dark:bg-[#070b13] border border-zinc-200 dark:border-zinc-700/60 rounded-xl pl-10 pr-9 py-2 text-xs sm:text-sm text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 focus:outline-none focus:border-indigo-500"
          />
          {search && (
            <button type="button" onClick={() => setSearch("")} className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-600">
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 justify-end">
          {statusFilterDefs.map((def) => (
            <select
              key={def.column}
              value={statusFilters[def.column] || "ALL"}
              onChange={(e) => setStatusFilters((prev) => ({ ...prev, [def.column]: e.target.value }))}
              title={def.label}
              className={`max-w-[14rem] bg-zinc-50 dark:bg-[#070b13] border rounded-xl px-2.5 py-2 text-xs font-semibold ${
                (statusFilters[def.column] || "ALL") !== "ALL"
                  ? "border-indigo-400 text-indigo-700 dark:text-indigo-300"
                  : "border-zinc-200 dark:border-zinc-700/60 text-zinc-700 dark:text-zinc-300"
              }`}
            >
              <option value="ALL">Semua {def.label}</option>
              {def.options.map(([o, n]) => (
                <option key={o} value={o}>
                  {o} ({n.toLocaleString("id-ID")})
                </option>
              ))}
            </select>
          ))}
          <select
            value={pageSize}
            onChange={(e) => setPageSize(Number(e.target.value))}
            className="bg-zinc-50 dark:bg-[#070b13] border border-zinc-200 dark:border-zinc-700/60 rounded-xl px-2.5 py-2 text-xs text-zinc-700 dark:text-zinc-300 font-semibold"
          >
            {[25, 50, 100, 200].map((n) => (
              <option key={n} value={n}>
                {n} / hal
              </option>
            ))}
          </select>
          <div className="relative">
            <button
              type="button"
              onClick={() => setShowColPicker((v) => !v)}
              className="px-3 py-2 rounded-xl text-xs font-bold bg-zinc-100 dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 flex items-center gap-1.5"
            >
              <Columns className="w-3.5 h-3.5" /> Kolom
            </button>
            {showColPicker && (
              <div className="absolute right-0 mt-1 z-30 w-72 max-h-80 overflow-auto p-2 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#0c0d14] shadow-xl">
                {headers.map((h) => {
                  const hidden = (hiddenCols[activeTab] || []).includes(h);
                  return (
                    <label key={h} className="flex items-center gap-2 px-2 py-1 text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={!hidden}
                        onChange={() =>
                          setHiddenCols((prev) => {
                            const cur = new Set(prev[activeTab] || []);
                            if (cur.has(h)) cur.delete(h);
                            else cur.add(h);
                            return { ...prev, [activeTab]: Array.from(cur) };
                          })
                        }
                      />
                      <span className="truncate">{h}</span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>
          {tab.editableInApp && canEdit && headers.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setEditing({ tab, row: null });
                setForm({});
              }}
              className="px-3 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" /> Tambah Apotek
            </button>
          )}
          <button
            type="button"
            onClick={exportExcel}
            disabled={filtered.length === 0}
            className="px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 disabled:opacity-50"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" /> Ekspor Excel
          </button>
        </div>
      </div>

      {!tab.editableInApp && (
        <div className="px-3 py-2 rounded-xl bg-teal-500/10 border border-teal-500/30 text-[11px] font-semibold text-teal-800 dark:text-teal-200 flex items-center gap-2">
          <Lock className="w-3.5 h-3.5" /> Tab {tab.label} hanya bisa diubah di Google Sheet. Di aplikasi hanya untuk dilihat dan dicari.
        </div>
      )}

      {/* ─── TABEL ─── */}
      <div className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#0a0f1c] overflow-hidden shadow-xs">
        <div className="overflow-x-auto w-full">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="bg-zinc-100 dark:bg-[#070b14] border-b border-zinc-200 dark:border-zinc-800 text-[11px] font-bold text-zinc-700 dark:text-zinc-300 uppercase tracking-wider">
                <th className="py-3 px-3 w-12 text-center border-r border-zinc-200 dark:border-zinc-800 sticky left-0 bg-zinc-100 dark:bg-[#070b14]">#</th>
                {visibleHeaders.map((h) => (
                  <th key={h} className="py-3 px-3 whitespace-nowrap border-r border-zinc-200 dark:border-zinc-800">
                    <span className="flex items-center gap-1">
                      {h}
                      {formulaSet.has(h) && <span title="Kolom rumus di sheet" className="text-[9px] px-1 rounded bg-zinc-200 dark:bg-zinc-800 text-zinc-500">ƒx</span>}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200/80 dark:divide-zinc-800/50">
              {isLoadingActive || (!st && !loadError && !neverSynced) ? (
                <tr>
                  <td colSpan={visibleHeaders.length + 1} className="py-16 text-center text-zinc-400">
                    <RefreshCw className="w-7 h-7 animate-spin mx-auto text-indigo-500 mb-2" />
                    <span className="font-semibold text-sm">Memuat {tab.label}...</span>
                  </td>
                </tr>
              ) : neverSynced ? (
                <tr>
                  <td className="py-16 text-center text-zinc-500 px-6">
                    <Building2 className="w-10 h-10 mx-auto text-indigo-500 mb-3 opacity-60" />
                    <p className="font-bold text-base text-zinc-800 dark:text-zinc-200">Tab ini belum disinkronkan dari Google Sheet</p>
                    <p className="text-xs mt-1">Jalankan menu “🔄 Sinkron Aplikasi → Sinkron Penuh Sekarang” di Google Sheet.</p>
                  </td>
                </tr>
              ) : pageRows.length === 0 ? (
                <tr>
                  <td colSpan={visibleHeaders.length + 1} className="py-16 text-center text-zinc-500">
                    <p className="font-bold text-base text-zinc-800 dark:text-zinc-200">Tidak ada baris yang cocok</p>
                    <p className="text-xs mt-1">Coba kata kunci lain atau reset filter.</p>
                  </td>
                </tr>
              ) : (
                pageRows.map((r, i) => <TableRow key={r.key} row={r} num={page * pageSize + i + 1} headers={visibleHeaders} onOpen={openRow} />)
              )}
            </tbody>
          </table>
        </div>
        <div className="flex items-center justify-between px-3 py-2 border-t border-zinc-200 dark:border-zinc-800 text-xs text-zinc-600 dark:text-zinc-400">
          <span>
            {filtered.length.toLocaleString("id-ID")} baris
            {filtered.length !== allRows.length ? ` dari ${allRows.length.toLocaleString("id-ID")}` : ""}
          </span>
          <div className="flex items-center gap-2">
            <button type="button" disabled={page === 0} onClick={() => setPage((p) => p - 1)} className="p-1.5 rounded-lg bg-zinc-100 dark:bg-zinc-900 disabled:opacity-40">
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="font-mono">
              {page + 1} / {pageCount}
            </span>
            <button type="button" disabled={page >= pageCount - 1} onClick={() => setPage((p) => p + 1)} className="p-1.5 rounded-lg bg-zinc-100 dark:bg-zinc-900 disabled:opacity-40">
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* ─── JENDELA DETAIL / EDIT ─── */}
      {editing && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" onClick={() => !saving && setEditing(null)}>
          <div
            className="w-full max-w-3xl max-h-[90vh] flex flex-col rounded-2xl bg-white dark:bg-[#0c0d14] border border-zinc-200 dark:border-zinc-800 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
              <h3 className="font-bold text-base text-zinc-900 dark:text-white flex items-center gap-2">
                {editing.row ? <Pencil className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
                {editing.row ? editing.row.data[NAMA_COL] || editing.row.key : `Tambah Apotek — ${editing.tab.label}`}
              </h3>
              <button type="button" onClick={() => !saving && setEditing(null)} className="text-zinc-400 hover:text-zinc-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 overflow-auto grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              {headers.map((h) => {
                const isKey = editing.tab.keyColumns.includes(h as DisplayColumn);
                const missing = !editing.tab.columnMap[h as DisplayColumn];
                const locked = missing || !editing.tab.editableInApp || !canEdit || formulaSet.has(h) || (Boolean(editing.row) && isKey);
                const reason = missing
                  ? "Kolom ini tidak ada di tab ini"
                  : formulaSet.has(h)
                  ? "Kolom rumus — otomatis dari sheet"
                  : Boolean(editing.row) && isKey
                  ? "ID baris — ubah di Google Sheet"
                  : !editing.tab.editableInApp
                  ? "Hanya bisa diubah di Google Sheet"
                  : !canEdit
                  ? "Anda tidak punya izin edit customer"
                  : "";
                const long = (form[h] || "").length > 60;
                return (
                  <label key={h} className={long ? "sm:col-span-2" : ""}>
                    <span className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                      {h} {!editing.row && (isKey || h === NAMA_COL) && <span className="text-rose-500">*</span>}
                    </span>
                    {long ? (
                      <textarea
                        value={form[h] || ""}
                        disabled={locked}
                        title={reason}
                        onChange={(e) => setForm((f) => ({ ...f, [h]: e.target.value }))}
                        rows={3}
                        className="w-full rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-[#070b13] px-2.5 py-2 text-zinc-900 dark:text-zinc-100 disabled:opacity-60"
                      />
                    ) : (
                      <input
                        value={form[h] || ""}
                        disabled={locked}
                        title={reason}
                        onChange={(e) => setForm((f) => ({ ...f, [h]: e.target.value }))}
                        className="w-full rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-[#070b13] px-2.5 py-2 text-zinc-900 dark:text-zinc-100 disabled:opacity-60"
                      />
                    )}
                    {locked && reason && <span className="text-[10px] text-zinc-400">{reason}</span>}
                  </label>
                );
              })}
            </div>
            <div className="p-4 border-t border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
              <div>
                {editing.row && onSelectCustomerForFilter && editing.row.data[NAMA_COL] && (
                  <button
                    type="button"
                    onClick={() => {
                      onSelectCustomerForFilter(editing.row!.data[NAMA_COL]);
                      setEditing(null);
                    }}
                    className="px-3 py-2 rounded-xl text-xs font-bold bg-zinc-100 dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300"
                  >
                    Lihat Faktur Apotek Ini
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => setEditing(null)} disabled={saving} className="px-3 py-2 rounded-xl text-xs font-bold bg-zinc-100 dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300">
                  Tutup
                </button>
                {editing.tab.editableInApp && canEdit && (
                  <button
                    type="button"
                    onClick={saveForm}
                    disabled={saving}
                    className="px-4 py-2 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white flex items-center gap-1.5 disabled:opacity-60"
                  >
                    {saving ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                    {saving ? "Menyimpan ke sheet..." : "Simpan"}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
