"use client";

import { useEffect, useState } from "react";
import {
  buildMasterPreview,
  saveMasterProduct,
  listMasterProductVersions,
  restoreMasterProductVersion,
  type MasterPreview,
  type MasterPreviewRow,
} from "@/lib/masterProductService";

type VersionRow = {
  version: number;
  created_at: string;
  created_by: string;
  product_count: number;
  source_note: string;
  restored_from: number | null;
};

const fmt = (n: number) => n.toLocaleString("id-ID");

export default function MasterProductUploadPanel({
  isDarkMode,
  user,
  onSaved,
}: {
  isDarkMode?: boolean;
  user: { name: string; role: string };
  onSaved: (message: string) => void;
}) {
  const [preview, setPreview] = useState<MasterPreview | null>(null);
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<"added" | "changed" | "notInFile" | "problems">("changed");
  const [versions, setVersions] = useState<VersionRow[] | null>(null);
  const [versionsError, setVersionsError] = useState("");
  const [restoring, setRestoring] = useState<number | null>(null);

  const loadVersions = () => {
    setVersionsError("");
    listMasterProductVersions()
      .then(setVersions)
      .catch((e) => setVersionsError(`Riwayat versi gagal dimuat: ${(e as Error).message}`));
  };
  useEffect(loadVersions, []);

  const card = isDarkMode ? "bg-[#142038] border-slate-700 text-slate-200" : "bg-slate-50 border-slate-200 text-slate-800";
  const muted = isDarkMode ? "text-slate-400" : "text-slate-500";

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setError("");
    setPreview(null);
    setReading(true);
    try {
      const p = await buildMasterPreview(file);
      if (p.validRows === 0) {
        setError(
          "Tidak ada baris produk yang bisa dibaca. Pastikan file punya kolom 'Nama Barang' dan 'Kategori Farma dan Alkes' (atau 'Kategori')."
        );
      }
      setPreview(p);
      setTab(p.categoryChanged.length ? "changed" : p.added.length ? "added" : p.problems.length ? "problems" : "notInFile");
    } catch (e) {
      setError(`File gagal dibaca: ${(e as Error).message}`);
    } finally {
      setReading(false);
    }
  };

  const onSave = async () => {
    if (!preview) return;
    setSaving(true);
    setError("");
    const res = await saveMasterProduct(preview, user);
    setSaving(false);
    if (res.ok) onSaved(`✅ ${res.message}`);
    else setError(res.message);
  };

  const onRestore = async (v: number) => {
    if (!window.confirm(`Pakai lagi master produk versi ${v}? Versi sekarang tetap tersimpan di riwayat.`)) return;
    setRestoring(v);
    setError("");
    const res = await restoreMasterProductVersion(v, user);
    setRestoring(null);
    if (res.ok) onSaved(`✅ ${res.message}`);
    else setError(res.message);
  };

  const rowsFor = (): MasterPreviewRow[] => {
    if (!preview) return [];
    if (tab === "added") return preview.added;
    if (tab === "changed") return preview.categoryChanged;
    if (tab === "notInFile") return preview.notInFile;
    return [...preview.problems, ...preview.duplicates];
  };
  const rows = rowsFor();

  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
      <div className={`p-4 rounded-xl border ${card}`}>
        <p className="font-bold text-sm mb-1">Upload Master Produk</p>
        <ol className={`list-decimal ml-4 space-y-0.5 ${muted}`}>
          <li>Pilih file Excel master produk (semua sheet dan baris dibaca).</li>
          <li>Periksa pratinjau: produk baru, kategori berubah, dan baris bermasalah. Belum ada yang tersimpan.</li>
          <li>Klik <strong>Simpan Master Baru</strong>. Berlaku untuk upload faktur berikutnya; faktur lama tidak berubah.</li>
        </ol>
        <p className={`mt-2 ${muted}`}>
          Produk lama yang tidak ada di file tetap disimpan. Kategori yang pernah diubah manual (label <strong>Kustom</strong>) tetap
          dipakai. Nilai kategori: FARMA, ALKES, CCP, PREKURSOR (atau PRE), OOT, PKRT.
        </p>
        <label
          className={`mt-3 inline-flex items-center gap-2 px-3 py-2 rounded-lg font-bold cursor-pointer ${
            reading ? "opacity-60 pointer-events-none" : ""
          } bg-emerald-600 text-white hover:bg-emerald-700`}
        >
          {reading ? "Membaca file…" : "📂 Pilih File Excel"}
          <input
            type="file"
            accept=".xlsx,.xls,.csv"
            className="hidden"
            onChange={(e) => {
              onFile(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
        </label>
      </div>

      {error && (
        <div className="p-3 rounded-lg border border-rose-400 bg-rose-50 text-rose-800 font-semibold dark:bg-rose-950/40 dark:text-rose-200">
          ⚠️ {error}
        </div>
      )}

      {preview && (
        <div className={`p-4 rounded-xl border space-y-3 ${card}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-bold text-sm">Pratinjau: {preview.fileName}</p>
            <button
              onClick={onSave}
              disabled={saving || preview.validRows === 0}
              className="px-4 py-2 rounded-lg font-bold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {saving ? "Menyimpan…" : "💾 Simpan Master Baru"}
            </button>
          </div>
          <p className={muted}>
            Dibaca: {preview.sheetsRead.map((sh) => `sheet "${sh.name}" ${fmt(sh.rows)} baris${sh.used ? "" : ` (tidak dipakai: ${sh.note || "tidak ada baris produk"})`}`).join(" · ")}
            . Baris produk valid: <strong>{fmt(preview.validRows)}</strong>. Total master setelah digabung:{" "}
            <strong>{fmt(preview.merged.length)}</strong> produk (sebelumnya {fmt(preview.baseCount)}).
          </p>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {(
              [
                ["changed", "Kategori berubah", preview.categoryChanged.length],
                ["added", "Produk baru", preview.added.length],
                ["notInFile", "Tidak ada di file (tetap disimpan)", preview.notInFile.length],
                ["problems", "Baris bermasalah / kode dobel", preview.problems.length + preview.duplicates.length],
              ] as const
            ).map(([k, label, n]) => (
              <button
                key={k}
                onClick={() => setTab(k)}
                className={`p-2 rounded-lg border text-left ${
                  tab === k
                    ? "border-emerald-500 ring-1 ring-emerald-500"
                    : isDarkMode
                    ? "border-slate-700"
                    : "border-slate-200 bg-white"
                }`}
              >
                <div className="text-lg font-bold">{fmt(n)}</div>
                <div className={muted}>{label}</div>
              </button>
            ))}
          </div>
          {preview.updatedOther > 0 && (
            <p className={muted}>{fmt(preview.updatedOther)} produk lain hanya berubah nama/klasifikasi (kategori sama).</p>
          )}
          <div className="max-h-[38vh] overflow-y-auto rounded-lg border border-slate-300/40">
            <table className="w-full text-left">
              <thead className={`sticky top-0 ${isDarkMode ? "bg-[#16223d]" : "bg-slate-100"}`}>
                <tr>
                  <th className="py-1.5 px-2">Kode</th>
                  <th className="py-1.5 px-2">Nama Barang</th>
                  <th className="py-1.5 px-2">{tab === "problems" ? "Keterangan" : "Kategori"}</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={3} className={`py-4 text-center ${muted}`}>
                      Tidak ada.
                    </td>
                  </tr>
                ) : (
                  rows.map((r, i) => (
                    <tr key={i} className={isDarkMode ? "border-t border-slate-800" : "border-t border-slate-100"}>
                      <td className="py-1 px-2 font-mono">{r.code || "-"}</td>
                      <td className="py-1 px-2">{r.name}</td>
                      <td className="py-1 px-2">
                        {tab === "problems"
                          ? `${r.sheet ? `${r.sheet} baris ${r.rowNumber}: ` : ""}${r.reason}`
                          : tab === "changed"
                          ? `${r.oldCategory} → ${r.newCategory}`
                          : r.newCategory || r.oldCategory}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          {tab === "problems" && preview.problems.length > 0 && (
            <p className={muted}>Baris tanpa nama barang atau dengan kategori tidak dikenal tidak disimpan.</p>
          )}
        </div>
      )}

      <div className={`p-4 rounded-xl border ${card}`}>
        <p className="font-bold text-sm mb-2">Riwayat Versi Master Produk</p>
        {versionsError && <p className="text-rose-500 font-semibold">⚠️ {versionsError}</p>}
        {!versions && !versionsError && <p className={muted}>Memuat…</p>}
        {versions && versions.length === 0 && <p className={muted}>Belum ada upload. Aplikasi memakai master bawaan.</p>}
        {versions && versions.length > 0 && (
          <table className="w-full text-left">
            <thead>
              <tr className={muted}>
                <th className="py-1 px-2">Versi</th>
                <th className="py-1 px-2">Waktu (WIB)</th>
                <th className="py-1 px-2">Oleh</th>
                <th className="py-1 px-2 text-right">Produk</th>
                <th className="py-1 px-2">Catatan</th>
                <th className="py-1 px-2"></th>
              </tr>
            </thead>
            <tbody>
              {versions.map((v, i) => (
                <tr key={v.version} className={isDarkMode ? "border-t border-slate-800" : "border-t border-slate-100"}>
                  <td className="py-1 px-2 font-bold">
                    {v.version}
                    {i === 0 && <span className="ml-1 text-emerald-500">(aktif)</span>}
                  </td>
                  <td className="py-1 px-2">
                    {v.created_at ? new Date(v.created_at).toLocaleString("id-ID", { timeZone: "Asia/Jakarta" }) : "-"}
                  </td>
                  <td className="py-1 px-2">{v.created_by}</td>
                  <td className="py-1 px-2 text-right">{fmt(v.product_count)}</td>
                  <td className="py-1 px-2">{v.source_note}</td>
                  <td className="py-1 px-2 text-right">
                    {i > 0 && (
                      <button
                        onClick={() => onRestore(v.version)}
                        disabled={restoring !== null}
                        className="px-2 py-1 rounded border border-emerald-500 text-emerald-600 font-bold hover:bg-emerald-50 disabled:opacity-50"
                      >
                        {restoring === v.version ? "…" : "Pakai lagi"}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
