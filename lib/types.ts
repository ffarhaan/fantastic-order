export interface FakturRecord {
  orderDate: string;
  transactionDate?: string;
  orderNumber: string;
  referenceOrderNumber?: string;
  invoiceNumber: string;
  invoiceKey: string;
  jenisTransaksi: "ORA" | "DOO";
  customerName: string;
  itemCode: string;
  itemDescription: string;
  qty: number | string;
  uom: string;
  lotNumber: string;
  totalHarga: number;
  kategori: "1P" | "2P" | "3P" | string;
  dklk?: "DK" | "LK" | "-" | string;
  kategoriProduk?: string;
  klasifikasiObat?: "Prekursor" | "OOT";
  isDoubleInv: boolean;
  isRetur?: boolean;
  status_cetak?: boolean;
  printed_at?: string | null;
  printed_by?: string | null;
  entity?: "MAI" | "MBI";
  noInvoiceCetakan?: string;
  sourceFile?: string;
  rowIndex?: number;
}

export interface FirestoreFakturDoc {
  id: string;
  no_faktur: string;
  no_sales_order: string;
  customer_name: string;
  order_date: string;
  transaction_date?: string;
  jenis_transaksi: string;
  kategori: string;
  entity?: "MAI" | "MBI";
  status_cetak?: boolean;
  printed_at?: string | null;
  printed_by?: string | null;
  extra: {
    nama_pelanggan?: string;
    order_date?: string;
    transaction_date?: string;
    accounting_date?: string;
    jenis_transaksi?: string;
    kategori?: string;
    total_harga?: number;
    items?: Array<{
      item_code: string;
      item_description: string;
      kategori_produk: string;
      qty: number | string;
      uom: string;
      lot_number: string;
      total_harga: number;
      order_number?: string;
      reference_order_number?: string;
      klasifikasi_obat?: string;
      [key: string]: unknown;
    }>;
    [key: string]: unknown;
  };
  updated_at?: string;
  imported_at?: string;
  source_file?: string;
}

export interface PrintState {
  printedKeys: string[];
  printedAtMap: Record<string, string>;
  printedByMap?: Record<string, string>;
  updatedAt: string;
}

export interface InvoiceProgression {
  prev1P?: string | null;
  new1P?: string | null;
  range1P?: string | null;
  prev1PDoo?: string | null;
  new1PDoo?: string | null;
  range1PDoo?: string | null;
  prev2P?: string | null;
  new2P?: string | null;
  range2P?: string | null;
  prev3P?: string | null;
  new3P?: string | null;
  range3P?: string | null;
  prevDoo?: string | null;
  newDoo?: string | null;
  rangeDoo?: string | null;
  prevOra?: string | null;
  newOra?: string | null;
  rangeOra?: string | null;
  updatedAt?: string;
}

export interface FakturGroup {
  key: string;
  invoiceNumber: string;
  invoiceKey: string;
  so: string;
  items: FakturRecord[];
  orderDate: string;
  transactionDate?: string;
  jenisTransaksi: "ORA" | "DOO";
  customerName: string;
  normCust?: string;
  cleanInv?: string;
  kategori: "1P" | "2P" | "3P" | string;
  dklk?: "DK" | "LK" | "-" | string;
  kategoriProduk: string;
  hasPrekursor: boolean;
  hasOOT: boolean;
  hasCCP: boolean;
  hasPKRT?: boolean;
  hasAlkes: boolean;
  hasFarma: boolean;
  isDoubleInv: boolean;
  isRetur?: boolean;
  totalHarga: number;
  totalItems: number;
  entity?: "MAI" | "MBI";
  allPrinted: boolean;
  printedAt: string | null;
  printedBy?: string | null;
  searchStr?: string;
  invNum?: number;
  printTimeMs?: number;
  hasActiveComplaint?: boolean;
  complaintCount?: number;
  isQcQueue?: boolean;
  checker?: string;
  packer?: string;
  picker?: string;
  noDo?: string;
  waktuKirim?: string;
  barangCatatan?: number;
  isQcDone?: boolean;
  qcDoneStatus?: string;
  sheetRow?: number;
  qcUpdatedAt?: string;
}

export interface UploadNotification {
  warehouse?: "MBI" | "MAI";
  fileName: string;
  prevOra?: string | null;
  maxOra?: string;
  rangeOra?: string | null;
  prevDoo?: string | null;
  maxDoo?: string;
  rangeDoo?: string | null;
  prev1PDoo?: string | null;
  max1PDoo?: string;
  range1PDoo?: string | null;
  prev2P?: string | null;
  max2P?: string;
  range2P?: string | null;
  prev3P?: string | null;
  max3P?: string;
  range3P?: string | null;
  totalItems?: number;
  totalInvoices?: number;
  newUnprinted: number;
  brandNewCount?: number;
  time: string;
  uploaderId?: string;
  uploadedAtMs?: number;
}

export interface ActiveUserPresence {
  name: string;
  role: "admin" | "readonly";
  lastActive: number;
  deviceId: string;
}

export interface PrintSignalPayload {
  keys: string[];
  status: boolean;
  printedAt: string | null;
  printedBy?: string | null;
  senderId: string;
  ts: number;
}

// 🏥 Master Customer Record
export interface CustomerRecord {
  id: string;
  customer_id_oracle: string;
  name: string;
  status_merchant: string;
  phone: string;
  email: string;
  address: string;
  vat_id: string;
  nik: string;
  owner_name: string;
  owner_address: string;
  sia_number: string;
  sia_expired: string;
  sipa_number: string;
  sipa_expired: string;
  apj_name: string;
  sipnap_code: string;
  site_bill_to: string;
  site_ship_to: string;
  branch: string;
  zone: string;
  category: string;
  halodoc_pharma: string;
  is_active_2p: string;
  document_url?: string;
  document_name?: string;
  npwp_drive_url?: string;
  npwp_file_url?: string;
  coa_rec?: string;
  coa_rev?: string;
  warehouse?: string;
  order_status?: string;
  doc_count?: number;
  created_at?: string;
}

// ⚠️ Shipment Return / Komplain Record
export interface ShipmentReturnRecord {
  id: number;
  pbf: string;
  customer_name: string;
  invoice_no: string;
  so_no: string;
  product_name: string;
  qty: number;
  batch_no: string;
  expiry_date: string;
  reason: string;
  invoice_date: string;
  week: number;
  category: string;
  month: number;
  report_date: string;
  confirm: string;
  action: string;
  nota_retur_no: string;
  resolved_date: string;
  status: string; // 'Resolved' | 'Pending' | 'In Progress' | 'Approve'
  note: string;
  person: string;
  root_cause: string;
  photo_url?: string;
  video_url?: string;
  description?: string;
  reject_reason?: string;
  reject_media_url?: string;
  inprogress_type?: "Operasional" | "Klaim & Retur" | string;
  created_at?: string;
}
