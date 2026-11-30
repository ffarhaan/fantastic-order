const XLSX = require("xlsx");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

console.log("Building ultra-compact Master Customer dataset...");
const wb = XLSX.readFile("CUSTOMER MBI & MAI (1).xlsx");

const normalizeDate = (val) => {
  if (!val) return "";
  if (typeof val === "number") {
    const date = new Date(Math.round((val - 25569) * 86400 * 1000));
    return isNaN(date.getTime()) ? String(val) : date.toISOString().split("T")[0];
  }
  const s = String(val).trim();
  if (!s || s === "-" || s === "#N/A") return "";
  return s;
};

const cleanStr = (val) => {
  if (val === undefined || val === null) return "";
  const s = String(val).trim();
  if (s === "-" || s === "#N/A" || s === "null" || s === "undefined") return "";
  return s;
};

const COLS = [
  "id",                 // 0
  "customer_id_oracle", // 1
  "name",               // 2
  "status_merchant",    // 3
  "phone",              // 4
  "email",              // 5
  "address",            // 6
  "npwp",               // 7
  "nik",                // 8
  "nitku",              // 9
  "nama_pemilik_npwp",  // 10
  "alamat_wajib_pajak", // 11
  "sia_number",         // 12
  "sia_expired",        // 13
  "sipa_number",        // 14
  "sipa_expired",       // 15
  "apj_name",           // 16
  "kode_sipnap",        // 17
  "note_kelengkapan",   // 18
  "document_remarks",   // 19
  "remarks_apotek",     // 20
];

function getCompactRows(sheetName, isUnion = false) {
  const ws = wb.Sheets[sheetName];
  if (!ws) return [];
  const rawRows = XLSX.utils.sheet_to_json(ws, { header: 1 });
  let headerRowIdx = 0;
  if (!rawRows[0] || rawRows[0].length === 0) headerRowIdx = 1;
  const dataRows = rawRows.slice(headerRowIdx + 1);

  const result = [];
  for (let idx = 0; idx < dataRows.length; idx++) {
    const rawR = dataRows[idx];
    if (!rawR || !rawR.some((c) => c !== undefined && c !== null && String(c).trim() !== "")) {
      continue;
    }
    // RULE FOR UNION: STRICTLY READ ONLY COLUMNS 0 TO 27 (A to AB)
    const r = isUnion ? rawR.slice(0, 28) : rawR;

    const id = cleanStr(r[0]);
    const oracleId = cleanStr(r[1]);
    const name = cleanStr(r[2]);
    const status = cleanStr(r[3]).toUpperCase() || "ACTIVE";
    const phone = cleanStr(r[4]);
    const email = cleanStr(r[5]);
    const address = cleanStr(r[6]);
    const npwp = cleanStr(r[7]);
    const nik = cleanStr(r[8]);
    const nitku = cleanStr(r[9]);
    const npwpOwner = cleanStr(r[10]);
    const npwpAddress = cleanStr(r[11]);
    const siaNumber = cleanStr(r[12]);
    const siaExpired = normalizeDate(r[13]);
    const sipaNumber = cleanStr(r[14]);
    const sipaExpired = normalizeDate(r[15]);
    const apjName = cleanStr(r[16]);
    const sipnap = cleanStr(r[17]);
    const noteKelengkapan = cleanStr(r[25]);
    const rawRemarks = cleanStr(r[26]);
    const remarksApotek = cleanStr(r[27]);

    let documentRemarks = "";
    if (rawRemarks) {
      const up = rawRemarks.toUpperCase();
      if (up.includes("DONE") || up.includes("LENGKAP")) {
        documentRemarks = "Done";
      } else if (up.includes("HARDCOPY") || up.includes("BELUM") || up.includes("SPEC")) {
        documentRemarks = "Hardcopy Belum Ada";
      } else {
        documentRemarks = rawRemarks;
      }
    }

    if (!id && !oracleId && !name) continue;

    // Compact tuple
    result.push([
      id || oracleId,
      oracleId,
      name,
      status,
      phone,
      email,
      address,
      npwp,
      nik,
      nitku,
      npwpOwner,
      npwpAddress,
      siaNumber,
      siaExpired,
      sipaNumber,
      sipaExpired,
      apjName,
      sipnap,
      noteKelengkapan,
      documentRemarks,
      remarksApotek,
    ]);
  }
  return result;
}

const mbiRows = getCompactRows("MASTER CUSTOMER MBI", false);
const maiRows = getCompactRows("MASTER CUSTOMER MAI", false);
const gabunganRows = getCompactRows("CUSTOMER MAI & MBI (pisah)", true); // columns A-AB only!
const doubleRows = getCompactRows("CUSTOMER DOUBLE MAI & MBI", false);
const singleMbiRows = getCompactRows("SINGLE MBI", false);
const singleMaiRows = getCompactRows("SINGLE MAI", false);

// Extract Dashboard rows
const dashboardWs = wb.Sheets["Dashboard"];
const dashboardRaw = dashboardWs ? XLSX.utils.sheet_to_json(dashboardWs, { header: 1 }) : [];
const dashboardMetrics = [];
dashboardRaw.slice(3, 10).forEach((r) => {
  if (r && r[1]) {
    dashboardMetrics.push({
      no: r[0],
      tabName: cleanStr(r[1]),
      total: cleanStr(r[2]),
      gudang: cleanStr(r[3]),
      status: cleanStr(r[4]),
      keterangan: cleanStr(r[5]),
    });
  }
});

const compactDataset = {
  version: "2.1",
  cols: COLS,
  generatedAt: new Date().toISOString(),
  dashboard: dashboardMetrics,
  counts: {
    mbi: mbiRows.length,
    mai: maiRows.length,
    gabungan: gabunganRows.length,
    double: doubleRows.length,
    singleMbi: singleMbiRows.length,
    singleMai: singleMaiRows.length,
  },
  tabs: {
    mbi: mbiRows,
    mai: maiRows,
    gabungan: gabunganRows,
    double: doubleRows,
    singleMbi: singleMbiRows,
    singleMai: singleMaiRows,
  },
};

const jsonStr = JSON.stringify(compactDataset);
const gzipped = zlib.gzipSync(Buffer.from(jsonStr), { level: 9 });

const outDir = path.join(__dirname, "..", "public", "data");
if (!fs.existsSync(outDir)) {
  fs.mkdirSync(outDir, { recursive: true });
}
const outPath = path.join(outDir, "master_customers_compact.json");
fs.writeFileSync(outPath, jsonStr);
const gzPath = path.join(outDir, "master_customers_compact.json.gz");
fs.writeFileSync(gzPath, gzipped);

console.log(`master_customers_compact.json size: ${(jsonStr.length / 1024 / 1024).toFixed(2)} MB`);
console.log(`master_customers_compact.json.gz (compressed) size: ${(gzipped.length / 1024).toFixed(2)} KB!`);
