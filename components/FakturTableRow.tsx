"use client";

import React, { Fragment, useCallback, useEffect, useState } from "react";
import { FakturGroup } from "@/lib/types";

export interface FakturTableNavCtrl {
  setRow: (idx: number) => void;
  moveRow: (delta: number, maxRow: number) => void;
  moveCol: (delta: number, maxCol?: number) => void;
}

export interface FakturVisibleCols {
  no_so: boolean;
  no_inv: boolean;
  kat_produk: boolean;
  jenis: boolean;
  pelanggan: boolean;
  tgl_faktur: boolean;
  tgl_order: boolean;
  kat: boolean;
  dklk: boolean;
  checker: boolean;
  packer: boolean;
  picker: boolean;
  waktu_print: boolean;
  total: boolean;
}

export interface FakturFreezeOffsets {
  p0: number;
  p1: number;
  soOffset: number;
  invOffset: number;
  katProdukOffset: number;
  jenisOffset: number;
  custOffset: number;
}

interface FakturTableRowProps {
  g: FakturGroup;
  rowIdx: number;
  isExpanded: boolean;
  isRowSelected: boolean;
  selectedColIdx: number;
  isDarkMode: boolean;
  isReportQc: boolean;
  effectiveFreezeLevel: "none" | "1" | "2" | "3";
  freezeOffsets: FakturFreezeOffsets;
  visibleCols: FakturVisibleCols;
  visibleColCount: number;
  isReadOnly: boolean;
  checkerName?: string;
  packerName?: string;
  pickerName?: string;
  onSelectCell: (rowIdx: number, colIdx: number) => void;
  onSelectRow: (rowIdx: number) => void;
  onToggleExpand: (key: string) => void;
  onTogglePrint: (group: FakturGroup) => void;
  onToggleLocalQcDone: (so: string) => void;
  onUpdateCategory: (invoiceKey: string, newKat: "1P" | "2P" | "3P", customerName?: string) => void;
  onUpdateDkLk: (invoiceKey: string, newDkLk: "DK" | "LK" | "-", customerName?: string) => void;
  onUpdateProductCategory: (productCode: string, productName: string, newKat: string) => void;
  formatRupiah: (n: number) => string;
  formatPrintTime: (dStr?: string | null) => string;
}

