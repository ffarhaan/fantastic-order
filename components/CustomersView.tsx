"use client";

import { Component, ErrorInfo, ReactNode, useState, useEffect, useCallback, useRef, useMemo } from "react";
import { AppUser } from "@/components/LoginModal";
import {
  broadcastRealtimeSignal,
  subscribeToRealtimeSignal,
  isSuperAdminUser,
} from "@/lib/firestoreService";
import {
  getCachedMasterCustomers,
  saveCachedMasterCustomers,
  updateCachedCustomerRemarkInIDB,
  normalizeMasterCustomerDataset,
  CustomerRow,
  DashboardMetricRow,
  MasterCustomerDataset,
} from "@/lib/customerCache";
import {
  Building2,
  Search,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  X,
  Store,
  Pencil,
  Save,
  Check,
  FileSpreadsheet,
  Columns,
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  ExternalLink,
  ChevronDown,
  Layers,
  ArrowRight,
  Sparkles,
} from "lucide-react";
import * as XLSX from "xlsx";

export type CustomerTabKey =
  | "dashboard"
  | "mbi"
  | "mai"
  | "gabungan"
  | "double"
  | "single_mbi"
  | "single_mai";

export const CUSTOMER_TABS: {
  id: CustomerTabKey;
  label: string;
  shortLabel: string;
  icon: string;
  colorClass: string;
  activeClass: string;
  desc: string;
}[] = [
  {
    id: "dashboard",
    label: "Dashboard",
    shortLabel: "Dashboard",
    icon: "📊",
    colorClass: "text-indigo-500",
    activeClass: "bg-indigo-600 text-white shadow-md shadow-indigo-500/20",
    desc: "Ringkasan Eksekutif & Rekapitulasi Nasional",
  },
  {
    id: "mbi",
    label: "Master Customer MBI",
    shortLabel: "Master MBI",
    icon: "🔵",
    colorClass: "text-blue-500",
    activeClass: "bg-blue-600 text-white shadow-md shadow-blue-500/20",
    desc: "3.617 Pelanggan Resmi Gudang MBI",
  },
  {
    id: "mai",
    label: "Master Customer MAI",
    shortLabel: "Master MAI",
    icon: "🔴",
    colorClass: "text-rose-500",
    activeClass: "bg-rose-600 text-white shadow-md shadow-rose-500/20",
    desc: "4.540 Pelanggan Resmi Gudang MAI",
  },
  {
    id: "gabungan",
    label: "Customer MAI & MBI (Gabungan)",
    shortLabel: "MAI & MBI (Gabungan)",
    icon: "🏢",
    colorClass: "text-teal-500",
    activeClass: "bg-teal-600 text-white shadow-md shadow-teal-500/20",
    desc: "8.157 Total Registrasi Pelanggan (Kolom A-AB Saja)",
  },
  {
    id: "double",
    label: "Customer Double MAI & MBI",
    shortLabel: "Double MAI & MBI",
    icon: "🔄",
    colorClass: "text-emerald-500",
    activeClass: "bg-emerald-600 text-white shadow-md shadow-emerald-500/20",
    desc: "3.280 Pelanggan Terdaftar di Kedua Gudang",
  },
  {
    id: "single_mbi",
    label: "Single MBI",
    shortLabel: "Single MBI",
    icon: "🔹",
    colorClass: "text-sky-500",
    activeClass: "bg-sky-600 text-white shadow-md shadow-sky-500/20",
    desc: "337 Pelanggan Eksklusif Gudang MBI",
  },
  {
    id: "single_mai",
    label: "Single MAI",
    shortLabel: "Single MAI",
    icon: "🔸",
    colorClass: "text-amber-500",
    activeClass: "bg-amber-600 text-white shadow-md shadow-amber-500/20",
    desc: "1.275 Pelanggan Eksklusif Gudang MAI",
  },
];

export function formatIndonesianDate(val: any): string {
  if (!val || val === "-" || val === "null" || val === "undefined") return "-";
  const strVal = String(val).trim();
  if (!strVal || strVal === "-") return "-";

  const num = Number(strVal);
  if (!isNaN(num) && num > 20000 && num < 80000) {
    const d = new Date(Math.round((num - 25569) * 86400 * 1000));
    if (!isNaN(d.getTime())) {
      const day = String(d.getUTCDate()).padStart(2, "0");
      const monthNames = [
        "Januari", "Februari", "Maret", "April", "Mei", "Juni",
        "Juli", "Agustus", "September", "Oktober", "November", "Desember"
      ];
      const month = monthNames[d.getUTCMonth()];
      const year = d.getUTCFullYear();
      return `${day} ${month} ${year}`;
    }
  }

  const isoMatch = strVal.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    const year = isoMatch[1];
    const monthIdx = parseInt(isoMatch[2], 10) - 1;
    const day = String(parseInt(isoMatch[3], 10)).padStart(2, "0");
    const monthNames = [
      "Januari", "Februari", "Maret", "April", "Mei", "Juni",
      "Juli", "Agustus", "September", "Oktober", "November", "Desember"
    ];
    if (monthIdx >= 0 && monthIdx < 12) {
      return `${day} ${monthNames[monthIdx]} ${year}`;
    }
  }

  const dmyMatch = strVal.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (dmyMatch) {
    const day = String(parseInt(dmyMatch[1], 10)).padStart(2, "0");
    const monthIdx = parseInt(dmyMatch[2], 10) - 1;
    const year = dmyMatch[3];
    const monthNames = [
      "Januari", "Februari", "Maret", "April", "Mei", "Juni",
      "Juli", "Agustus", "September", "Oktober", "November", "Desember"
    ];
    if (monthIdx >= 0 && monthIdx < 12) {
      return `${day} ${monthNames[monthIdx]} ${year}`;
    }
  }

  return strVal;
}

