// =====================================================================
// SINKRON 2 ARAH: Google Sheet "DATA CUSTOMER MAI & MBI" <=> Aplikasi
// ---------------------------------------------------------------------
// - Tabel cermin per tab sheet (sheet_customer_rows) + meta header per tab.
// - Sheet -> App : script mengirim baris yang diedit (op=sheet_push) dan
//                  pencocokan berkala (op=sheet_reconcile, hanya hash).
// - App -> Sheet : op=app_update menyimpan perubahan, lalu langsung memanggil
//                  Web App script; bila gagal, antre di sheet_customer_queue.
// - Laptop lain menerima sinyal realtime Firebase "customers" (tanpa polling),
//   lalu hanya mengambil baris yang berubah (op=delta).
// - Tab DATA CUSTOMER MBI / MAI juga memperbarui tabel `customers`
//   (portal komplain & retur) dengan gudang yang benar dan tanpa menghapus
//   isi lama bila sel di sheet kosong.
// File ini terpisah dari app/api/tidb/route.ts agar alur faktur tidak tersentuh.
// =====================================================================
import { getTiDBClient } from "@/lib/tidb";
import {
  SHEET_TABS,
  getSheetTab,
  SheetTabId,
  DISPLAY_COLUMNS,
  DisplayColumn,
  toDisplayRow,
  onlyDisplayColumns,
} from "@/lib/sheetCustomerConfig";
import crypto from "crypto";
import zlib from "zlib";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Conn = ReturnType<typeof getTiDBClient>;
type RowObj = Record<string, string>;

const SNAPSHOT_PAGE = 2000; // < batas 4,5 MB Vercel per jawaban, sebelum dikompres
const DELTA_LIMIT = 20000;
const WRITE_BATCH = 200;

let tablesReady = false;
let tokenCache: { val: string; ts: number } | null = null;

async function ensureTables(conn: Conn) {
  if (tablesReady) return;
  await conn.execute(`
    CREATE TABLE IF NOT EXISTS sheet_customer_rows (
      tab VARCHAR(8) NOT NULL,
      row_key VARCHAR(160) NOT NULL,
      row_no INT DEFAULT 0,
      data_json MEDIUMTEXT,
      row_hash VARCHAR(64) DEFAULT '',
      is_deleted TINYINT DEFAULT 0,
      updated_ms BIGINT NOT NULL DEFAULT 0,
      updated_by VARCHAR(128) DEFAULT NULL,
      PRIMARY KEY (tab, row_key),
      KEY idx_scr_tab_upd (tab, updated_ms)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
  `);
  await conn.execute(`
    CREATE TABLE IF NOT EXISTS sheet_customer_meta (
      tab VARCHAR(8) NOT NULL PRIMARY KEY,
      headers_json MEDIUMTEXT,
      formula_cols_json TEXT,
      row_count INT DEFAULT 0,
      updated_ms BIGINT NOT NULL DEFAULT 0
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
  `);
  await conn.execute(`
    CREATE TABLE IF NOT EXISTS sheet_customer_queue (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      tab VARCHAR(8) NOT NULL,
      row_key VARCHAR(160) NOT NULL,
      payload_json MEDIUMTEXT,
      created_ms BIGINT NOT NULL DEFAULT 0
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
  `);
  tablesReady = true;
}

async function getSetting(conn: Conn, key: string): Promise<string> {
  const rows = (await conn.execute("SELECT value_text FROM app_settings WHERE key_name = ? LIMIT 1", [key])) as any[];
  return String(rows?.[0]?.value_text || "");
}

async function setSetting(conn: Conn, key: string, val: string) {
  await conn.execute(
    "INSERT INTO app_settings (key_name, value_text) VALUES (?, ?) ON DUPLICATE KEY UPDATE value_text = VALUES(value_text)",
    [key, val]
  );
}

async function getToken(conn: Conn): Promise<string> {
  if (tokenCache && Date.now() - tokenCache.ts < 60000) return tokenCache.val;
  const val = await getSetting(conn, "sheet_customer_token");
  tokenCache = { val, ts: Date.now() };
  return val;
}