const FakturTableRow = React.memo(
  function FakturTableRow({
    g,
    rowIdx,
    isExpanded,
    isRowSelected,
    selectedColIdx,
    isDarkMode,
    isReportQc,
    effectiveFreezeLevel,
    freezeOffsets,
    visibleCols,
    visibleColCount,
    isReadOnly,
    checkerName,
    packerName,
    pickerName,
    onSelectCell,
    onSelectRow,
    onToggleExpand,
    onTogglePrint,
    onToggleLocalQcDone,
    onUpdateCategory,
    onUpdateDkLk,
    onUpdateProductCategory,
    formatRupiah,
    formatPrintTime,
  }: FakturTableRowProps) {
    const getCellCls = (colIdx: number) =>
      isRowSelected && selectedColIdx === colIdx
        ? isDarkMode
          ? "ring-2 ring-white ring-inset bg-zinc-800 text-white font-bold"
          : "ring-2 ring-black ring-inset bg-zinc-200 text-black font-bold"
        : "";

    const stickyBgCls = isRowSelected
      ? isDarkMode
        ? "bg-zinc-800"
        : "bg-blue-100"
      : g.isDoubleInv
      ? isDarkMode
        ? "bg-[#1e1014]"
        : "bg-[#fff1f2]"
      : isDarkMode
      ? "bg-[#09090b] group-hover:bg-zinc-900"
      : "bg-white group-hover:bg-blue-50/70";

    const itemsPending = Boolean((g as any)._itemsPending) && (!g.items || g.items.length === 0);

    return (
      <Fragment>
        <tr
          id={`faktur-row-${rowIdx}`}
          onClick={() => {
            onSelectRow(rowIdx);
            onToggleExpand(g.key);
          }}
          className={`cursor-pointer transition-colors group ${
            isRowSelected
              ? isDarkMode
                ? "bg-zinc-800 border-l-4 border-l-blue-500 text-white font-semibold"
                : "bg-blue-100 border-l-4 border-l-blue-600 text-blue-950 font-bold"
              : g.isDoubleInv
              ? isDarkMode
                ? "bg-rose-950/20 hover:bg-rose-950/30"
                : "bg-rose-50/40 hover:bg-rose-100/40"
              : isDarkMode
              ? "bg-[#09090b] hover:bg-zinc-900/60"
              : "bg-white hover:bg-blue-50/40"
          }`}
        >
          {/* Col 0: Expand */}
          <td
            className={`px-2 py-1.5 text-center text-[10px] font-bold border-r border-zinc-200 dark:border-zinc-800 ${
              isDarkMode ? "text-zinc-400 hover:text-white" : "text-zinc-400 hover:text-zinc-800"
            } ${getCellCls(0)} ${
              effectiveFreezeLevel !== "none" ? `sticky left-0 z-20 ${stickyBgCls}` : ""
            }`}
            onClick={(e) => {
              e.stopPropagation();
              onSelectCell(rowIdx, 0);
              onToggleExpand(g.key);
            }}
          >
            {isExpanded ? "▼" : "▶"}
          </td>

          {/* Col 1: Print Checkbox */}
          <td
            className={`px-2 py-1.5 text-center ${getCellCls(1)} ${
              effectiveFreezeLevel === "1"
                ? `sticky left-[32px] z-20 border-r-2 border-r-blue-500 shadow-md ${stickyBgCls}`
                : effectiveFreezeLevel !== "none"
                ? `sticky left-[32px] z-20 border-r border-zinc-200 dark:border-zinc-800 ${stickyBgCls}`
                : "border-r border-zinc-200 dark:border-zinc-800"
            }`}
            onClick={(e) => {
              e.stopPropagation();
              onSelectCell(rowIdx, 1);
              if (!g.isQcQueue) onTogglePrint(g);
            }}
          >
            {g.isQcQueue ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleLocalQcDone(g.so);
                }}
                className={`px-2 py-1 rounded-md text-[10px] font-black uppercase tracking-tight flex items-center justify-center gap-1 shadow-2xs transition-colors cursor-pointer mx-auto ${
                  g.isQcDone
                    ? isDarkMode
                      ? "bg-emerald-950 text-emerald-300 border border-emerald-600 hover:bg-emerald-900"
                      : "bg-emerald-600 text-white border border-emerald-700 hover:bg-emerald-700 shadow-xs"
                    : isDarkMode
                    ? "bg-amber-950/60 text-amber-300 border border-amber-700/80 hover:bg-amber-900/60"
                    : "bg-amber-100 text-amber-800 border border-amber-300 hover:bg-amber-200"
                }`}
                title={g.isQcDone ? "Klik untuk ubah kembali ke PROSES" : "Klik untuk tandai DONE"}
              >
                {g.isQcDone ? "✓ DONE" : "⏳ PROSES"}
              </button>
            ) : (
              <button
                type="button"
                disabled={isReadOnly}
                className={`w-6 h-6 mx-auto rounded-md flex items-center justify-center text-xs font-black transition-all ${
                  isReadOnly ? "cursor-not-allowed opacity-50" : "cursor-pointer"
                } ${
                  g.allPrinted
                    ? "bg-emerald-500 text-white shadow-xs hover:bg-emerald-600 border border-emerald-600"
                    : isDarkMode
                    ? "border-2 border-zinc-700 hover:border-emerald-500 text-transparent hover:text-emerald-400 bg-zinc-900/80"
                    : "border-2 border-zinc-300 hover:border-emerald-500 hover:bg-emerald-50 text-transparent hover:text-emerald-600 bg-white shadow-2xs"
                }`}
                title={
                  isReadOnly
                    ? "Akses Stranger (Hanya Lihat)"
                    : g.allPrinted
                    ? "✓ Sudah Dicetak (Terkunci permanen, tidak dapat di-unprint)"
                    : "Belum Dicetak (Klik untuk tandai selesai cetak)"
                }
              >
                {g.allPrinted ? "✓" : "○"}
              </button>
            )}
          </td>

          {/* Col 2: No SO */}
          {visibleCols.no_so && (
            <td
              style={effectiveFreezeLevel === "2" || effectiveFreezeLevel === "3" ? { left: `${freezeOffsets.soOffset}px` } : undefined}
              className={`px-2.5 py-1.5 font-mono font-bold text-xs whitespace-nowrap ${
                isDarkMode ? "text-zinc-100" : "text-black"
              } ${getCellCls(2)} ${
                effectiveFreezeLevel === "2" && !visibleCols.no_inv
                  ? `sticky z-20 border-r-2 border-r-blue-500 shadow-md ${stickyBgCls}`
                  : effectiveFreezeLevel === "2" || effectiveFreezeLevel === "3"
                  ? `sticky z-20 border-r border-zinc-200 dark:border-zinc-800 ${stickyBgCls}`
                  : "border-r border-zinc-200 dark:border-zinc-800"
              }`}
              onClick={(e) => {
                e.stopPropagation();
                onSelectCell(rowIdx, 2);
              }}
            >
              <div className="flex items-center gap-1.5 flex-wrap">
                <span>{g.so}</span>
                {g.isDoubleInv && (
                  <span className="text-amber-500 font-bold" title="Double Invoice Detected">⚠</span>
                )}
              </div>
            </td>
          )}

          {/* Col 3: No Invoice */}
          {visibleCols.no_inv && (
            <td
              style={effectiveFreezeLevel === "2" || effectiveFreezeLevel === "3" ? { left: `${freezeOffsets.invOffset}px` } : undefined}
              className={`px-2.5 py-1.5 font-mono font-black text-xs whitespace-nowrap ${
                isDarkMode ? "text-blue-400" : "text-blue-600"
              } ${getCellCls(3)} ${
                effectiveFreezeLevel === "2"
                  ? `sticky z-20 border-r-2 border-r-blue-500 shadow-md ${stickyBgCls}`
                  : effectiveFreezeLevel === "3"
                  ? `sticky z-20 border-r border-zinc-200 dark:border-zinc-800 ${stickyBgCls}`
                  : "border-r border-zinc-200 dark:border-zinc-800"
              }`}
              onClick={(e) => {
                e.stopPropagation();
                onSelectCell(rowIdx, 3);
              }}
            >
              <div className="flex items-center gap-1.5 flex-wrap">
                {g.isQcQueue ? (
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-black tracking-wide border flex items-center gap-1 ${
                      isDarkMode
                        ? "bg-amber-950/80 text-amber-300 border-amber-700/80"
                        : "bg-amber-100 text-amber-800 border-amber-300"
                    }`}
                  >
                    ⏳ Menunggu Faktur
                  </span>
                ) : (
                  <span>{g.invoiceNumber}</span>
                )}
                {g.isRetur && (
                  <span
                    className={`px-1.5 py-0.2 rounded text-[9px] font-black uppercase border ${
                      isDarkMode
                        ? "bg-rose-950/80 text-rose-300 border-rose-800"
                        : "bg-rose-50 text-rose-700 border-rose-200"
                    }`}
                    title="Faktur Retur / Credit Memo (Nilai Minus)"
                  >
                    RETUR
                  </span>
                )}
              </div>
            </td>
          )}

          {/* Col 4: Kat Produk */}
          {visibleCols.kat_produk && (
            <td
              style={effectiveFreezeLevel === "3" ? { left: `${freezeOffsets.katProdukOffset}px` } : undefined}
              className={`px-2 py-1.5 whitespace-nowrap ${getCellCls(4)} ${
                effectiveFreezeLevel === "3" && !visibleCols.jenis && !visibleCols.pelanggan
                  ? `sticky z-20 border-r-2 border-r-blue-500 shadow-md ${stickyBgCls}`
                  : effectiveFreezeLevel === "3"
                  ? `sticky z-20 border-r border-zinc-200 dark:border-zinc-800 ${stickyBgCls}`
                  : "border-r border-zinc-200 dark:border-zinc-800"
              }`}
              onClick={(e) => {
                e.stopPropagation();
                onSelectCell(rowIdx, 4);
              }}
            >
              <span
                className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-bold border ${
                  isDarkMode
                    ? "bg-zinc-800 text-zinc-300 border-zinc-700"
                    : "bg-zinc-100 text-zinc-700 border-zinc-200"
                }`}
              >
                {g.kategoriProduk}
              </span>
            </td>
          )}

          {/* Col 5: Jenis & Gudang */}
          {visibleCols.jenis && (
            <td
              style={effectiveFreezeLevel === "3" ? { left: `${freezeOffsets.jenisOffset}px` } : undefined}
              className={`px-2.5 py-1.5 text-center whitespace-nowrap ${getCellCls(5)} ${
                effectiveFreezeLevel === "3" && !visibleCols.pelanggan
                  ? `sticky z-20 border-r-2 border-r-blue-500 shadow-md ${stickyBgCls}`
                  : effectiveFreezeLevel === "3"
                  ? `sticky z-20 border-r border-zinc-200 dark:border-zinc-800 ${stickyBgCls}`
                  : "border-r border-zinc-200 dark:border-zinc-800"
              }`}
              onClick={(e) => {
                e.stopPropagation();
                onSelectCell(rowIdx, 5);
              }}
            >
              <span
                className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-mono font-black border ${
                  g.jenisTransaksi === "ORA"
                    ? isDarkMode
                      ? "bg-purple-950/50 text-purple-300 border-purple-800/40"
                      : "bg-purple-50 text-purple-700 border-purple-200"
                    : isDarkMode
                    ? "bg-zinc-800 text-zinc-300 border-zinc-700"
                    : "bg-zinc-100 text-zinc-700 border-zinc-200"
                }`}
              >
                {g.jenisTransaksi} · {g.entity || "MBI"}
              </span>
            </td>
          )}

          {/* Col 6: Pelanggan */}
          {visibleCols.pelanggan && (
            <td
              style={effectiveFreezeLevel === "3" ? { left: `${freezeOffsets.custOffset}px` } : undefined}
              className={`px-2.5 py-1.5 min-w-[180px] max-w-[280px] font-bold text-xs whitespace-normal break-words leading-tight ${
                isDarkMode ? "text-zinc-200" : "text-black"
              } ${getCellCls(6)} ${
                effectiveFreezeLevel === "3"
                  ? `sticky z-20 border-r-2 border-r-blue-500 shadow-md ${stickyBgCls}`
                  : "border-r border-zinc-200 dark:border-zinc-800"
              }`}
              title={g.customerName}
              onClick={(e) => {
                e.stopPropagation();
                onSelectCell(rowIdx, 6);
              }}
            >
              {g.customerName}
            </td>
          )}

          {/* Col 7 / 7b */}
          {isReportQc ? (
            <td
              className="px-2 py-1.5 text-center whitespace-nowrap border-r border-zinc-200 dark:border-zinc-800 font-mono text-[11px]"
              onClick={(e) => e.stopPropagation()}
            >
              {g.barangCatatan && g.barangCatatan > 0 ? (
                <span
                  className={`px-2 py-0.5 rounded text-[11px] font-mono font-black border inline-flex items-center justify-center min-w-[24px] ${
                    isDarkMode ? "bg-amber-500/20 text-amber-300 border-amber-500/40" : "bg-amber-100 text-amber-900 border-amber-300 font-bold"
                  }`}
                >
                  {g.barangCatatan}
                </span>
              ) : (
                <span className="text-zinc-500 font-mono text-[11px]">0</span>
              )}
            </td>
          ) : (
            visibleCols.tgl_faktur && (
              <td
                className={`px-2 py-1.5 text-center whitespace-nowrap font-mono text-[11px] font-medium border-r border-zinc-200 dark:border-zinc-800 ${getCellCls(7)}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectCell(rowIdx, 7);
                }}
              >
                {g.transactionDate && g.transactionDate !== "-" ? g.transactionDate : g.orderDate}
              </td>
            )
          )}

          {/* Col 8: Tgl Order */}
          {visibleCols.tgl_order && (
            <td
              className={`px-2 py-1.5 text-center whitespace-nowrap font-mono text-[11px] font-medium border-r border-zinc-200 dark:border-zinc-800 text-zinc-500 ${getCellCls(8)}`}
              onClick={(e) => {
                e.stopPropagation();
                onSelectCell(rowIdx, 8);
              }}
            >
              {g.orderDate && g.orderDate !== "-" ? g.orderDate : "-"}
            </td>
          )}

          {/* Col 9: Kat */}
          {visibleCols.kat && (
            <td
              className={`px-2 py-1.5 text-center whitespace-nowrap border-r border-zinc-200 dark:border-zinc-800 ${getCellCls(9)}`}
              onClick={(e) => {
                e.stopPropagation();
                onSelectCell(rowIdx, 9);
              }}
            >
              <select
                value={g.kategori}
                disabled={isReadOnly}
                onChange={(e) => {
                  onUpdateCategory(g.invoiceKey, e.target.value as "1P" | "2P" | "3P", g.customerName);
                }}
                className={`px-2 py-0.5 rounded text-xs font-black border cursor-pointer transition-colors ${
                  isReadOnly ? "cursor-not-allowed opacity-70" : ""
                } ${
                  g.kategori === "1P"
                    ? isDarkMode
                      ? "bg-rose-950 text-rose-300 border-rose-700/70"
                      : "bg-rose-50 text-rose-800 border-rose-300"
                    : g.kategori === "2P"
                    ? isDarkMode
                      ? "bg-amber-950 text-amber-300 border-amber-700/70"
                      : "bg-amber-50 text-amber-800 border-amber-300"
                    : isDarkMode
                    ? "bg-zinc-800 text-zinc-300 border-zinc-700 hover:border-zinc-500"
                    : "bg-white text-zinc-800 border-zinc-200 hover:border-zinc-300 shadow-2xs"
                }`}
                title={isReadOnly ? "Akses Stranger (Hanya Lihat)" : "Klik untuk ubah Kategori (1P / 2P / 3P)"}
              >
                <option value="1P">1P</option>
                <option value="2P">2P</option>
                <option value="3P">3P</option>
              </select>
            </td>
          )}

          {/* Col: DK/LK */}
          {!isReportQc && visibleCols.dklk && (
            <td
              className="px-2 py-1.5 text-center whitespace-nowrap border-r border-zinc-200 dark:border-zinc-800"
              onClick={(e) => e.stopPropagation()}
            >
              <select
                value={g.dklk || "-"}
                disabled={isReadOnly}
                onChange={(e) => {
                  onUpdateDkLk(g.invoiceKey, e.target.value as "DK" | "LK" | "-", g.customerName);
                }}
                className={`px-2 py-0.5 rounded text-xs font-black border cursor-pointer transition-colors ${
                  isReadOnly ? "cursor-not-allowed opacity-70" : ""
                } ${
                  g.dklk === "DK"
                    ? isDarkMode
                      ? "bg-emerald-950 text-emerald-300 border-emerald-600/70"
                      : "bg-emerald-50 text-emerald-800 border-emerald-300"
                    : g.dklk === "LK"
                    ? isDarkMode
                      ? "bg-indigo-950 text-indigo-300 border-indigo-600/70"
                      : "bg-indigo-50 text-indigo-800 border-indigo-300"
                    : isDarkMode
                    ? "bg-zinc-800/60 text-zinc-500 border-zinc-700"
                    : "bg-zinc-100 text-zinc-500 border-zinc-200"
                }`}
                title={isReadOnly ? "Akses Stranger (Hanya Lihat)" : "Klik untuk ubah Wilayah (DK: Dalam Kota, LK: Luar Kota)"}
              >
                <option value="-">-</option>
                <option value="DK">DK</option>
                <option value="LK">LK</option>
              </select>
            </td>
          )}

          {/* Col 10: Checker */}
          {visibleCols.checker && (
            <td
              className={`px-2.5 py-1.5 whitespace-nowrap text-xs border-r border-zinc-200 dark:border-zinc-800 ${getCellCls(10)}`}
              onClick={(e) => {
                e.stopPropagation();
                onSelectCell(rowIdx, 10);
              }}
            >
              {checkerName ? (
                <span
                  className={`inline-flex items-center px-2 py-0.5 rounded-md font-bold text-[11px] truncate max-w-[150px] ${
                    isDarkMode
                      ? "bg-purple-950/60 text-purple-300 border border-purple-800/60"
                      : "bg-purple-100 text-purple-800 border border-purple-200"
                  }`}
                  title={`Checker: ${checkerName}`}
                >
                  {checkerName}
                </span>
              ) : (
                <span className={isDarkMode ? "text-zinc-600 font-bold" : "text-zinc-300 font-bold"}>-</span>
              )}
            </td>
          )}

          {/* Col 11: Packer */}
          {visibleCols.packer && (
            <td
              className={`px-2.5 py-1.5 whitespace-nowrap text-xs border-r border-zinc-200 dark:border-zinc-800 ${getCellCls(11)}`}
              onClick={(e) => {
                e.stopPropagation();
                onSelectCell(rowIdx, 11);
              }}
            >
              {packerName ? (
                <span
                  className={`inline-flex items-center px-2 py-0.5 rounded-md font-bold text-[11px] truncate max-w-[150px] ${
                    isDarkMode
                      ? "bg-blue-950/60 text-blue-300 border border-blue-800/60"
                      : "bg-blue-100 text-blue-800 border border-blue-200"
                  }`}
                  title={`Packer: ${packerName}`}
                >
                  {packerName}
                </span>
              ) : (
                <span className={isDarkMode ? "text-zinc-600 font-bold" : "text-zinc-300 font-bold"}>-</span>
              )}
            </td>
          )}

          {/* Col 12: Picker */}
          {visibleCols.picker && (
            <td
              className={`px-2.5 py-1.5 whitespace-nowrap text-xs border-r border-zinc-200 dark:border-zinc-800 ${getCellCls(12)}`}
              onClick={(e) => {
                e.stopPropagation();
                onSelectCell(rowIdx, 12);
              }}
            >
              {pickerName ? (
                <span
                  className={`inline-flex items-center px-2 py-0.5 rounded-md font-bold text-[11px] truncate max-w-[150px] ${
                    isDarkMode
                      ? "bg-amber-950/60 text-amber-300 border border-amber-800/60"
                      : "bg-amber-100 text-amber-800 border border-amber-200"
                  }`}
                  title={`Picker: ${pickerName}`}
                >
                  {pickerName}
                </span>
              ) : (
                <span className={isDarkMode ? "text-zinc-600 font-bold" : "text-zinc-300 font-bold"}>-</span>
              )}
            </td>
          )}

          {/* Col 13: Done Print Waktu */}
          {visibleCols.waktu_print && (
            <td
              className={`px-2.5 py-1.5 whitespace-nowrap font-mono text-[11px] border-r border-zinc-200 dark:border-zinc-800 ${getCellCls(13)}`}
              onClick={(e) => {
                e.stopPropagation();
                onSelectCell(rowIdx, 13);
              }}
            >
              {g.isQcQueue ? (
                <span className={`font-mono text-[11px] ${g.waktuKirim ? "text-zinc-700 dark:text-zinc-300 font-semibold" : "text-zinc-400"}`}>
                  {g.waktuKirim || "-"}
                </span>
              ) : g.allPrinted && g.printedAt ? (
                <div className="flex flex-col gap-0.5">
                  <span
                    className={`inline-flex items-center gap-1 px-1.5 py-0.2 rounded border font-semibold text-[11px] ${
                      isDarkMode
                        ? "text-emerald-400 bg-emerald-950/40 border-emerald-800/40"
                        : "text-emerald-700 bg-emerald-50 border-emerald-200"
                    }`}
                  >
                    ⏱ {formatPrintTime(g.printedAt)}
                  </span>
                  {g.printedBy && (
                    <span className="text-[9px] font-sans font-medium px-0.5 text-zinc-500">
                      oleh: <strong>{String(g.printedBy)}</strong>
                    </span>
                  )}
                </div>
              ) : (
                <span className={isDarkMode ? "text-zinc-600 font-bold" : "text-zinc-300 font-bold"}>-</span>
              )}
            </td>
          )}

          {/* Col 14: Total Harga */}
          {visibleCols.total && (
            <td
              className={`px-2.5 py-1.5 text-right font-medium whitespace-nowrap ${
                isDarkMode ? "text-white" : "text-black"
              } ${getCellCls(14)}`}
              onClick={(e) => {
                e.stopPropagation();
                onSelectCell(rowIdx, 14);
              }}
            >
              {g.isQcQueue ? (
                <div className="font-mono font-bold text-xs text-blue-600 dark:text-blue-400">
                  {g.totalItems > 0 ? `${g.totalItems} Qty` : "-"}
                </div>
              ) : (
                <>
                  <div className="font-mono font-black text-xs">
                    {formatRupiah(Math.round(g.totalHarga * 1.11 * 100) / 100)}
                  </div>
                  <div className="text-[9px] font-mono font-medium text-zinc-500">
                    DPP: {formatRupiah(Math.round(g.totalHarga * 100) / 100)}
                  </div>
                </>
              )}
            </td>
          )}
        </tr>

        {/* Expanded Detail Rows */}
        {isExpanded && (
          <tr className={isDarkMode ? "bg-[#080d19] border-b border-slate-800" : "bg-slate-50/80 border-b border-slate-200"}>
            <td colSpan={visibleColCount} className="p-3">
              <div
                className={`border rounded-xl p-3 shadow-xs space-y-3 ${
                  isDarkMode ? "bg-[#0e1628] border-slate-700/70 text-slate-200 shadow-black/40" : "bg-white border-slate-200 text-slate-800"
                }`}
              >
                <div
                  className={`flex flex-wrap items-center justify-between gap-2 pb-2 border-b text-xs ${
                    isDarkMode ? "border-slate-800 text-slate-300" : "border-slate-100 text-slate-600"
                  }`}
                >
                  <div>
                    <span className={`font-semibold ${isDarkMode ? "text-white" : "text-slate-900"}`}>
                      Rincian Obat (Invoice: {g.invoiceNumber})
                    </span>
                    {g.isRetur && (
                      <span
                        className={`ml-2 px-1.5 py-0.5 rounded text-[10px] font-extrabold uppercase border ${
                          isDarkMode ? "bg-rose-950 text-rose-300 border-rose-700/60" : "bg-rose-100 text-rose-700 border-rose-300"
                        }`}
                      >
                        RETUR / CREDIT MEMO
                      </span>
                    )}{" "}
                    · SO: <span className={`font-mono ${isDarkMode ? "text-slate-200" : "text-slate-900"}`}>{g.so}</span> · Pelanggan:{" "}
                    <span className={`font-semibold ${isDarkMode ? "text-white" : "text-slate-900"}`}>{g.customerName}</span>
                    {g.allPrinted && g.printedAt && (
                      <span className="ml-3 inline-flex items-center gap-1 font-semibold text-emerald-400">
                        <span>⏱ Selesai Print:</span>
                        <span className="font-mono">{formatPrintTime(g.printedAt)}</span>
                      </span>
                    )}
                  </div>
                  {!g.isQcQueue &&
                    (g.allPrinted ? (
                      <span
                        className={`px-3 py-1 rounded-lg text-xs font-bold flex items-center gap-1 border select-none ${
                          isDarkMode ? "bg-emerald-950/60 text-emerald-300 border-emerald-800" : "bg-emerald-50 text-emerald-800 border-emerald-300"
                        }`}
                      >
                        🔒 Selesai Cetak (Terkunci)
                      </span>
                    ) : (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onTogglePrint(g);
                        }}
                        className="px-3 py-1 rounded-lg text-xs font-bold transition-colors bg-emerald-600 text-white hover:bg-emerald-700 cursor-pointer"
                      >
                        ✓ Tandai Selesai Print
                      </button>
                    ))}
                </div>

                {g.isQcQueue && (!g.items || g.items.length === 0) ? (
                  <div className="py-6 text-center text-xs space-y-2">
                    <div className="flex items-center justify-center gap-2">
                      <span className="text-amber-500 font-bold text-sm">⏳ Data Antrean Selesai QC (Menunggu Faktur Oracle)</span>
                      {g.isQcDone && (
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-black uppercase border ${
                            isDarkMode ? "bg-emerald-950 text-emerald-300 border-emerald-600" : "bg-emerald-100 text-emerald-800 border-emerald-300"
                          }`}
                        >
                          ✓ DONE QC
                        </span>
                      )}
                    </div>
                    <div className="text-slate-400 max-w-md mx-auto">
                      Order fisik ini telah tercatat di GSheet Rekap SO / Rekap Lengkap. Nomor invoice dan rincian obat akan otomatis terisi dan order berpindah ke{" "}
                      <strong>Belum Terprint</strong> seketika file XXCUST faktur di-upload.
                    </div>
                    <div className="flex flex-wrap justify-center gap-4 sm:gap-6 pt-2 font-mono text-[11px] text-slate-400">
                      <span>Waktu Kirim: {g.waktuKirim || "-"}</span>
                      <span>Total Item: {g.totalItems}</span>
                      <span className={g.barangCatatan && g.barangCatatan > 0 ? "text-rose-400 font-bold" : ""}>
                        Barang Catatan: {g.barangCatatan || 0}
                      </span>
                      <span>
                        Status QC:{" "}
                        <strong className={g.isQcDone ? "text-emerald-400" : "text-amber-400"}>{g.isQcDone ? "✓ DONE" : "⏳ PROSES"}</strong>
                      </span>
                      <span>Checker: {g.checker || "-"}</span>
                      <span>Packer: {g.packer || "-"}</span>
                      <span>Picker: {g.picker || "-"}</span>
                    </div>
                  </div>
                ) : itemsPending ? (
                  <div className="py-4 text-center text-xs text-slate-400">⏳ Memuat rincian item obat...</div>
                ) : (
                  <>
                    <table className="w-full text-xs text-left">
                      <thead>
                        <tr className={`border-b font-semibold ${isDarkMode ? "text-slate-400 border-slate-700/80" : "text-slate-500 border-slate-100"}`}>
                          <th className="py-1.5 px-2">Item Code</th>
                          <th className="py-1.5 px-2">Kat</th>
                          <th className="py-1.5 px-2">Item Description</th>
                          <th className="py-1.5 px-2 text-right">Qty</th>
                          <th className="py-1.5 px-2">UOM</th>
                          <th className="py-1.5 px-2">LOT Number</th>
                          <th className="py-1.5 px-2 text-right">Harga (DPP)</th>
                        </tr>
                      </thead>
                      <tbody className={`divide-y ${isDarkMode ? "divide-slate-800/60" : "divide-slate-100"}`}>
                        {g.items.map((it, idx) => (
                          <tr key={idx} className={isDarkMode ? "hover:bg-[#141e33]" : "hover:bg-slate-50"}>
                            <td className={`py-1.5 px-2 font-mono ${isDarkMode ? "text-slate-400" : "text-slate-600"}`}>{it.itemCode}</td>
                            <td className="py-1.5 px-2">
                              {isReadOnly ? (
                                <span
                                  className={`text-[10px] font-bold px-1.5 py-0.2 rounded ${
                                    isDarkMode ? "bg-[#182542] text-slate-300 border border-slate-700/60" : "bg-slate-100 text-slate-700"
                                  }`}
                                >
                                  {it.kategoriProduk || "FARMA"}
                                </span>
                              ) : (
                                <select
                                  value={(it.kategoriProduk || "FARMA").toUpperCase()}
                                  onChange={(e) => {
                                    onUpdateProductCategory(it.itemCode, it.itemDescription, e.target.value);
                                  }}
                                  className={`text-[10px] font-bold py-0.5 px-1.5 rounded border cursor-pointer focus:outline-none focus:ring-1 focus:ring-teal-500 transition-all ${
                                    (it.kategoriProduk || "FARMA").toUpperCase() === "ALKES"
                                      ? isDarkMode
                                        ? "bg-teal-950/70 text-teal-200 border-teal-700/70"
                                        : "bg-teal-50 text-teal-800 border-teal-300"
                                      : (it.kategoriProduk || "FARMA").toUpperCase() === "CCP"
                                      ? isDarkMode
                                        ? "bg-sky-950/70 text-sky-200 border-sky-700/70"
                                        : "bg-sky-50 text-sky-800 border-sky-300"
                                      : (it.kategoriProduk || "FARMA").toUpperCase() === "PREKURSOR"
                                      ? isDarkMode
                                        ? "bg-amber-950/70 text-amber-200 border-amber-700/70"
                                        : "bg-amber-50 text-amber-800 border-amber-300"
                                      : (it.kategoriProduk || "FARMA").toUpperCase() === "OOT"
                                      ? isDarkMode
                                        ? "bg-purple-950/70 text-purple-200 border-purple-700/70"
                                        : "bg-purple-50 text-purple-800 border-purple-300"
                                      : (it.kategoriProduk || "FARMA").toUpperCase() === "PKRT"
                                      ? isDarkMode
                                        ? "bg-pink-950/70 text-pink-200 border-pink-700/70"
                                        : "bg-pink-50 text-pink-800 border-pink-300"
                                      : isDarkMode
                                      ? "bg-[#182542] text-slate-200 border-slate-700"
                                      : "bg-slate-50 text-slate-800 border-slate-200"
                                  }`}
                                >
                                  <option value="FARMA">FARMA</option>
                                  <option value="ALKES">ALKES</option>
                                  <option value="CCP">CCP</option>
                                  <option value="PREKURSOR">PREKURSOR</option>
                                  <option value="OOT">OOT</option>
                                  <option value="PKRT">PKRT</option>
                                </select>
                              )}
                            </td>
                            <td className={`py-1.5 px-2 font-medium ${isDarkMode ? "text-slate-200" : "text-slate-800"}`}>{it.itemDescription}</td>
                            <td className={`py-1.5 px-2 text-right font-mono font-semibold ${isDarkMode ? "text-white" : "text-slate-900"}`}>{it.qty}</td>
                            <td className={`py-1.5 px-2 ${isDarkMode ? "text-slate-400" : "text-slate-500"}`}>{it.uom}</td>
                            <td className={`py-1.5 px-2 font-mono ${isDarkMode ? "text-slate-400" : "text-slate-600"}`}>{it.lotNumber}</td>
                            <td
                              className={`py-1.5 px-2 text-right font-medium ${
                                it.totalHarga < 0 ? "text-rose-500 font-bold" : isDarkMode ? "text-slate-200" : "text-slate-900"
                              }`}
                            >
                              {formatRupiah(it.totalHarga)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>

                    {/* Summary Box (DPP, PPN 11%, Grand Total) */}
                    <div
                      className={`p-2.5 rounded-lg border flex flex-wrap items-center justify-between gap-3 text-xs ${
                        isDarkMode ? "bg-[#0b1222] border-slate-700/80" : "bg-slate-50 border-slate-200"
                      }`}
                    >
                      <div className={`flex items-center gap-2 ${isDarkMode ? "text-slate-400" : "text-slate-600"}`}>
                        <span>
                          📦 Total Item: <strong className={isDarkMode ? "text-white" : "text-slate-900"}>{g.items.length}</strong>
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-3 sm:gap-4 font-mono">
                        <div>
                          <span className={`text-[11px] mr-1 ${isDarkMode ? "text-slate-400" : "text-slate-500"}`}>Subtotal (DPP):</span>
                          <span className="font-semibold">Rp {formatRupiah(Math.round(g.totalHarga * 100) / 100)}</span>
                        </div>
                        <div>
                          <span className={`text-[11px] mr-1 ${isDarkMode ? "text-slate-400" : "text-slate-500"}`}>PPN (11%):</span>
                          <span className="font-semibold text-amber-500">Rp {formatRupiah(Math.round(g.totalHarga * 0.11 * 100) / 100)}</span>
                        </div>
                        <div
                          className={`px-2.5 py-1 rounded-md border font-bold ${
                            isDarkMode ? "bg-blue-950/60 border-blue-800 text-blue-300" : "bg-blue-50 border-blue-200 text-blue-800"
                          }`}
                        >
                          <span className="text-[11px] mr-1">Grand Total:</span>
                          <span>Rp {formatRupiah(Math.round(g.totalHarga * 1.11 * 100) / 100)}</span>
                        </div>
                      </div>
                    </div>
                  </>
                )}
              </div>
            </td>
          </tr>
        )}
      </Fragment>
    );
  },
  (prev, next) => {
    if (prev.isRowSelected !== next.isRowSelected) return false;
    if (next.isRowSelected && prev.selectedColIdx !== next.selectedColIdx) return false;
    return (
      prev.g === next.g &&
      prev.rowIdx === next.rowIdx &&
      prev.isExpanded === next.isExpanded &&
      prev.isDarkMode === next.isDarkMode &&
      prev.isReportQc === next.isReportQc &&
      prev.effectiveFreezeLevel === next.effectiveFreezeLevel &&
      prev.freezeOffsets === next.freezeOffsets &&
      prev.visibleCols === next.visibleCols &&
      prev.visibleColCount === next.visibleColCount &&
      prev.isReadOnly === next.isReadOnly &&
      prev.checkerName === next.checkerName &&
      prev.packerName === next.packerName &&
      prev.pickerName === next.pickerName
    );
  }
);

export interface FakturTableBodyProps {
  pageData: FakturGroup[];
  expandedInvoices: Set<string>;
  isDarkMode: boolean;
  isReportQc: boolean;
  effectiveFreezeLevel: "none" | "1" | "2" | "3";
  freezeOffsets: FakturFreezeOffsets;
  visibleCols: FakturVisibleCols;
  visibleColCount: number;
  isReadOnly: boolean;
  getCheckerInfo: (
    so?: string,
    invoiceNo?: string | string[],
    invoiceKey?: string,
    entity?: string
  ) => { checker: string; packer: string; picker?: string } | null;
  onToggleExpand: (key: string) => void;
  onTogglePrint: (group: FakturGroup) => void;
  onToggleLocalQcDone: (so: string) => void;
  onUpdateCategory: (invoiceKey: string, newKat: "1P" | "2P" | "3P", customerName?: string) => void;
  onUpdateDkLk: (invoiceKey: string, newDkLk: "DK" | "LK" | "-", customerName?: string) => void;
  onUpdateProductCategory: (productCode: string, productName: string, newKat: string) => void;
  formatRupiah: (n: number) => string;
  formatPrintTime: (dStr?: string | null) => string;
  navCtrlRef: React.MutableRefObject<FakturTableNavCtrl | null>;
  selectedRowIndexRef: React.MutableRefObject<number>;
  selectedColIdxRef: React.MutableRefObject<number>;
}

/**
 * Isolated table body managing row/col keyboard focus locally so Home never re-renders on Arrow keys.
 */
export const FakturTableBody = React.memo(function FakturTableBody({
  pageData,
  expandedInvoices,
  isDarkMode,
  isReportQc,
  effectiveFreezeLevel,
  freezeOffsets,
  visibleCols,
  visibleColCount,
  isReadOnly,
  getCheckerInfo,
  onToggleExpand,
  onTogglePrint,
  onToggleLocalQcDone,
  onUpdateCategory,
  onUpdateDkLk,
  onUpdateProductCategory,
  formatRupiah,
  formatPrintTime,
  navCtrlRef,
  selectedRowIndexRef,
  selectedColIdxRef,
}: FakturTableBodyProps) {
  const [selectedRowIndex, setSelectedRowIndex] = useState(0);
  const [selectedColIdx, setSelectedColIdx] = useState(3);

  selectedRowIndexRef.current = selectedRowIndex;
  selectedColIdxRef.current = selectedColIdx;

  useEffect(() => {
    navCtrlRef.current = {
      setRow: (idx: number) => {
        const next = Math.max(0, idx);
        selectedRowIndexRef.current = next;
        setSelectedRowIndex(next);
      },
      moveRow: (delta: number, maxRow: number) => {
        setSelectedRowIndex((prev) => {
          const next = Math.max(0, Math.min(maxRow, prev + delta));
          selectedRowIndexRef.current = next;
          return next;
        });
      },
      moveCol: (delta: number, maxCol = 14) => {
        setSelectedColIdx((prev) => {
          const next = Math.max(0, Math.min(maxCol, prev + delta));
          selectedColIdxRef.current = next;
          return next;
        });
      },
    };
    return () => {
      navCtrlRef.current = null;
    };
  }, [navCtrlRef, selectedRowIndexRef, selectedColIdxRef]);

  useEffect(() => {
    if (pageData.length > 0 && selectedRowIndex >= pageData.length) {
      const clamped = pageData.length - 1;
      selectedRowIndexRef.current = clamped;
      setSelectedRowIndex(clamped);
    }
  }, [pageData.length, selectedRowIndex, selectedRowIndexRef]);

  useEffect(() => {
    const rafId = requestAnimationFrame(() => {
      const el = document.getElementById(`faktur-row-${selectedRowIndex}`);
      if (el) el.scrollIntoView({ block: "nearest", behavior: "auto" });
    });
    return () => cancelAnimationFrame(rafId);
  }, [selectedRowIndex]);

  const handleSelectRow = useCallback(
    (rowIdx: number) => {
      selectedRowIndexRef.current = rowIdx;
      setSelectedRowIndex(rowIdx);
    },
    [selectedRowIndexRef]
  );

  const handleSelectCell = useCallback(
    (rowIdx: number, colIdx: number) => {
      selectedRowIndexRef.current = rowIdx;
      selectedColIdxRef.current = colIdx;
      setSelectedRowIndex(rowIdx);
      setSelectedColIdx(colIdx);
    },
    [selectedRowIndexRef, selectedColIdxRef]
  );

  return (
    <>
      {pageData.map((g, rowIdx) => {
        const isExpanded = expandedInvoices.has(g.key);
        const isRowSelected = selectedRowIndex === rowIdx;
        const cInfo = g.isQcQueue ? null : getCheckerInfo(g.so, g.invoiceNumber, g.invoiceKey, g.entity);
        const checkerName = g.isQcQueue ? g.checker || cInfo?.checker : cInfo?.checker || g.checker;
        const packerName = g.isQcQueue ? g.packer || cInfo?.packer : cInfo?.packer || g.packer;
        const pickerName = g.isQcQueue ? g.picker || cInfo?.picker : cInfo?.picker || g.picker;

        return (
          <FakturTableRow
            key={g.key}
            g={g}
            rowIdx={rowIdx}
            isExpanded={isExpanded}
            isRowSelected={isRowSelected}
            selectedColIdx={isRowSelected ? selectedColIdx : -1}
            isDarkMode={isDarkMode}
            isReportQc={isReportQc}
            effectiveFreezeLevel={effectiveFreezeLevel}
            freezeOffsets={freezeOffsets}
            visibleCols={visibleCols}
            visibleColCount={visibleColCount}
            isReadOnly={isReadOnly}
            checkerName={checkerName}
            packerName={packerName}
            pickerName={pickerName}
            onSelectCell={handleSelectCell}
            onSelectRow={handleSelectRow}
            onToggleExpand={onToggleExpand}
            onTogglePrint={onTogglePrint}
            onToggleLocalQcDone={onToggleLocalQcDone}
            onUpdateCategory={onUpdateCategory}
            onUpdateDkLk={onUpdateDkLk}
            onUpdateProductCategory={onUpdateProductCategory}
            formatRupiah={formatRupiah}
            formatPrintTime={formatPrintTime}
          />
        );
      })}
    </>
  );
});

export default FakturTableRow;