export function getDaysUntilExpired(val: any): number | null {
  if (!val || val === "-" || val === "null" || val === "undefined") return null;
  const s = String(val).trim();
  if (!s || s === "-") return null;

  let d: Date | null = null;
  const num = Number(s);
  if (!isNaN(num) && num > 20000 && num < 80000) {
    d = new Date(Math.round((num - 25569) * 86400 * 1000));
  } else if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(s)) {
    d = new Date(s);
  } else if (/^\d{1,2}[-/]\d{1,2}[-/]\d{4}/.test(s)) {
    const parts = s.split(/[-/]/);
    d = new Date(Number(parts[2]), Number(parts[1]) - 1, Number(parts[0]));
  } else {
    const parsed = new Date(s);
    if (!isNaN(parsed.getTime())) d = parsed;
  }

  if (!d || isNaN(d.getTime())) return null;
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  d.setHours(0, 0, 0, 0);
  return Math.round((d.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
}

export const AUTHORIZED_COLUMNS = [
  { id: "id", label: "Customer ID", locked: true },
  { id: "oracle", label: "Oracle ID" },
  { id: "name", label: "Nama Apotek" },
  { id: "status", label: "Status Merchant" },
  { id: "remarks_dokumen", label: "Remarks Dokumen" },
  { id: "sia", label: "Masa Berlaku SIA" },
  { id: "sipa", label: "Masa Berlaku SIPA" },
  { id: "apj_name", label: "Nama APJ" },
  { id: "phone", label: "No Telp APJ" },
  { id: "address", label: "Default Billing Address" },
  { id: "remarks_apotek", label: "Remarks Apotek" },
];

interface CustomersViewProps {
  onSelectCustomerForFilter?: (name: string) => void;
  currentUser?: AppUser | null;
  initialTab?: CustomerTabKey;
}

function parseMasterCustomerPayload(json: any): MasterCustomerDataset | null {
  return normalizeMasterCustomerDataset(json);
}

class CustomersErrorBoundary extends Component<
  { children: ReactNode; onReset?: () => void },
  { hasError: boolean; errorMsg: string }
> {
  constructor(props: { children: ReactNode; onReset?: () => void }) {
    super(props);
    this.state = { hasError: false, errorMsg: "" };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, errorMsg: error?.message || "Terjadi kesalahan saat menampilkan Master Customer." };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[CustomersView ErrorBoundary]:", error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="p-6 rounded-2xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/20 text-center space-y-3">
          <AlertTriangle className="w-8 h-8 text-rose-500 mx-auto" />
          <div className="text-sm font-bold text-rose-800 dark:text-rose-200">
            Gagal merender tampilan Master Customer
          </div>
          <p className="text-xs text-rose-700/80 dark:text-rose-300/80 max-w-md mx-auto">
            {this.state.errorMsg}
          </p>
          <button
            type="button"
            onClick={() => {
              this.setState({ hasError: false, errorMsg: "" });
              this.props.onReset?.();
            }}
            className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Muat Ulang Master Customer</span>
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function CustomersView(props: CustomersViewProps) {
  const [resetKey, setResetKey] = useState(0);
  return (
    <CustomersErrorBoundary onReset={() => setResetKey((k) => k + 1)}>
      <CustomersViewContent key={resetKey} {...props} />
    </CustomersErrorBoundary>
  );
}

function CustomersViewContent({
  onSelectCustomerForFilter,
  currentUser,
  initialTab = "dashboard",
}: CustomersViewProps) {
  const isSuper = isSuperAdminUser(currentUser?.name) || isSuperAdminUser(currentUser?.email);
  const canEditCustomers = isSuper || Boolean(currentUser?.permissions?.can_edit_customers);

  // Active Tab
  const [activeTab, setActiveTab] = useState<CustomerTabKey>(initialTab);

  // Full In-Memory Master Dataset
  const [dataset, setDataset] = useState<MasterCustomerDataset | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncingBackground, setSyncingBackground] = useState(false);

  // Filters (Global across RAM)
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [remarksFilter, setRemarksFilter] = useState<string>("ALL");
  const [licenseFilter, setLicenseFilter] = useState<"ALL" | "EXPIRING" | "EXPIRED" | "SAFE">("ALL");

  // Pagination (0ms local RAM)
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(50);

  // Remarks edit dropdown state
  const [activeRemarkMenuId, setActiveRemarkMenuId] = useState<string | null>(null);
  const [savingRemarkId, setSavingRemarkId] = useState<string | null>(null);

  // Edit / Detail Modal state
  const [showEditModal, setShowEditModal] = useState(false);
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerRow | null>(null);
  const [editForm, setEditForm] = useState<Partial<CustomerRow> | null>(null);
  const [isSavingCust, setIsSavingCust] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Freeze & Column Visibility States
  const [freezeColLevel, setFreezeColLevel] = useState<string>(() => {
    if (typeof window !== "undefined") {
      return localStorage.getItem("cust_freeze_level_v3") || "1";
    }
    return "1";
  });
  const [hiddenCols, setHiddenCols] = useState<string[]>(() => {
    if (typeof window !== "undefined") {
      try {
        const saved = localStorage.getItem("cust_hidden_cols_v3");
        const parsed = saved ? JSON.parse(saved) : [];
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    }
    return [];
  });
  const [showColMenu, setShowColMenu] = useState(false);

  const isColVisible = (colId: string) => !hiddenCols.includes(colId);

  const handleToggleCol = (colId: string) => {
    setHiddenCols((prev) => {
      const next = prev.includes(colId) ? prev.filter((id) => id !== colId) : [...prev, colId];
      if (typeof window !== "undefined") {
        localStorage.setItem("cust_hidden_cols_v3", JSON.stringify(next));
      }
      return next;
    });
  };

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3500);
  }, []);

  // Debounce search input
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 150);
    return () => clearTimeout(timer);
  }, [search]);

  // Reset page to 0 on filter change
  useEffect(() => {
    setPage(0);
  }, [debouncedSearch, statusFilter, remarksFilter, licenseFilter, activeTab, pageSize]);

  // 1. Initial Load: IndexedDB First (< 15ms) + Static CDN Fetch (0 B Fast Origin Transfer)
  useEffect(() => {
    let isMounted = true;
    let currentSig = "";
    let lastSignalTs = 0;

    async function fetchCompactCustomerDataset(): Promise<MasterCustomerDataset | null> {
      try {
        const staticRes = await fetch("/data/master_customers_compact.json");
        if (staticRes.ok) {
          const parsed = parseMasterCustomerPayload(await staticRes.json());
          if (parsed) return parsed;
        }
      } catch {}
      const apiRes = await fetch("/api/tidb?action=customers&all=1");
      if (!apiRes.ok) return null;
      return parseMasterCustomerPayload(await apiRes.json());
    }

    async function loadData() {
      // Step A: Hydrate from IndexedDB immediately (0ms network cost!)
      const cached = await getCachedMasterCustomers();
      if (cached && isMounted) {
        currentSig = `${cached.version || ""}_${cached.generatedAt || ""}`;
        setDataset(cached);
        setLoading(false);
      }

      // Step B: Fetch fresh compact dataset in background from Static CDN (fallback API)
      try {
        if (!cached) setLoading(true);
        else setSyncingBackground(true);

        const parsedDataset = await fetchCompactCustomerDataset();
        if (parsedDataset && isMounted) {
          const nextSig = `${parsedDataset.version || ""}_${parsedDataset.generatedAt || ""}`;
          if (nextSig !== currentSig || !cached) {
            currentSig = nextSig;
            setDataset(parsedDataset);
            await saveCachedMasterCustomers(parsedDataset);
          }
        }
      } catch (err) {
        console.warn("[CustomersView background fetch error]:", err);
      } finally {
        if (isMounted) {
          setLoading(false);
          setSyncingBackground(false);
        }
      }
    }

    loadData();

    // Step C: Listen to Realtime Broadcast Signal (No focus listener!)
    const unsub = subscribeToRealtimeSignal("customers", async () => {
      const now = Date.now();
      if (now - lastSignalTs < 10000) return;
      lastSignalTs = now;
      try {
        const parsedDataset = await fetchCompactCustomerDataset();
        if (parsedDataset && isMounted) {
          const nextSig = `${parsedDataset.version || ""}_${parsedDataset.generatedAt || ""}`;
          if (nextSig !== currentSig) {
            currentSig = nextSig;
            setDataset(parsedDataset);
            await saveCachedMasterCustomers(parsedDataset);
          }
        }
      } catch {}
    });

    return () => {
      isMounted = false;
      unsub();
    };
  }, []);

  // Get raw list for the active data tab
  const activeTabRawRows = useMemo<CustomerRow[]>(() => {
    if (!dataset || !dataset.tabs) return [];
    switch (activeTab) {
      case "mbi":
        return dataset.tabs.mbi || [];
      case "mai":
        return dataset.tabs.mai || [];
      case "gabungan":
        return dataset.tabs.gabungan || [];
      case "double":
        return dataset.tabs.double || [];
      case "single_mbi":
        return dataset.tabs.singleMbi || [];
      case "single_mai":
        return dataset.tabs.singleMai || [];
      default:
        return [];
    }
  }, [dataset, activeTab]);

  // 3 KPI Cards: Computed GLOBALLY across the active tab's full dataset
  const { expiringCount, expiredCount, safeCount } = useMemo(() => {
    let exp = 0;
    let expired = 0;
    let safe = 0;
    for (const c of activeTabRawRows) {
      const sipaDays = getDaysUntilExpired(c.sipa_expired);
      const siaDays = getDaysUntilExpired(c.sia_expired);
      const isExp = (sipaDays !== null && sipaDays < 0) || (siaDays !== null && siaDays < 0);
      const isWarn =
        (sipaDays !== null && sipaDays >= 0 && sipaDays <= 90) ||
        (siaDays !== null && siaDays >= 0 && siaDays <= 90);
      if (isExp) expired++;
      else if (isWarn) exp++;
      else safe++;
    }
    return { expiringCount: exp, expiredCount: expired, safeCount: safe };
  }, [activeTabRawRows]);

  // Global In-Memory Filtered Rows (0ms response)
  const filteredCustomers = useMemo(() => {
    if (activeTab === "dashboard") return [];

    let list = activeTabRawRows;

    // Search query filter
    if (debouncedSearch) {
      const q = debouncedSearch.toLowerCase();
      list = list.filter((c) => {
        if (!c || typeof c !== "object") return false;
        return (
          (c.name && String(c.name).toLowerCase().includes(q)) ||
          (c.customer_id_oracle && String(c.customer_id_oracle).toLowerCase().includes(q)) ||
          (c.id && String(c.id).toLowerCase().includes(q)) ||
          (c.address && String(c.address).toLowerCase().includes(q)) ||
          (c.apj_name && String(c.apj_name).toLowerCase().includes(q)) ||
          (c.phone && String(c.phone).toLowerCase().includes(q)) ||
          (c.remarks_apotek && String(c.remarks_apotek).toLowerCase().includes(q))
        );
      });
    }

    // Status merchant filter
    if (statusFilter !== "ALL") {
      list = list.filter((c) => String(c?.status_merchant || "ACTIVE").toUpperCase() === statusFilter);
    }

    // Remarks Dokumen filter
    if (remarksFilter !== "ALL") {
      if (remarksFilter === "EMPTY") {
        list = list.filter((c) => !c.document_remarks || c.document_remarks === "-");
      } else {
        list = list.filter((c) => c.document_remarks === remarksFilter);
      }
    }

    // License legal warning filter (Global KPI card filter)
    if (licenseFilter === "EXPIRING") {
      list = list.filter((c) => {
        const sipaDays = getDaysUntilExpired(c.sipa_expired);
        const siaDays = getDaysUntilExpired(c.sia_expired);
        const isExp = (sipaDays !== null && sipaDays < 0) || (siaDays !== null && siaDays < 0);
        const isWarn =
          (sipaDays !== null && sipaDays >= 0 && sipaDays <= 90) ||
          (siaDays !== null && siaDays >= 0 && siaDays <= 90);
        return !isExp && isWarn;
      });
    } else if (licenseFilter === "EXPIRED") {
      list = list.filter((c) => {
        const sipaDays = getDaysUntilExpired(c.sipa_expired);
        const siaDays = getDaysUntilExpired(c.sia_expired);
        return (sipaDays !== null && sipaDays < 0) || (siaDays !== null && siaDays < 0);
      });
    } else if (licenseFilter === "SAFE") {
      list = list.filter((c) => {
        const sipaDays = getDaysUntilExpired(c.sipa_expired);
        const siaDays = getDaysUntilExpired(c.sia_expired);
        const isExp = (sipaDays !== null && sipaDays < 0) || (siaDays !== null && siaDays < 0);
        const isWarn =
          (sipaDays !== null && sipaDays >= 0 && sipaDays <= 90) ||
          (siaDays !== null && siaDays >= 0 && siaDays <= 90);
        return !isExp && !isWarn;
      });
    }

    return list;
  }, [activeTabRawRows, debouncedSearch, statusFilter, remarksFilter, licenseFilter, activeTab]);

  // Paginated Slice (0ms)
  const totalPages = Math.ceil(filteredCustomers.length / pageSize) || 1;
  const paginatedCustomers = useMemo(() => {
    const start = page * pageSize;
    return filteredCustomers.slice(start, start + pageSize);
  }, [filteredCustomers, page, pageSize]);

  // Handle Update Remarks Dokumen
  const handleUpdateRemarks = async (customer: CustomerRow, newRemarks: string) => {
    setActiveRemarkMenuId(null);
    setSavingRemarkId(customer.id);

    // Optimistic UI Update (<1ms)
    setDataset((prev) => {
      if (!prev || !prev.tabs) return prev;
      const nextTabs = { ...prev.tabs };
      const updateList = (list: CustomerRow[]) =>
        Array.isArray(list)
          ? list.map((item) =>
              item && (item.id === customer.id || item.customer_id_oracle === customer.customer_id_oracle)
                ? { ...item, document_remarks: newRemarks }
                : item
            )
          : [];

      nextTabs.mbi = updateList(nextTabs.mbi);
      nextTabs.mai = updateList(nextTabs.mai);
      nextTabs.gabungan = updateList(nextTabs.gabungan);
      nextTabs.double = updateList(nextTabs.double);
      nextTabs.singleMbi = updateList(nextTabs.singleMbi);
      nextTabs.singleMai = updateList(nextTabs.singleMai);

      return { ...prev, tabs: nextTabs };
    });

    // Update IndexedDB for local persistence
    await updateCachedCustomerRemarkInIDB(customer.id, newRemarks);

    // Save to backend TiDB in background
    try {
      await fetch("/api/tidb", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_customer_remarks",
          id: customer.id,
          customer_id_oracle: customer.customer_id_oracle,
          document_remarks: newRemarks,
        }),
      });
      showToast(`✓ Remarks "${customer.name}" diperbarui: ${newRemarks || "Kosong"}`);
    } catch (err) {
      console.warn("Update remarks backend warning:", err);
    } finally {
      setSavingRemarkId(null);
    }
  };

  // Export Excel
  const handleExportExcel = () => {
    try {
      const activeTabObj = CUSTOMER_TABS.find((t) => t.id === activeTab);
      const sheetTitle = activeTabObj?.label || "Master_Customer";
      const exportList = filteredCustomers.map((c, idx) => ({
        "No": idx + 1,
        "Customer ID": c.id || "-",
        "Oracle ID": c.customer_id_oracle || "-",
        "Nama Apotek": c.name || "-",
        "Status Merchant": c.status_merchant || "-",
        "Remarks Dokumen": c.document_remarks || "-",
        "Masa Berlaku SIA": formatIndonesianDate(c.sia_expired),
        "Masa Berlaku SIPA": formatIndonesianDate(c.sipa_expired),
        "Nama APJ": c.apj_name || "-",
        "No Telp APJ": c.phone || "-",
        "Default Billing Address": c.address || "-",
        "Remarks Apotek": c.remarks_apotek || "-",
      }));

      const ws = XLSX.utils.json_to_sheet(exportList);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, sheetTitle.slice(0, 31));
      XLSX.writeFile(wb, `${sheetTitle.replace(/[^a-zA-Z0-9_-]/g, "_")}_${new Date().toISOString().split("T")[0]}.xlsx`);
      showToast(`✓ Berhasil mengekspor ${exportList.length} data ke Excel!`);
    } catch (e) {
      console.error("Export error:", e);
      alert("Gagal mengekspor data Excel.");
    }
  };

  return (
    <div className="space-y-4">
      {/* Toast Notification */}
      {toastMsg && (
        <div className="fixed bottom-6 right-6 z-50 flex items-center gap-2 px-4 py-3 bg-zinc-900 text-white rounded-2xl shadow-2xl border border-zinc-700 animate-in fade-in slide-in-from-bottom-3 duration-200">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span className="text-xs font-semibold">{toastMsg}</span>
        </div>
      )}

      {/* ─── 7 TABS WORKSPACE NAVIGATION ─── */}
      <div className="p-2 rounded-2xl bg-white dark:bg-[#0c0d14] border border-zinc-200 dark:border-zinc-800 shadow-xs">
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          {CUSTOMER_TABS.map((tab) => {
            const isActive = activeTab === tab.id;
            let countBadge: number | string = 0;
            if (dataset) {
              if (tab.id === "dashboard") countBadge = "4.716";
              else if (tab.id === "mbi") countBadge = dataset.counts?.mbi || 3617;
              else if (tab.id === "mai") countBadge = dataset.counts?.mai || 4540;
              else if (tab.id === "gabungan") countBadge = dataset.counts?.gabungan || 8157;
              else if (tab.id === "double") countBadge = dataset.counts?.double || 3280;
              else if (tab.id === "single_mbi") countBadge = dataset.counts?.singleMbi || 337;
              else if (tab.id === "single_mai") countBadge = dataset.counts?.singleMai || 1275;
            }

            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setActiveTab(tab.id);
                  setLicenseFilter("ALL");
                }}
                className={`flex items-center gap-2 px-3 sm:px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  isActive
                    ? tab.activeClass
                    : "bg-zinc-100 dark:bg-zinc-900 text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white"
                }`}
                title={tab.desc}
              >
                <span>{tab.icon}</span>
                <span className="hidden sm:inline">{tab.label}</span>
                <span className="inline sm:hidden">{tab.shortLabel}</span>
                {countBadge !== 0 && (
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                      isActive
                        ? "bg-white/20 text-white"
                        : "bg-zinc-200 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300"
                    }`}
                  >
                    {typeof countBadge === "number" ? countBadge.toLocaleString("id-ID") : countBadge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* ─── TAB 1: EXECUTIVE DASHBOARD ─── */}
      {activeTab === "dashboard" && (
        <div className="space-y-4 animate-in fade-in duration-150">
          {/* 6 Executive Metric Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {/* Card 1: Master Nasional Unik */}
            <div className="p-4 rounded-2xl bg-gradient-to-br from-indigo-500/10 via-white to-white dark:from-indigo-950/30 dark:via-[#0c0d14] dark:to-[#0c0d14] border border-indigo-200 dark:border-indigo-900/60 shadow-xs">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-indigo-500" />
                  <span>Master Nasional Unik</span>
                </span>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border border-indigo-500/20">
                  Gabungan Bersih
                </span>
              </div>
              <div className="text-3xl font-black font-mono text-zinc-900 dark:text-white mt-2">
                4.716{" "}
                <span className="text-xs font-semibold text-zinc-500 font-sans">Apotek Unik</span>
              </div>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-1">
                Total seluruh apotek resmi se-Indonesia tanpa duplikasi cabang kembar.
              </p>
            </div>

            {/* Card 2: Double MBI & MAI */}
            <div className="p-4 rounded-2xl bg-gradient-to-br from-emerald-500/10 via-white to-white dark:from-emerald-950/30 dark:via-[#0c0d14] dark:to-[#0c0d14] border border-emerald-200 dark:border-emerald-900/60 shadow-xs">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                  <span>🔄</span>
                  <span>Customer Double (Overlap)</span>
                </span>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20">
                  68.4% Belanja Kedua Gudang
                </span>
              </div>
              <div className="text-3xl font-black font-mono text-emerald-600 dark:text-emerald-400 mt-2">
                3.226{" "}
                <span className="text-xs font-semibold text-zinc-500 font-sans">Apotek Kembar</span>
              </div>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-1">
                Apotek dengan ID Oracle identik yang aktif belanja di gudang MBI &amp; MAI.
              </p>
            </div>

            {/* Card 3: Master Customer MBI */}
            <div className="p-4 rounded-2xl bg-gradient-to-br from-blue-500/10 via-white to-white dark:from-blue-950/30 dark:via-[#0c0d14] dark:to-[#0c0d14] border border-blue-200 dark:border-blue-900/60 shadow-xs">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400 flex items-center gap-1.5">
                  <span>🔵</span>
                  <span>Master Customer MBI</span>
                </span>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-blue-500/10 text-blue-700 dark:text-blue-300 border border-blue-500/20">
                  Gudang MBI
                </span>
              </div>
              <div className="text-3xl font-black font-mono text-blue-600 dark:text-blue-400 mt-2">
                3.563{" "}
                <span className="text-xs font-semibold text-zinc-500 font-sans">Apotek (3.617 Baris)</span>
              </div>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-1">
                Master data resmi pelanggan gudang MBI (Data Pelanggan MBI.xlsx).
              </p>
            </div>

            {/* Card 4: Master Customer MAI */}
            <div className="p-4 rounded-2xl bg-gradient-to-br from-rose-500/10 via-white to-white dark:from-rose-950/30 dark:via-[#0c0d14] dark:to-[#0c0d14] border border-rose-200 dark:border-rose-900/60 shadow-xs">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-rose-600 dark:text-rose-400 flex items-center gap-1.5">
                  <span>🔴</span>
                  <span>Master Customer MAI</span>
                </span>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-500/10 text-rose-700 dark:text-rose-300 border border-rose-500/20">
                  Gudang MAI
                </span>
              </div>
              <div className="text-3xl font-black font-mono text-rose-600 dark:text-rose-400 mt-2">
                4.378{" "}
                <span className="text-xs font-semibold text-zinc-500 font-sans">Apotek (4.540 Baris)</span>
              </div>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-1">
                Master data resmi pelanggan gudang MAI (KELENGKAPAN DATA CUSTOMER MAI.xlsx).
              </p>
            </div>

            {/* Card 5: Single MBI */}
            <div className="p-4 rounded-2xl bg-gradient-to-br from-sky-500/10 via-white to-white dark:from-sky-950/30 dark:via-[#0c0d14] dark:to-[#0c0d14] border border-sky-200 dark:border-sky-900/60 shadow-xs">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-sky-600 dark:text-sky-400 flex items-center gap-1.5">
                  <span>🔹</span>
                  <span>Single MBI Saja</span>
                </span>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-sky-500/10 text-sky-700 dark:text-sky-300 border border-sky-500/20">
                  Eksklusif MBI
                </span>
              </div>
              <div className="text-3xl font-black font-mono text-sky-600 dark:text-sky-400 mt-2">
                337{" "}
                <span className="text-xs font-semibold text-zinc-500 font-sans">Apotek Eksklusif</span>
              </div>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-1">
                Customer yang HANYA terdaftar dan belanja di gudang MBI.
              </p>
            </div>

            {/* Card 6: Single MAI */}
            <div className="p-4 rounded-2xl bg-gradient-to-br from-amber-500/10 via-white to-white dark:from-amber-950/30 dark:via-[#0c0d14] dark:to-[#0c0d14] border border-amber-200 dark:border-amber-900/60 shadow-xs">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-400 flex items-center gap-1.5">
                  <span>🔸</span>
                  <span>Single MAI Saja</span>
                </span>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/20">
                  Eksklusif MAI
                </span>
              </div>
              <div className="text-3xl font-black font-mono text-amber-600 dark:text-amber-400 mt-2">
                1.152{" "}
                <span className="text-xs font-semibold text-zinc-500 font-sans">Apotek Eksklusif</span>
              </div>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-1">
                Customer yang HANYA terdaftar dan belanja di gudang MAI.
              </p>
            </div>
          </div>

          {/* Business Analysis Banner */}
          <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-900 dark:text-amber-200 text-xs sm:text-sm font-semibold flex items-center gap-3">
            <span className="text-xl shrink-0">💡</span>
            <div>
              <span className="font-black uppercase tracking-wider text-amber-700 dark:text-amber-300 mr-2">
                ANALISIS BISNIS:
              </span>
              Dari total <strong>4.716 apotek unik</strong> se-Indonesia, sebanyak{" "}
              <strong className="text-emerald-700 dark:text-emerald-300">3.226 apotek (68.4%)</strong> aktif di kedua gudang (MBI &amp; MAI). Sebanyak <strong>1.152 apotek</strong> eksklusif MAI dan <strong>337 apotek</strong> eksklusif MBI.
            </div>
          </div>

          {/* Executive Summary Table */}
          <div className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#0c0d14] overflow-hidden shadow-xs">
            <div className="p-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-zinc-900 dark:text-white flex items-center gap-2">
                  <span>📋</span>
                  <span>Rekapitulasi Pelanggan &amp; Cakupan Gudang</span>
                </h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                  Struktur komparasi resmi data master pelanggan MBI &amp; MAI
                </p>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-zinc-100 dark:bg-zinc-900 border-b border-zinc-200 dark:border-zinc-800 text-[11px] font-bold text-zinc-700 dark:text-zinc-300 uppercase tracking-wider">
                    <th className="py-3 px-4 w-12 text-center">No</th>
                    <th className="py-3 px-4 min-w-[200px]">Nama Tab / Sheet</th>
                    <th className="py-3 px-4 text-center min-w-[120px]">Total Pelanggan</th>
                    <th className="py-3 px-4 min-w-[140px]">Cakupan Gudang</th>
                    <th className="py-3 px-4 min-w-[150px]">Status Data</th>
                    <th className="py-3 px-4 min-w-[260px]">Keterangan Detail</th>
                    <th className="py-3 px-4 text-center w-28">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800 font-medium">
                  {[
                    {
                      no: 1,
                      tab: "gabungan",
                      title: "CUSTOMER MAI & MBI (pisah)",
                      total: "4.716",
                      gudang: "Gabungan MBI + MAI",
                      status: "Master Nasional (Unik)",
                      desc: "Seluruh apotek unik MBI & MAI tanpa duplikasi cabang kembar (Hanya kolom A-AB)",
                      badgeColor: "bg-teal-500/10 text-teal-700 dark:text-teal-300 border-teal-500/20",
                    },
                    {
                      no: 2,
                      tab: "double",
                      title: "CUSTOMER DOUBLE MAI & MBI",
                      total: "3.226",
                      gudang: "Kedua Gudang (Overlap)",
                      status: "Pelanggan Kembar",
                      desc: "Apotek yang sama persis (ID Oracle identik) belanja di kedua gudang",
                      badgeColor: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20",
                    },
                    {
                      no: 3,
                      tab: "mbi",
                      title: "MASTER CUSTOMER MBI",
                      total: "3.563",
                      gudang: "Gudang MBI",
                      status: "Master Asli MBI",
                      desc: "Master data resmi pelanggan gudang MBI (3.617 baris registrasi)",
                      badgeColor: "bg-blue-500/10 text-blue-700 dark:text-blue-300 border-blue-500/20",
                    },
                    {
                      no: 4,
                      tab: "mai",
                      title: "MASTER CUSTOMER MAI",
                      total: "4.378",
                      gudang: "Gudang MAI",
                      status: "Master Asli MAI",
                      desc: "Master data resmi pelanggan gudang MAI (4.540 baris registrasi)",
                      badgeColor: "bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/20",
                    },
                    {
                      no: 5,
                      tab: "single_mbi",
                      title: "SINGLE MBI",
                      total: "337",
                      gudang: "Gudang MBI Saja",
                      status: "Eksklusif MBI",
                      desc: "Customer yang HANYA terdaftar dan belanja di gudang MBI",
                      badgeColor: "bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/20",
                    },
                    {
                      no: 6,
                      tab: "single_mai",
                      title: "SINGLE MAI",
                      total: "1.152",
                      gudang: "Gudang MAI Saja",
                      status: "Eksklusif MAI",
                      desc: "Customer yang HANYA terdaftar dan belanja di gudang MAI",
                      badgeColor: "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20",
                    },
                  ].map((row) => (
                    <tr key={row.no} className="hover:bg-zinc-50 dark:hover:bg-zinc-900/50 transition-colors">
                      <td className="py-3 px-4 text-center font-bold text-zinc-500">{row.no}</td>
                      <td className="py-3 px-4 font-bold text-zinc-900 dark:text-white flex items-center gap-2">
                        <span>{row.title}</span>
                      </td>
                      <td className="py-3 px-4 text-center">
                        <span className={`px-2.5 py-0.5 rounded-full font-mono font-bold text-xs border ${row.badgeColor}`}>
                          {row.total} Pelanggan
                        </span>
                      </td>
                      <td className="py-3 px-4 text-zinc-700 dark:text-zinc-300">{row.gudang}</td>
                      <td className="py-3 px-4">
                        <span className="font-semibold text-zinc-800 dark:text-zinc-200">{row.status}</span>
                      </td>
                      <td className="py-3 px-4 text-zinc-600 dark:text-zinc-400 text-xs">{row.desc}</td>
                      <td className="py-3 px-4 text-center">
                        <button
                          type="button"
                          onClick={() => setActiveTab(row.tab as CustomerTabKey)}
                          className="px-2.5 py-1 rounded-lg text-xs font-bold bg-indigo-50 hover:bg-indigo-100 dark:bg-indigo-950/60 dark:hover:bg-indigo-900 text-indigo-600 dark:text-indigo-400 border border-indigo-200 dark:border-indigo-800 flex items-center justify-center gap-1 mx-auto transition-all cursor-pointer"
                        >
                          <span>Buka</span>
                          <ArrowRight className="w-3 h-3" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ─── TABS 2-7: DATA GRID VIEW ─── */}
      {activeTab !== "dashboard" && (
        <div className="space-y-4 animate-in fade-in duration-150">
          {/* ─── 3 KPI CARDS: COMPUTED GLOBALLY OVER FULL ACTIVE TAB DATASET ─── */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {/* Card 1: Mau Habis (≤ 90 Hari) */}
            <button
              type="button"
              onClick={() => setLicenseFilter(licenseFilter === "EXPIRING" ? "ALL" : "EXPIRING")}
              className={`p-3 rounded-2xl border text-left transition-all cursor-pointer shadow-xs flex flex-col justify-between ${
                licenseFilter === "EXPIRING"
                  ? "bg-amber-500/20 border-amber-500 ring-2 ring-amber-400/50"
                  : "bg-amber-500/10 border-amber-500/30 hover:border-amber-400/60 dark:bg-amber-950/20"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-black uppercase tracking-wider text-amber-700 dark:text-amber-300 flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-amber-500" />
                  <span>SIA / SIPA Mau Habis</span>
                </span>
                <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-800 dark:text-amber-200 border border-amber-500/30">
                  ≤ 90 Hari
                </span>
              </div>
              <div className="mt-2 flex items-baseline justify-between">
                <div className="text-2xl font-black font-mono text-amber-600 dark:text-amber-400">
                  {expiringCount}{" "}
                  <span className="text-xs font-semibold text-zinc-500 font-sans">Apotek Terdaftar</span>
                </div>
                <span className="text-[10px] font-bold text-amber-700 dark:text-amber-300 hover:underline">
                  {licenseFilter === "EXPIRING" ? "● Aktif Filter" : "Klik untuk Filter ↗"}
                </span>
              </div>
            </button>

            {/* Card 2: Sudah Expired */}
            <button
              type="button"
              onClick={() => setLicenseFilter(licenseFilter === "EXPIRED" ? "ALL" : "EXPIRED")}
              className={`p-3 rounded-2xl border text-left transition-all cursor-pointer shadow-xs flex flex-col justify-between ${
                licenseFilter === "EXPIRED"
                  ? "bg-rose-500/20 border-rose-500 ring-2 ring-rose-400/50"
                  : "bg-rose-500/10 border-rose-500/30 hover:border-rose-400/60 dark:bg-rose-950/20"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-black uppercase tracking-wider text-rose-700 dark:text-rose-300 flex items-center gap-1.5">
                  <XCircle className="w-4 h-4 text-rose-500" />
                  <span>Izin Sudah Expired</span>
                </span>
                <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-800 dark:text-rose-200 border border-rose-500/30">
                  Lewat Tanggal
                </span>
              </div>
              <div className="mt-2 flex items-baseline justify-between">
                <div className="text-2xl font-black font-mono text-rose-600 dark:text-rose-400">
                  {expiredCount}{" "}
                  <span className="text-xs font-semibold text-zinc-500 font-sans">Apotek Terdaftar</span>
                </div>
                <span className="text-[10px] font-bold text-rose-700 dark:text-rose-300 hover:underline">
                  {licenseFilter === "EXPIRED" ? "● Aktif Filter" : "Klik untuk Filter ↗"}
                </span>
              </div>
            </button>

            {/* Card 3: Izin Aktif Aman */}
            <button
              type="button"
              onClick={() => setLicenseFilter(licenseFilter === "SAFE" ? "ALL" : "SAFE")}
              className={`p-3 rounded-2xl border text-left transition-all cursor-pointer shadow-xs flex flex-col justify-between ${
                licenseFilter === "SAFE"
                  ? "bg-emerald-500/20 border-emerald-500 ring-2 ring-emerald-400/50"
                  : "bg-emerald-500/10 border-emerald-500/30 hover:border-emerald-400/60 dark:bg-emerald-950/20"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-black uppercase tracking-wider text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                  <span>Izin Aktif Aman</span>
                </span>
                <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-800 dark:text-emerald-200 border border-emerald-500/30">
                  Masa Berlaku Aman
                </span>
              </div>
              <div className="mt-2 flex items-baseline justify-between">
                <div className="text-2xl font-black font-mono text-emerald-600 dark:text-emerald-400">
                  {safeCount}{" "}
                  <span className="text-xs font-semibold text-zinc-500 font-sans">Apotek Terdaftar</span>
                </div>
                <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300 hover:underline">
                  {licenseFilter === "SAFE" ? "● Aktif Filter" : "Klik untuk Filter ↗"}
                </span>
              </div>
            </button>
          </div>

          {/* ─── Search & Command Bar ─── */}
          <div className="rounded-2xl p-2.5 sm:p-3 bg-white dark:bg-[#0c121f]/90 border border-zinc-200 dark:border-zinc-800/80 shadow-xs flex flex-wrap gap-2.5 items-center justify-between">
            {/* Search Input */}
            <div className="flex items-center gap-2 w-full sm:w-auto sm:flex-1 min-w-0">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Cari Nama Apotek, Oracle ID, ID Customer, atau Nama APJ..."
                  className="w-full bg-zinc-50 dark:bg-[#070b13] border border-zinc-200 dark:border-zinc-700/60 rounded-xl pl-10 pr-9 py-2 text-xs sm:text-sm text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 dark:placeholder-zinc-500 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition-all"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch("")}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

            {/* Filter Dropdowns & Controls */}
            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto justify-end">
              {/* Remarks Dokumen Filter */}
              <select
                value={remarksFilter}
                onChange={(e) => setRemarksFilter(e.target.value)}
                className="bg-zinc-50 dark:bg-[#070b13] border border-zinc-200 dark:border-zinc-700/60 rounded-xl px-2.5 py-2 text-xs text-zinc-700 dark:text-zinc-300 font-semibold focus:outline-none focus:border-indigo-500"
              >
                <option value="ALL">Semua Remarks Dokumen</option>
                <option value="Hardcopy Belum Ada">⚠️ Hardcopy Belum Ada</option>
                <option value="Done">✅ Done</option>
                <option value="EMPTY">Belum Diisi (-)</option>
              </select>

              {/* Status Merchant Filter */}
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="bg-zinc-50 dark:bg-[#070b13] border border-zinc-200 dark:border-zinc-700/60 rounded-xl px-2.5 py-2 text-xs text-zinc-700 dark:text-zinc-300 font-semibold focus:outline-none focus:border-indigo-500"
              >
                <option value="ALL">Semua Status Merchant</option>
                <option value="ACTIVE">ACTIVE Saja</option>
                <option value="INACTIVE">INACTIVE Saja</option>
              </select>

              {/* Page Size Selector */}
              <select
                value={pageSize}
                onChange={(e) => setPageSize(Number(e.target.value))}
                className="bg-zinc-50 dark:bg-[#070b13] border border-zinc-200 dark:border-zinc-700/60 rounded-xl px-2.5 py-2 text-xs text-zinc-700 dark:text-zinc-300 font-semibold focus:outline-none focus:border-indigo-500"
              >
                <option value="25">25 / hal</option>
                <option value="50">50 / hal</option>
                <option value="100">100 / hal</option>
                <option value="200">200 / hal</option>
              </select>

              {/* Export Excel Button */}
              <button
                type="button"
                onClick={handleExportExcel}
                disabled={filteredCustomers.length === 0}
                className="px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-xs transition-colors cursor-pointer disabled:opacity-50"
                title="Ekspor Data Tampil ke Excel"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>Ekspor Excel</span>
              </button>
            </div>
          </div>

          {/* ─── Master Customer Data Grid ─── */}
          <div className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#0a0f1c] overflow-hidden shadow-xs">
            <div className="overflow-x-auto w-full">
              <table className="w-full text-left text-xs border-collapse min-w-[1100px]">
                <thead>
                  <tr className="bg-zinc-100 dark:bg-[#070b14] border-b border-zinc-200 dark:border-zinc-800 text-[11px] font-bold text-zinc-700 dark:text-zinc-300 uppercase tracking-wider select-none">
                    <th className="py-3 px-3 w-12 text-center border-r border-zinc-200 dark:border-zinc-800">#</th>
                    <th className="py-3 px-3.5 w-28 whitespace-nowrap border-r border-zinc-200 dark:border-zinc-800">
                      Customer ID
                    </th>
                    <th className="py-3 px-3 w-32 whitespace-nowrap border-r border-zinc-200 dark:border-zinc-800">
                      Oracle ID
                    </th>
                    <th className="py-3 px-4 min-w-[240px] border-r border-zinc-200 dark:border-zinc-800">
                      Nama Apotek
                    </th>
                    <th className="py-3 px-3 w-28 text-center whitespace-nowrap border-r border-zinc-200 dark:border-zinc-800">
                      Status Merchant
                    </th>
                    <th className="py-3 px-3.5 min-w-[160px] text-center whitespace-nowrap border-r border-zinc-200 dark:border-zinc-800 bg-indigo-50/50 dark:bg-indigo-950/20">
                      Remarks Dokumen
                    </th>
                    <th className="py-3 px-3 w-36 whitespace-nowrap text-center border-r border-zinc-200 dark:border-zinc-800">
                      Masa Berlaku SIA
                    </th>
                    <th className="py-3 px-3 w-36 whitespace-nowrap text-center border-r border-zinc-200 dark:border-zinc-800">
                      Masa Berlaku SIPA
                    </th>
                    <th className="py-3 px-3.5 min-w-[160px] border-r border-zinc-200 dark:border-zinc-800">
                      Nama APJ
                    </th>
                    <th className="py-3 px-3 w-32 border-r border-zinc-200 dark:border-zinc-800">
                      No Telp APJ
                    </th>
                    <th className="py-3 px-4 min-w-[240px] border-r border-zinc-200 dark:border-zinc-800">
                      Default Billing Address
                    </th>
                    <th className="py-3 px-3 min-w-[140px] border-r border-zinc-200 dark:border-zinc-800">
                      Remarks Apotek
                    </th>
                    <th className="py-3 px-3 w-16 text-center sticky right-0 z-20 bg-zinc-100 dark:bg-[#070b14] border-l border-zinc-200 dark:border-zinc-800 shadow-[-3px_0_6px_rgba(0,0,0,0.06)]">
                      Aksi
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200/80 dark:divide-zinc-800/50 bg-white dark:bg-[#0a0f1c]">
                  {loading && paginatedCustomers.length === 0 ? (
                    <tr>
                      <td colSpan={13} className="py-16 text-center text-zinc-400">
                        <RefreshCw className="w-7 h-7 animate-spin mx-auto text-indigo-500 mb-2" />
                        <span className="font-semibold text-sm">Memuat Data Master Customer...</span>
                      </td>
                    </tr>
                  ) : paginatedCustomers.length === 0 ? (
                    <tr>
                      <td colSpan={13} className="py-16 text-center text-zinc-500">
                        <Building2 className="w-10 h-10 mx-auto text-blue-500 mb-3 opacity-60" />
                        <p className="font-bold text-base text-zinc-800 dark:text-zinc-200">
                          Tidak ada apotek yang cocok
                        </p>
                        <p className="text-xs text-zinc-500 mt-1 max-w-md mx-auto">
                          {licenseFilter !== "ALL"
                            ? "Tidak ada apotek dengan kriteria peringatan izin yang dipilih."
                            : "Coba gunakan kata kunci pencarian lain atau reset filter."}
                        </p>
                      </td>
                    </tr>
                  ) : (
                    paginatedCustomers.map((c, idx) => {
                      const rowId = String(c?.id || "-");
                      const rowNum = page * pageSize + idx + 1;
                      const siaDays = getDaysUntilExpired(c?.sia_expired);
                      const sipaDays = getDaysUntilExpired(c?.sipa_expired);

                      return (
                        <tr
                          key={c?._id || `${rowId}_${idx}`}
                          className="hover:bg-zinc-50/80 dark:hover:bg-zinc-900/40 transition-colors"
                        >
                          {/* Row Number */}
                          <td className="py-2.5 px-3 text-center font-mono text-[11px] text-zinc-400 border-r border-zinc-200 dark:border-zinc-800">
                            {rowNum}
                          </td>

                          {/* Customer ID */}
                          <td className="py-2.5 px-3.5 whitespace-nowrap font-mono font-bold text-zinc-900 dark:text-zinc-100 border-r border-zinc-200 dark:border-zinc-800">
                            {rowId}
                          </td>

                          {/* Oracle ID */}
                          <td className="py-2.5 px-3 whitespace-nowrap font-mono text-zinc-600 dark:text-zinc-300 border-r border-zinc-200 dark:border-zinc-800">
                            {c?.customer_id_oracle || "-"}
                          </td>

                          {/* Nama Apotek */}
                          <td className="py-2.5 px-4 font-bold text-zinc-900 dark:text-zinc-100 border-r border-zinc-200 dark:border-zinc-800">
                            <div className="flex items-center gap-1.5">
                              <span>{c?.name || "-"}</span>
                              {rowId.startsWith("C.") && (
                                <span className="text-[9px] font-black px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border border-blue-300 dark:border-blue-800">
                                  MBI
                                </span>
                              )}
                              {rowId.startsWith("CMAI") && (
                                <span className="text-[9px] font-black px-1.5 py-0.5 rounded bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border border-rose-300 dark:border-rose-800">
                                  MAI
                                </span>
                              )}
                            </div>
                          </td>

                          {/* Status Merchant */}
                          <td className="py-2.5 px-3 text-center whitespace-nowrap border-r border-zinc-200 dark:border-zinc-800">
                            <span
                              className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-bold ${
                                (c.status_merchant || "ACTIVE") === "ACTIVE"
                                  ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30"
                                  : "bg-rose-500/15 text-rose-600 dark:text-rose-400 border border-rose-500/30"
                              }`}
                            >
                              <span
                                className={`w-1.5 h-1.5 rounded-full ${
                                  (c.status_merchant || "ACTIVE") === "ACTIVE" ? "bg-emerald-500" : "bg-rose-500"
                                }`}
                              />
                              {c.status_merchant || "ACTIVE"}
                            </span>
                          </td>

                          {/* Remarks Dokumen (Interactive Dropdown) */}
                          <td className="py-2 px-3 text-center whitespace-nowrap border-r border-zinc-200 dark:border-zinc-800 relative bg-indigo-50/20 dark:bg-indigo-950/10">
                            <div className="relative inline-block">
                              <button
                                type="button"
                                onClick={() =>
                                  canEditCustomers &&
                                  setActiveRemarkMenuId(activeRemarkMenuId === c.id ? null : c.id)
                                }
                                disabled={!canEditCustomers || savingRemarkId === c.id}
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[10px] font-bold transition-all border shadow-2xs ${
                                  c.document_remarks === "Done"
                                    ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/40"
                                    : c.document_remarks === "Hardcopy Belum Ada"
                                    ? "bg-amber-500/15 text-amber-800 dark:text-amber-200 border-amber-500/40"
                                    : "bg-zinc-100 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400 border-zinc-300 dark:border-zinc-700"
                                } ${canEditCustomers ? "cursor-pointer hover:opacity-85" : "cursor-default"}`}
                                title={canEditCustomers ? "Klik untuk ubah Remarks Dokumen" : undefined}
                              >
                                {savingRemarkId === c.id ? (
                                  <RefreshCw className="w-3 h-3 animate-spin text-zinc-500" />
                                ) : c.document_remarks === "Done" ? (
                                  <Check className="w-3 h-3 text-emerald-500" />
                                ) : c.document_remarks === "Hardcopy Belum Ada" ? (
                                  <AlertTriangle className="w-3 h-3 text-amber-500" />
                                ) : null}
                                <span>{c.document_remarks || "Belum Diisi"}</span>
                                {canEditCustomers && <ChevronDown className="w-2.5 h-2.5 opacity-60" />}
                              </button>

                              {/* Dropdown Menu */}
                              {activeRemarkMenuId === c.id && (
                                <>
                                  <div
                                    className="fixed inset-0 z-40"
                                    onClick={() => setActiveRemarkMenuId(null)}
                                  />
                                  <div className="absolute left-1/2 -translate-x-1/2 top-full mt-1 z-50 w-44 rounded-xl bg-white dark:bg-[#0c1222] border border-zinc-200 dark:border-zinc-700 shadow-xl p-1.5 text-xs text-left space-y-1">
                                    <div className="px-2 py-1 text-[10px] font-bold uppercase text-zinc-400 border-b border-zinc-100 dark:border-zinc-800">
                                      Remarks Dokumen
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => handleUpdateRemarks(c, "Hardcopy Belum Ada")}
                                      className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 font-semibold cursor-pointer"
                                    >
                                      <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                                      <span>Hardcopy Belum Ada</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleUpdateRemarks(c, "Done")}
                                      className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 font-semibold cursor-pointer"
                                    >
                                      <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                                      <span>Done</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleUpdateRemarks(c, "")}
                                      className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 font-medium cursor-pointer"
                                    >
                                      <X className="w-3.5 h-3.5 shrink-0" />
                                      <span>Reset (Kosong)</span>
                                    </button>
                                  </div>
                                </>
                              )}
                            </div>
                          </td>

                          {/* Masa Berlaku SIA */}
                          <td className="py-2.5 px-3 whitespace-nowrap text-center font-medium border-r border-zinc-200 dark:border-zinc-800">
                            <div className="flex flex-col items-center gap-0.5">
                              <span className="font-mono text-[11px] text-zinc-800 dark:text-zinc-300">
                                {formatIndonesianDate(c.sia_expired)}
                              </span>
                              {(() => {
                                if (siaDays === null) return null;
                                if (siaDays < 0) {
                                  return (
                                    <span className="text-[9px] font-bold px-1.5 py-0.2 rounded bg-rose-500/15 text-rose-600 dark:text-rose-400 border border-rose-500/30">
                                      Expired ({Math.abs(siaDays)} hari)
                                    </span>
                                  );
                                }
                                if (siaDays <= 90) {
                                  return (
                                    <span className="text-[9px] font-bold px-1.5 py-0.2 rounded bg-amber-500/15 text-amber-700 dark:text-amber-400 border border-amber-500/30">
                                      Mau Habis ({siaDays} hari)
                                    </span>
                                  );
                                }
                                return (
                                  <span className="text-[9px] font-medium text-emerald-600 dark:text-emerald-400">
                                    Aman ({siaDays} hari)
                                  </span>
                                );
                              })()}
                            </div>
                          </td>

                          {/* Masa Berlaku SIPA */}
                          <td className="py-2.5 px-3 whitespace-nowrap text-center font-medium border-r border-zinc-200 dark:border-zinc-800">
                            <div className="flex flex-col items-center gap-0.5">
                              <span className="font-mono text-[11px] text-zinc-800 dark:text-zinc-300">
                                {formatIndonesianDate(c.sipa_expired)}
                              </span>
                              {(() => {
                                if (sipaDays === null) return null;
                                if (sipaDays < 0) {
                                  return (
                                    <span className="text-[9px] font-bold px-1.5 py-0.2 rounded bg-rose-500/15 text-rose-600 dark:text-rose-400 border border-rose-500/30">
                                      Expired ({Math.abs(sipaDays)} hari)
                                    </span>
                                  );
                                }
                                if (sipaDays <= 90) {
                                  return (
                                    <span className="text-[9px] font-bold px-1.5 py-0.2 rounded bg-amber-500/15 text-amber-700 dark:text-amber-400 border border-amber-500/30">
                                      Mau Habis ({sipaDays} hari)
                                    </span>
                                  );
                                }
                                return (
                                  <span className="text-[9px] font-medium text-emerald-600 dark:text-emerald-400">
                                    Aman ({sipaDays} hari)
                                  </span>
                                );
                              })()}
                            </div>
                          </td>

                          {/* Nama APJ */}
                          <td className="py-2.5 px-3.5 border-r border-zinc-200 dark:border-zinc-800 text-zinc-800 dark:text-zinc-200">
                            {c.apj_name || "-"}
                          </td>

                          {/* No Telp APJ */}
                          <td className="py-2.5 px-3 whitespace-nowrap font-mono text-[11px] text-zinc-600 dark:text-zinc-300 border-r border-zinc-200 dark:border-zinc-800">
                            {c.phone || "-"}
                          </td>

                          {/* Default Billing Address */}
                          <td className="py-2.5 px-4 max-w-[280px] border-r border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300">
                            <div className="line-clamp-2" title={c.address}>
                              {c.address || "-"}
                            </div>
                          </td>

                          {/* Remarks Apotek */}
                          <td className="py-2.5 px-3 text-zinc-600 dark:text-zinc-400 border-r border-zinc-200 dark:border-zinc-800">
                            <div className="line-clamp-2" title={c.remarks_apotek}>
                              {c.remarks_apotek || "-"}
                            </div>
                          </td>

                          {/* Action Button */}
                          <td className="py-2.5 px-3 text-center sticky right-0 z-20 bg-white dark:bg-[#0a0f1c] border-l border-zinc-200 dark:border-zinc-800 shadow-[-3px_0_6px_rgba(0,0,0,0.06)]">
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedCustomer(c);
                                setEditForm({ ...c });
                                setShowEditModal(true);
                              }}
                              className="p-1.5 rounded-lg bg-zinc-100 hover:bg-zinc-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-300 transition-colors cursor-pointer"
                              title="Lihat Detail Customer"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination Controls */}
            <div className="p-3 bg-zinc-50 dark:bg-[#070b14] border-t border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="text-zinc-500 dark:text-zinc-400 font-medium">
                Menampilkan{" "}
                <span className="font-bold text-zinc-900 dark:text-white">
                  {filteredCustomers.length > 0 ? page * pageSize + 1 : 0}
                </span>{" "}
                s/d{" "}
                <span className="font-bold text-zinc-900 dark:text-white">
                  {Math.min((page + 1) * pageSize, filteredCustomers.length)}
                </span>{" "}
                dari{" "}
                <span className="font-bold text-zinc-900 dark:text-white">
                  {filteredCustomers.length.toLocaleString("id-ID")}
                </span>{" "}
                apotek
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  disabled={page === 0}
                  className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 font-bold disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer hover:bg-zinc-100 dark:hover:bg-zinc-800"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="px-3 font-semibold text-zinc-700 dark:text-zinc-300">
                  Hal {page + 1} / {totalPages}
                </span>
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                  disabled={page >= totalPages - 1}
                  className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 font-bold disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer hover:bg-zinc-100 dark:hover:bg-zinc-800"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ─── Detail & Edit Customer Modal ─── */}
      {showEditModal && editForm && selectedCustomer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="relative w-full max-w-2xl rounded-2xl bg-white dark:bg-[#0c1222] border border-zinc-200 dark:border-zinc-800 shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
            <div className="p-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
              <div>
                <h3 className="font-bold text-base text-zinc-900 dark:text-white flex items-center gap-2">
                  <Store className="w-4 h-4 text-indigo-500" />
                  <span>Detail &amp; Edit Customer</span>
                </h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 font-mono">
                  {selectedCustomer.id} • {selectedCustomer.customer_id_oracle}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowEditModal(false)}
                className="p-1 rounded-lg text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    Nama Apotek
                  </label>
                  <input
                    type="text"
                    value={editForm.name || ""}
                    disabled={!canEditCustomers}
                    onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                    className="w-full bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 rounded-xl px-3 py-2 text-zinc-900 dark:text-white"
                  />
                </div>

                <div>
                  <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    Status Merchant
                  </label>
                  <select
                    value={editForm.status_merchant || "ACTIVE"}
                    disabled={!canEditCustomers}
                    onChange={(e) => setEditForm({ ...editForm, status_merchant: e.target.value })}
                    className="w-full bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 rounded-xl px-3 py-2 text-zinc-900 dark:text-white"
                  >
                    <option value="ACTIVE">ACTIVE</option>
                    <option value="INACTIVE">INACTIVE</option>
                  </select>
                </div>

                <div>
                  <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    Remarks Dokumen
                  </label>
                  <select
                    value={editForm.document_remarks || ""}
                    disabled={!canEditCustomers}
                    onChange={(e) => setEditForm({ ...editForm, document_remarks: e.target.value })}
                    className="w-full bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 rounded-xl px-3 py-2 text-zinc-900 dark:text-white font-bold"
                  >
                    <option value="">Belum Diisi (-)</option>
                    <option value="Hardcopy Belum Ada">⚠️ Hardcopy Belum Ada</option>
                    <option value="Done">✅ Done</option>
                  </select>
                </div>

                <div>
                  <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    No Telp APJ
                  </label>
                  <input
                    type="text"
                    value={editForm.phone || ""}
                    disabled={!canEditCustomers}
                    onChange={(e) => setEditForm({ ...editForm, phone: e.target.value })}
                    className="w-full bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 rounded-xl px-3 py-2 text-zinc-900 dark:text-white"
                  />
                </div>

                <div>
                  <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    Masa Berlaku SIA (Expired)
                  </label>
                  <input
                    type="text"
                    value={editForm.sia_expired || ""}
                    disabled={!canEditCustomers}
                    onChange={(e) => setEditForm({ ...editForm, sia_expired: e.target.value })}
                    className="w-full bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 rounded-xl px-3 py-2 text-zinc-900 dark:text-white"
                  />
                </div>

                <div>
                  <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    Masa Berlaku SIPA (Expired)
                  </label>
                  <input
                    type="text"
                    value={editForm.sipa_expired || ""}
                    disabled={!canEditCustomers}
                    onChange={(e) => setEditForm({ ...editForm, sipa_expired: e.target.value })}
                    className="w-full bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 rounded-xl px-3 py-2 text-zinc-900 dark:text-white"
                  />
                </div>

                <div>
                  <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    Nama APJ
                  </label>
                  <input
                    type="text"
                    value={editForm.apj_name || ""}
                    disabled={!canEditCustomers}
                    onChange={(e) => setEditForm({ ...editForm, apj_name: e.target.value })}
                    className="w-full bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 rounded-xl px-3 py-2 text-zinc-900 dark:text-white"
                  />
                </div>

                <div>
                  <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    Remarks Apotek
                  </label>
                  <input
                    type="text"
                    value={editForm.remarks_apotek || ""}
                    disabled={!canEditCustomers}
                    onChange={(e) => setEditForm({ ...editForm, remarks_apotek: e.target.value })}
                    className="w-full bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 rounded-xl px-3 py-2 text-zinc-900 dark:text-white"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                  Default Billing Address
                </label>
                <textarea
                  rows={2}
                  value={editForm.address || ""}
                  disabled={!canEditCustomers}
                  onChange={(e) => setEditForm({ ...editForm, address: e.target.value })}
                  className="w-full bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 rounded-xl px-3 py-2 text-zinc-900 dark:text-white"
                />
              </div>
            </div>

            <div className="p-4 border-t border-zinc-200 dark:border-zinc-800 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowEditModal(false)}
                className="px-4 py-2 rounded-xl bg-zinc-100 hover:bg-zinc-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-300 font-bold transition-colors cursor-pointer"
              >
                Tutup
              </button>
              {canEditCustomers && (
                <button
                  type="button"
                  disabled={isSavingCust}
                  onClick={async () => {
                    if (!selectedCustomer || !editForm) return;
                    setIsSavingCust(true);
                    try {
                      if (editForm.document_remarks !== undefined) {
                        await handleUpdateRemarks(selectedCustomer, editForm.document_remarks);
                      }
                      setShowEditModal(false);
                      showToast(`✓ Data customer "${editForm.name || selectedCustomer.id}" berhasil disimpan!`);
                    } catch {
                      alert("Gagal menyimpan perubahan.");
                    } finally {
                      setIsSavingCust(false);
                    }
                  }}
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold flex items-center gap-1.5 shadow-md shadow-indigo-500/20 transition-all cursor-pointer"
                >
                  <Save className="w-4 h-4" />
                  <span>{isSavingCust ? "Menyimpan..." : "Simpan Perubahan"}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