// Jawaban JSON dikompres gzip (hemat Fast Origin Transfer Vercel 5-8x).
function jsonGz(req: Request, data: unknown, headers: Record<string, string>): Response {
  const body = JSON.stringify(data);
  const base = { "Content-Type": "application/json", ...headers };
  if ((req.headers.get("accept-encoding") || "").includes("gzip") && body.length > 1024) {
    return new Response(zlib.gzipSync(Buffer.from(body), { level: 6 }) as unknown as BodyInit, {
      headers: { ...base, "Content-Encoding": "gzip", Vary: "Accept-Encoding" },
    });
  }
  return new Response(body, { headers: base });
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a || "");
  const bb = Buffer.from(b || "");
  return ba.length > 0 && ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

async function requireToken(conn: Conn, body: any): Promise<Response | null> {
  const expected = await getToken(conn);
  if (!expected || !safeEqual(String(body?.token || ""), expected)) {
    return Response.json({ success: false, error: "Token sinkron tidak valid." }, { status: 401 });
  }
  return null;
}

function parseJson<T>(s: any, fallback: T): T {
  try {
    return s ? (JSON.parse(String(s)) as T) : fallback;
  } catch {
    return fallback;
  }
}

function cleanVal(v: any): string {
  if (v === null || v === undefined) return "";
  return String(v).replace(/\r\n/g, "\n").trim();
}

function hashRow(obj: RowObj, headers: string[]): string {
  return crypto.createHash("md5").update(headers.map((h) => cleanVal(obj[h])).join("\u241F")).digest("hex");
}

// withSheetQueue: sekaligus menyalakan "lampu" sheetQueue yang dilirik script Google Sheet tiap 1 menit
// (Web App kantor tidak bisa dipanggil dari luar, jadi sheet yang menjemput perubahan dari aplikasi).
// Satu PATCH saja -> laptop tidak menerima sinyal tambahan; lirikan script tidak menyentuh Vercel/TiDB.
async function broadcastCustomersSignal(withSheetQueue = false) {
  const apiKey = process.env.NEXT_PUBLIC_FIREBASE_API_KEY;
  const projectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || "fantastic-order";
  if (!apiKey) return;
  const now = String(Date.now());
  const fields: Record<string, any> = {
    customers: { integerValue: now },
    updatedAt: { stringValue: new Date().toISOString() },
  };
  if (withSheetQueue) fields.sheetQueue = { integerValue: now };
  const mask = Object.keys(fields).map((k) => `updateMask.fieldPaths=${k}`).join("&");
  try {
    await fetch(
      `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/app_data/realtime_signals?key=${apiKey}&${mask}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fields }),
      }
    );
  } catch {}
}

// ---------------------------------------------------------------------
// Tabel `customers` (dipakai portal komplain & retur): hanya dari tab MBI / MAI.
// Sel kosong di sheet TIDAK menghapus isi lama (COALESCE + NULLIF).
// ---------------------------------------------------------------------
// ISBP: hanya kolom non-pribadi. NIK/NPWP/nama & alamat pemilik NPWP TIDAK lagi diperbarui dari sheet.
const CUSTOMER_FIELD_MAP: Record<"MBI" | "MAI", Array<[string, string, number]>> = {
  MBI: [
    ["CUSTOMER ID ORACLE", "customer_id_oracle", 64],
    ["NAMA APOTEK/RS/PBF/KLINIK", "name", 255],
    ["STATUS MERCHANT", "status_merchant", 64],
    ["NO TELF APJ", "phone", 64],
    ["Alamat email", "email", 255],
    ["Default Billing Address", "address", 60000],
    ["IZIN APOTEK/KLINIK/PBF/RS NUMBER", "sia_number", 128],
    ["SIA EXPIRED DATE", "sia_expired", 64],
    ["SIPA NUMBER", "sipa_number", 128],
    ["SIPA EXPIRED DATE", "sipa_expired", 64],
  ],
  MAI: [
    ["CUSTOMER ID ORACLE", "customer_id_oracle", 64],
    ["NAMA APOTEK/RS/PBF/KLINIK", "name", 255],
    ["STATUS MERCHANT", "status_merchant", 64],
    ["PHONE NUMBER", "phone", 64],
    ["Alamat email", "email", 255],
    ["Default Billing Address", "address", 60000],
    ["IZIN APOTEK/KLINIK/PBF/RS", "sia_number", 128],
    ["SIA EXPIRED DATE", "sia_expired", 64],
    ["SIPA NUMBER", "sipa_number", 128],
    ["SIPA EXPIRED DATE", "sipa_expired", 64],
  ],
};
const CUSTOMER_ID_HEADER: Record<"MBI" | "MAI", string> = { MBI: "CUSTOMER ID", MAI: "ID Pelanggan" };

function usableText(v: string): string {
  const s = cleanVal(v);
  if (!s || s === "-" || s.toUpperCase() === "#N/A" || s.startsWith("#REF") || s.startsWith("#ERROR")) return "";
  // Angka yang tampil terpotong (mis. "3.17402E+15") tidak boleh menimpa NPWP/NIK lengkap.
  if (/^-?\d+(\.\d+)?E[+-]?\d+$/i.test(s)) return "";
  return s;
}

async function upsertCustomersTable(conn: Conn, tab: "MBI" | "MAI", rows: RowObj[]) {
  const map = CUSTOMER_FIELD_MAP[tab];
  const cols = map.map((m) => m[1]);
  const valid = rows
    .map((r) => ({ id: usableText(r[CUSTOMER_ID_HEADER[tab]]).slice(0, 64), r }))
    .filter((x) => x.id && usableText(x.r["NAMA APOTEK/RS/PBF/KLINIK"]));
  for (let i = 0; i < valid.length; i += WRITE_BATCH) {
    const slice = valid.slice(i, i + WRITE_BATCH);
    const params: any[] = [];
    const tuples = slice.map(({ id, r }) => {
      params.push(id, tab);
      for (const [header, , max] of map) {
        const v = usableText(r[header]);
        params.push(v ? v.slice(0, max) : null);
      }
      return `(?, ?, ${map.map(() => "?").join(", ")})`;
    });
    const updates = cols
      .map((c) => (c === "name" ? "name = COALESCE(VALUES(name), name)" : `${c} = COALESCE(VALUES(${c}), ${c})`))
      .concat(["warehouse = VALUES(warehouse)"])
      .join(", ");
    await conn.execute(
      `INSERT INTO customers (id, warehouse, ${cols.join(", ")}) VALUES ${tuples.join(", ")} ON DUPLICATE KEY UPDATE ${updates}`,
      params
    );
  }
}

// ---------------------------------------------------------------------
// Tulis baris cermin (hanya yang berubah) + perbarui meta.
// ---------------------------------------------------------------------
interface IncomingRow {
  key: string;
  rowNo?: number;
  values: RowObj;
  hash?: string;
}

async function writeMirrorRows(
  conn: Conn,
  tab: SheetTabId,
  headers: string[],
  rows: IncomingRow[],
  updatedBy: string
): Promise<{ changed: number; changedRows: RowObj[] }> {
  const now = Date.now();
  let changed = 0;
  const changedRows: RowObj[] = [];
  for (let i = 0; i < rows.length; i += WRITE_BATCH) {
    const slice = rows.slice(i, i + WRITE_BATCH).filter((r) => r && r.key);
    if (slice.length === 0) continue;
    const existing = (await conn.execute(
      `SELECT row_key, row_hash, is_deleted FROM sheet_customer_rows WHERE tab = ? AND row_key IN (${slice.map(() => "?").join(", ")})`,
      [tab, ...slice.map((r) => String(r.key).slice(0, 160))]
    )) as Array<{ row_key: string; row_hash: string; is_deleted: number }>;
    const exMap = new Map(existing.map((e) => [e.row_key, e]));
    const toWrite = slice.filter((r) => {
      const h = r.hash || hashRow(r.values, headers);
      r.hash = h;
      const ex = exMap.get(String(r.key).slice(0, 160));
      return !ex || ex.row_hash !== h || Number(ex.is_deleted) === 1;
    });
    if (toWrite.length === 0) continue;
    const params: any[] = [];
    const tabCfg = getSheetTab(tab)!;
    const tuples = toWrite.map((r) => {
      // ISBP: salinan di database aplikasi hanya berisi 14 kolom tampilan.
      const obj: RowObj = toDisplayRow(tabCfg, r.values || {});
      params.push(tab, String(r.key).slice(0, 160), Number(r.rowNo || 0), JSON.stringify(obj), r.hash, now, updatedBy.slice(0, 128));
      return "(?, ?, ?, ?, ?, 0, ?, ?)";
    });
    await conn.execute(
      `INSERT INTO sheet_customer_rows (tab, row_key, row_no, data_json, row_hash, is_deleted, updated_ms, updated_by)
       VALUES ${tuples.join(", ")}
       ON DUPLICATE KEY UPDATE row_no = VALUES(row_no), data_json = VALUES(data_json), row_hash = VALUES(row_hash),
         is_deleted = 0, updated_ms = VALUES(updated_ms), updated_by = VALUES(updated_by)`,
      params
    );
    changed += toWrite.length;
    for (const r of toWrite) changedRows.push(r.values);
  }
  return { changed, changedRows };
}

async function saveMeta(conn: Conn, tab: SheetTabId, headers: string[] | null, formulaCols: string[] | null, bump: boolean) {
  const now = Date.now();
  const cur = (await conn.execute("SELECT headers_json, formula_cols_json FROM sheet_customer_meta WHERE tab = ? LIMIT 1", [tab])) as any[];
  const hJson = headers ? JSON.stringify(headers) : cur?.[0]?.headers_json || "[]";
  const fJson = formulaCols ? JSON.stringify(formulaCols) : cur?.[0]?.formula_cols_json || "[]";
  const metaChanged = !cur?.[0] || cur[0].headers_json !== hJson || cur[0].formula_cols_json !== fJson;
  if (!metaChanged && !bump) return;
  const countRows = (await conn.execute(
    "SELECT COUNT(*) AS n FROM sheet_customer_rows WHERE tab = ? AND is_deleted = 0",
    [tab]
  )) as any[];
  await conn.execute(
    `INSERT INTO sheet_customer_meta (tab, headers_json, formula_cols_json, row_count, updated_ms) VALUES (?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE headers_json = VALUES(headers_json), formula_cols_json = VALUES(formula_cols_json),
       row_count = VALUES(row_count), updated_ms = VALUES(updated_ms)`,
    [tab, hJson, fJson, Number(countRows?.[0]?.n || 0), now]
  );
}

function sanitizeHeaders(raw: any): string[] {
  return Array.isArray(raw) ? raw.map((h) => String(h || "").trim()).filter(Boolean).slice(0, 200) : [];
}

// ---------------------------------------------------------------------
// App -> Sheet: panggil Web App script langsung; antrean jika gagal.
// ---------------------------------------------------------------------
async function pushQueueToSheet(conn: Conn, ids: number[]): Promise<{ delivered: boolean; result?: any; error?: string }> {
  const webhookUrl = await getSetting(conn, "sheet_customer_webhook_url");
  if (!webhookUrl || ids.length === 0) return { delivered: false, error: "Web App sheet belum terdaftar." };
  const rows = (await conn.execute(
    `SELECT id, tab, row_key, payload_json FROM sheet_customer_queue WHERE id IN (${ids.map(() => "?").join(", ")})`,
    ids
  )) as any[];
  const items = rows.map((r) => ({ id: Number(r.id), tab: r.tab, rowKey: r.row_key, ...parseJson<any>(r.payload_json, {}) }));
  const token = await getToken(conn);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, op: "apply", items }),
      signal: controller.signal,
      redirect: "follow",
    });
    const text = await res.text();
    const json = parseJson<any>(text, null);
    if (!json || !json.success) return { delivered: false, error: json?.error || `Web App sheet menjawab ${res.status}.` };
    const doneIds = (Array.isArray(json.appliedIds) ? json.appliedIds : []).map(Number).filter(Boolean);
    if (doneIds.length) {
      await conn.execute(`DELETE FROM sheet_customer_queue WHERE id IN (${doneIds.map(() => "?").join(", ")})`, doneIds);
    }
    return { delivered: doneIds.length === ids.length, result: json };
  } catch (e: any) {
    return { delivered: false, error: e?.name === "AbortError" ? "Web App sheet tidak menjawab (timeout)." : String(e?.message || e) };
  } finally {
    clearTimeout(timer);
  }
}

// =====================================================================
// GET: meta / snapshot / delta (dibaca halaman Master Customer)
// =====================================================================
export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const op = searchParams.get("op") || "";
    const conn = getTiDBClient();
    await ensureTables(conn);

    if (op === "meta") {
      const rows = (await conn.execute(
        "SELECT tab, headers_json, formula_cols_json, row_count, updated_ms FROM sheet_customer_meta"
      )) as any[];
      const tabs: Record<string, any> = {};
      for (const t of SHEET_TABS) {
        const r = rows.find((x) => x.tab === t.id);
        const srcFormula = new Set(parseJson<string[]>(r?.formula_cols_json, []));
        tabs[t.id] = {
          synced: parseJson<string[]>(r?.headers_json, []).length > 0,
          // Kolom tampilan yang di sheet berisi rumus (tidak bisa diubah dari aplikasi).
          formulaCols: DISPLAY_COLUMNS.filter((c) => {
            const src = t.columnMap[c];
            return Boolean(src && srcFormula.has(src));
          }),
          rowCount: Number(r?.row_count || 0),
          updatedMs: Number(r?.updated_ms || 0),
        };
      }
      const linked = await getSetting(conn, "sheet_customer_linked");
      return Response.json(
        { success: true, serverMs: Date.now(), sheetConnected: Boolean(linked), tabs },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    const tab = getSheetTab(String(searchParams.get("tab") || ""));
    if (!tab) return Response.json({ success: false, error: "Tab tidak dikenal." }, { status: 400 });

    if (op === "snapshot") {
      const cursor = String(searchParams.get("cursor") || "");
      const limit = Math.min(Math.max(Number(searchParams.get("limit") || SNAPSHOT_PAGE), 100), SNAPSHOT_PAGE);
      const asOf = Date.now();
      const rows = (await conn.execute(
        `SELECT row_key, row_no, data_json FROM sheet_customer_rows
         WHERE tab = ? AND is_deleted = 0 AND row_key > ? ORDER BY row_key ASC LIMIT ?`,
        [tab.id, cursor, limit]
      )) as any[];
      const payload = {
        success: true,
        tab: tab.id,
        asOf,
        rows: rows.map((r) => [r.row_key, Number(r.row_no || 0), onlyDisplayColumns(parseJson<RowObj>(r.data_json, {}))]),
        nextCursor: rows.length === limit ? rows[rows.length - 1].row_key : null,
      };
      const versioned = Boolean(searchParams.get("v"));
      return jsonGz(req, payload,
        versioned
          ? {
              "Cache-Control": "public, max-age=0, s-maxage=86400",
              "CDN-Cache-Control": "public, s-maxage=86400",
              "Vercel-CDN-Cache-Control": "public, s-maxage=86400",
            }
          : { "Cache-Control": "no-store" }
      );
    }

    if (op === "delta") {
      const since = Number(searchParams.get("since") || 0);
      const serverMs = Date.now();
      const rows = (await conn.execute(
        `SELECT row_key, row_no, data_json, is_deleted, updated_ms FROM sheet_customer_rows
         WHERE tab = ? AND updated_ms > ? ORDER BY updated_ms ASC LIMIT ?`,
        [tab.id, since, DELTA_LIMIT + 1]
      )) as any[];
      if (rows.length > DELTA_LIMIT) {
        return Response.json({ success: true, tab: tab.id, serverMs, tooMany: true, rows: [] }, { headers: { "Cache-Control": "no-store" } });
      }
      return jsonGz(
        req,
        {
          success: true,
          tab: tab.id,
          serverMs,
          rows: rows.map((r) => [r.row_key, Number(r.row_no || 0), Number(r.is_deleted) === 1 ? null : onlyDisplayColumns(parseJson<RowObj>(r.data_json, {}))]),
        },
        { "Cache-Control": "no-store" }
      );
    }

    return Response.json({ success: false, error: "Operasi tidak dikenal." }, { status: 400 });
  } catch (err: any) {
    console.error("[sheet-customers GET]", err);
    return Response.json({ success: false, error: String(err?.message || err) }, { status: 500 });
  }
}

// =====================================================================
// POST: dari script sheet (bertoken) dan dari aplikasi (app_update)
// =====================================================================
export async function POST(req: Request) {
  try {
    const conn = getTiDBClient();
    await ensureTables(conn);
    let body: any = {};
    try {
      body = await req.json();
    } catch {}
    const op = String(body?.op || "");

    // ---------- Dari script Google Sheet ----------
    if (op === "register") {
      const denied = await requireToken(conn, body);
      if (denied) return denied;
      // Tanpa webhookUrl: script hanya menandai sudah terpasang (mode jemput tiap 1 menit).
      const url = String(body?.webhookUrl || "").trim();
      if (url) {
        if (!/^https:\/\/script\.google\.com\//.test(url)) {
          return Response.json({ success: false, error: "URL Web App tidak valid." }, { status: 400 });
        }
        await setSetting(conn, "sheet_customer_webhook_url", url);
      }
      await setSetting(conn, "sheet_customer_linked", String(Date.now()));
      return Response.json({ success: true });
    }

    if (op === "sheet_push") {
      const denied = await requireToken(conn, body);
      if (denied) return denied;
      const tab = getSheetTab(String(body?.tab || ""));
      if (!tab) return Response.json({ success: false, error: "Tab tidak dikenal." }, { status: 400 });
      const headers = sanitizeHeaders(body?.headers);
      if (headers.length === 0) return Response.json({ success: false, error: "Header kosong." }, { status: 400 });
      const formulaCols = sanitizeHeaders(body?.formulaCols);
      const rows: IncomingRow[] = Array.isArray(body?.rows) ? body.rows : [];
      const deleteKeys: string[] = Array.isArray(body?.deleteKeys) ? body.deleteKeys.map(String).filter(Boolean) : [];

      // Jalur cepat: script hanya membaca baris yang diedit (tanpa memeriksa ID kembar di seluruh tab).
      // Server memastikan kunci itu memang milik baris yang sama; bila ragu -> conflict, script membaca penuh.
      if (body?.fast === true) {
        const fastRows = rows.filter((r) => r && r.key).slice(0, 50);
        if (fastRows.length !== rows.length || fastRows.length === 0) {
          return Response.json({ success: false, conflict: true });
        }
        const keys = fastRows.map((r) => String(r.key).slice(0, 150));
        const owned = (await conn.execute(
          `SELECT row_key, row_no FROM sheet_customer_rows WHERE tab = ? AND is_deleted = 0 AND (${keys
            .map(() => "row_key = ? OR row_key LIKE ?")
            .join(" OR ")})`,
          [tab.id, ...keys.flatMap((k) => [k, k.replace(/[\\%_]/g, (m) => "\\" + m) + "#%"])]
        )) as Array<{ row_key: string; row_no: number }>;
        for (const r of fastRows) {
          const k = String(r.key).slice(0, 150);
          const same = owned.filter((o) => o.row_key === k || o.row_key.startsWith(k + "#"));
          // Ada kembaran (#2), atau kunci ini tercatat di nomor baris lain -> periksa penuh.
          if (same.some((o) => o.row_key !== k) || same.some((o) => Number(o.row_no) !== Number(r.rowNo || 0))) {
            return Response.json({ success: false, conflict: true });
          }
        }
      }

      const { changed, changedRows } = await writeMirrorRows(conn, tab.id, headers, rows, "Google Sheet");
      let deleted = 0;
      if (deleteKeys.length) {
        const keepKeys = new Set(rows.map((r) => String(r.key)));
        const del = deleteKeys.filter((k) => !keepKeys.has(k)).slice(0, 1000);
        if (del.length) {
          await conn.execute(
            `UPDATE sheet_customer_rows SET is_deleted = 1, updated_ms = ? WHERE tab = ? AND is_deleted = 0 AND row_key IN (${del.map(() => "?").join(", ")})`,
            [Date.now(), tab.id, ...del]
          );
          deleted = del.length;
        }
      }
      if (tab.id === "MBI" || tab.id === "MAI") {
        if (changedRows.length) await upsertCustomersTable(conn, tab.id, changedRows);
      }
      await saveMeta(conn, tab.id, headers, formulaCols.length ? formulaCols : null, changed > 0 || deleted > 0);
      if (changed > 0 || deleted > 0) await broadcastCustomersSignal();
      return Response.json({ success: true, changed, deleted });
    }

    if (op === "sheet_reconcile") {
      // Script mengirim SELURUH kunci tab + hash. Server membalas kunci yang perlu dikirim ulang,
      // dan menandai terhapus baris yang sudah tidak ada di sheet.
      const denied = await requireToken(conn, body);
      if (denied) return denied;
      const tab = getSheetTab(String(body?.tab || ""));
      if (!tab) return Response.json({ success: false, error: "Tab tidak dikenal." }, { status: 400 });
      const items: Array<[string, string, number]> = Array.isArray(body?.items) ? body.items : [];
      if (items.length === 0) return Response.json({ success: false, error: "Daftar kunci kosong." }, { status: 400 });
      const headers = sanitizeHeaders(body?.headers);
      const formulaCols = sanitizeHeaders(body?.formulaCols);

      const existing = (await conn.execute(
        "SELECT row_key, row_hash, row_no, is_deleted FROM sheet_customer_rows WHERE tab = ?",
        [tab.id]
      )) as Array<{ row_key: string; row_hash: string; row_no: number; is_deleted: number }>;
      const exMap = new Map(existing.map((e) => [e.row_key, e]));
      const sheetKeys = new Set<string>();
      const need: string[] = [];
      const reorder: Array<[string, number]> = [];
      for (const [k, h, no] of items) {
        const key = String(k).slice(0, 160);
        sheetKeys.add(key);
        const ex = exMap.get(key);
        if (!ex || ex.row_hash !== h || Number(ex.is_deleted) === 1) need.push(key);
        else if (Number(ex.row_no) !== Number(no)) reorder.push([key, Number(no)]);
      }
      const toDelete = existing.filter((e) => Number(e.is_deleted) === 0 && !sheetKeys.has(e.row_key)).map((e) => e.row_key);
      const now = Date.now();
      for (let i = 0; i < toDelete.length; i += WRITE_BATCH) {
        const slice = toDelete.slice(i, i + WRITE_BATCH);
        await conn.execute(
          `UPDATE sheet_customer_rows SET is_deleted = 1, updated_ms = ? WHERE tab = ? AND row_key IN (${slice.map(() => "?").join(", ")})`,
          [now, tab.id, ...slice]
        );
      }
      // Urutan baris saja yang berubah: simpan diam-diam (tanpa memicu unduhan ulang di laptop).
      for (let i = 0; i < reorder.length; i += WRITE_BATCH) {
        const slice = reorder.slice(i, i + WRITE_BATCH);
        await conn.execute(
          `INSERT INTO sheet_customer_rows (tab, row_key, row_no) VALUES ${slice.map(() => "(?, ?, ?)").join(", ")}
           ON DUPLICATE KEY UPDATE row_no = VALUES(row_no)`,
          slice.flatMap(([k, no]) => [tab.id, k, no])
        );
      }
      if (headers.length) await saveMeta(conn, tab.id, headers, formulaCols, toDelete.length > 0);
      if (toDelete.length > 0) await broadcastCustomersSignal();
      return Response.json({ success: true, need, deleted: toDelete.length, reordered: reorder.length });
    }

    if (op === "queue_pull") {
      const denied = await requireToken(conn, body);
      if (denied) return denied;
      const rows = (await conn.execute(
        "SELECT id, tab, row_key, payload_json FROM sheet_customer_queue ORDER BY id ASC LIMIT 200"
      )) as any[];
      return Response.json({
        success: true,
        items: rows.map((r) => ({ id: Number(r.id), tab: r.tab, rowKey: r.row_key, ...parseJson<any>(r.payload_json, {}) })),
      });
    }

    if (op === "queue_ack") {
      const denied = await requireToken(conn, body);
      if (denied) return denied;
      const ids = (Array.isArray(body?.ids) ? body.ids : []).map(Number).filter(Boolean).slice(0, 500);
      if (ids.length) await conn.execute(`DELETE FROM sheet_customer_queue WHERE id IN (${ids.map(() => "?").join(", ")})`, ids);
      return Response.json({ success: true, acked: ids.length });
    }

    // ---------- Dari aplikasi (form edit Master Customer) ----------
    if (op === "app_update") {
      const tab = getSheetTab(String(body?.tab || ""));
      if (!tab) return Response.json({ success: false, error: "Tab tidak dikenal." }, { status: 400 });
      if (!tab.editableInApp) {
        return Response.json({ success: false, error: `Tab ${tab.label} hanya bisa diubah di Google Sheet.` }, { status: 403 });
      }
      const userName = String(body?.user || "").trim().slice(0, 128);
      if (!userName) return Response.json({ success: false, error: "Nama pengguna wajib ada." }, { status: 400 });
      const isCreate = Boolean(body?.create);
      const rowKey = String(body?.rowKey || "").trim().slice(0, 160);
      if (!rowKey) return Response.json({ success: false, error: "Kunci baris kosong." }, { status: 400 });

      const metaRows = (await conn.execute(
        "SELECT headers_json, formula_cols_json FROM sheet_customer_meta WHERE tab = ? LIMIT 1",
        [tab.id]
      )) as any[];
      const headers = parseJson<string[]>(metaRows?.[0]?.headers_json, []);
      const formulaCols = new Set(parseJson<string[]>(metaRows?.[0]?.formula_cols_json, []));
      if (headers.length === 0) {
        return Response.json({ success: false, error: "Tab ini belum pernah disinkronkan dari Google Sheet." }, { status: 409 });
      }
      // Perubahan datang dengan nama kolom TAMPILAN; diterjemahkan ke nama kolom asli sheet.
      const rawChanges = body?.changes && typeof body.changes === "object" ? body.changes : {};
      const changes: RowObj = {}; // kunci = kolom tampilan
      const sourceChanges: RowObj = {}; // kunci = kolom asli sheet
      for (const [col, v] of Object.entries(rawChanges)) {
        if (!(DISPLAY_COLUMNS as readonly string[]).includes(col)) continue;
        const src = tab.columnMap[col as DisplayColumn];
        if (!src || !headers.includes(src)) continue;
        if (formulaCols.has(src)) continue; // kolom rumus tidak boleh ditimpa
        if (!isCreate && tab.keyColumns.includes(col as DisplayColumn)) continue; // kunci baris tidak diubah lewat aplikasi
        const val = cleanVal(v).slice(0, 5000);
        changes[col] = val;
        sourceChanges[src] = val;
      }
      if (Object.keys(changes).length === 0) {
        return Response.json({ success: false, error: "Tidak ada kolom yang boleh diubah." }, { status: 400 });
      }

      const cur = (await conn.execute(
        "SELECT data_json, is_deleted FROM sheet_customer_rows WHERE tab = ? AND row_key = ? LIMIT 1",
        [tab.id, rowKey]
      )) as any[];
      if (isCreate && cur?.[0] && Number(cur[0].is_deleted) === 0) {
        return Response.json({ success: false, error: "ID ini sudah ada di tab tersebut." }, { status: 409 });
      }
      if (!isCreate && (!cur?.[0] || Number(cur[0].is_deleted) === 1)) {
        return Response.json({ success: false, error: "Baris tidak ditemukan." }, { status: 404 });
      }
      const merged: RowObj = { ...onlyDisplayColumns(parseJson<RowObj>(cur?.[0]?.data_json, {})), ...changes };
      for (const k of Object.keys(merged)) if (!merged[k]) delete merged[k];
      const now = Date.now();
      // row_hash dikosongkan: pencocokan berikutnya mengambil ulang baris persis dari sheet.
      await conn.execute(
        `INSERT INTO sheet_customer_rows (tab, row_key, row_no, data_json, row_hash, is_deleted, updated_ms, updated_by)
         VALUES (?, ?, 999999, ?, '', 0, ?, ?)
         ON DUPLICATE KEY UPDATE data_json = VALUES(data_json), row_hash = '', is_deleted = 0,
           updated_ms = VALUES(updated_ms), updated_by = VALUES(updated_by)`,
        [tab.id, rowKey, JSON.stringify(merged), now, userName]
      );
      if (tab.id === "MBI" || tab.id === "MAI") {
        const srcRow: RowObj = {};
        for (const col of DISPLAY_COLUMNS) {
          const src = tab.columnMap[col];
          if (src && merged[col]) srcRow[src] = merged[col];
        }
        await upsertCustomersTable(conn, tab.id, [srcRow]);
      }
      if (isCreate) await saveMeta(conn, tab.id, null, null, true);
      else await conn.execute("UPDATE sheet_customer_meta SET updated_ms = ? WHERE tab = ?", [now, tab.id]);

      const ins = (await conn.execute(
        "INSERT INTO sheet_customer_queue (tab, row_key, payload_json, created_ms) VALUES (?, ?, ?, ?)",
        [tab.id, rowKey, JSON.stringify({ changes: sourceChanges, create: isCreate, user: userName }), now],
        { fullResult: true }
      )) as any;
      const queueId = Number(ins?.lastInsertId || 0);
      await broadcastCustomersSignal(true);

      // Kirim langsung hanya bila Web App bisa dipanggil (terdaftar). Jika tidak, sheet menjemputnya (±1 menit).
      let sheet: { delivered: boolean; result?: any; error?: string } = { delivered: false };
      const hasWebhook = Boolean(await getSetting(conn, "sheet_customer_webhook_url"));
      if (queueId && hasWebhook) sheet = await pushQueueToSheet(conn, [queueId]);
      const skippedSrc: string[] = sheet.result?.skipped || [];
      const skipped = DISPLAY_COLUMNS.filter((c) => {
        const src = tab.columnMap[c];
        return Boolean(src && skippedSrc.includes(src));
      });
      return Response.json({
        success: true,
        row: merged,
        sheetDelivered: sheet.delivered,
        sheetQueued: !sheet.delivered && queueId > 0,
        sheetError: sheet.delivered ? undefined : sheet.error,
        skippedFormulaCells: skipped,
      });
    }

    return Response.json({ success: false, error: "Operasi tidak dikenal." }, { status: 400 });
  } catch (err: any) {
    console.error("[sheet-customers POST]", err);
    return Response.json({ success: false, error: String(err?.message || err) }, { status: 500 });
  }
}
