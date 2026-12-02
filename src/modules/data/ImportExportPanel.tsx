import {
  IconAlertCircle,
  IconCheck,
  IconChevronDown,
  IconChevronUp,
  IconDownload,
  IconFileSpreadsheet,
  IconLoader2,
  IconRefresh,
  IconUpload,
  IconX,
} from '@tabler/icons-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../../app/AppProvider';
import { erpFetch } from '../../core/erpFetch';
import { formatDateTime } from '../../core/format';
import { hasCapability } from '../../core/permissions';
import { PRODUCT_LINES, type ProductLineKey } from '../../core/productLines';
import {
  autoMapColumns,
  buildErrorCsvText,
  buildItemsExportSheet,
  downloadImportTemplate,
  exportSheetsToBrowser,
  getItemFieldSpecsForLine,
  getProductLineSheetName,
  IMPORT_FIELD_SPECS,
  mapAndValidateImportRows,
  parseSpreadsheetBuffer,
  triggerBrowserDownload,
  type ImportEntityType,
  type ItemImportProductLine,
} from '../../core/spreadsheet';
import { supabase } from '../../core/supabase';
import type { ImportJobResult } from '../../types/decorbiz';

interface ImportJobHistoryRow {
  id: string;
  import_type: string;
  file_name: string;
  duplicate_mode: string;
  total_rows: number;
  inserted_count: number;
  updated_count: number;
  skipped_count: number;
  error_count: number;
  errors?: Array<{ row?: number | string; name?: string; error?: string }>;
  created_at: string;
}

type ItemsExportFilter = 'all' | 'active' | 'low_stock' | 'published_online';
type PreviewFilter = 'all' | 'valid' | 'invalid';

const IMPORT_CHUNK_SIZE = 200;

function inferProductLineFromSheetName(sheetName: string): ItemImportProductLine | null {
  const norm = sheetName.trim().toLowerCase();
  const matched = PRODUCT_LINES.find(
    (l) =>
      l.key === norm ||
      l.shortLabelEn.toLowerCase() === norm ||
      getProductLineSheetName(l.key).toLowerCase() === norm ||
      l.labelEn.toLowerCase() === norm
  );
  return matched ? matched.key : null;
}

export function ImportExportPanel({ onImported }: { onImported?: () => void }) {
  const { profile, session, language, showToast } = useApp();
  const canImportParties =
    profile?.role === 'owner' || profile?.role === 'manager' || profile?.role === 'accountant';
  const canImportItems =
    profile?.role === 'owner' || profile?.role === 'manager' || profile?.role === 'storekeeper';
  const canExportFull = hasCapability(profile?.role, 'export_data');
  const canExportItems = canExportFull || hasCapability(profile?.role, 'items');
  const canViewCost = hasCapability(profile?.role, 'view_profit');

  const [tab, setTab] = useState<'import' | 'export'>(
    canImportItems || canImportParties ? 'import' : 'export'
  );
  const [entityType, setEntityType] = useState<ImportEntityType>(
    canImportItems ? 'items' : 'parties'
  );
  const [importProductLine, setImportProductLine] = useState<ItemImportProductLine>('all');
  const [duplicateMode, setDuplicateMode] = useState<'skip' | 'update' | 'error'>('skip');
  const [adjustExistingStock, setAdjustExistingStock] = useState(false);
  const [fileName, setFileName] = useState('');
  const [rawBuffer, setRawBuffer] = useState<ArrayBuffer | null>(null);
  const [sheetNames, setSheetNames] = useState<string[]>([]);
  const [selectedSheet, setSelectedSheet] = useState('');
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [showAdvancedFields, setShowAdvancedFields] = useState(false);
  const [previewFilter, setPreviewFilter] = useState<PreviewFilter>('all');
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<string | null>(null);
  const [importResult, setImportResult] = useState<ImportJobResult | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [history, setHistory] = useState<ImportJobHistoryRow[]>([]);
  const [exporting, setExporting] = useState(false);
  const [itemsExportFilter, setItemsExportFilter] = useState<ItemsExportFilter>('all');
  const [itemsExportLine, setItemsExportLine] = useState<ItemImportProductLine>('all');
  const fileRef = useRef<HTMLInputElement>(null);

  const loadHistory = useCallback(async () => {
    if (session?.access_token) {
      try {
        const resp = await erpFetch('/api/erp/data/import-history', session.access_token);
        if (resp.ok) {
          const payload = (await resp.json()) as { history?: ImportJobHistoryRow[] };
          if (Array.isArray(payload?.history)) {
            setHistory(payload.history);
            return;
          }
        }
      } catch {
        // Fallback to direct query below
      }
    }
    const { data } = await supabase
      .from('import_jobs')
      .select(
        'id, import_type, file_name, duplicate_mode, total_rows, inserted_count, updated_count, skipped_count, error_count, errors, created_at'
      )
      .order('created_at', { ascending: false })
      .limit(12);
    setHistory((data as ImportJobHistoryRow[]) || []);
  }, [session?.access_token]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const clearLoadedFile = () => {
    setFileName('');
    setRawBuffer(null);
    setSheetNames([]);
    setSelectedSheet('');
    setHeaders([]);
    setRows([]);
    setMapping({});
    setParseError(null);
    setImportResult(null);
    setImportProgress(null);
    if (fileRef.current) fileRef.current.value = '';
  };

  const handleFileSelect = async (file: File | undefined) => {
    if (!file) return;
    setParseError(null);
    setImportResult(null);
    setImportProgress(null);
    try {
      const buf = await file.arrayBuffer();
      const parsed = await parseSpreadsheetBuffer(buf, file.name);
      const inferredLine =
        entityType === 'items' ? inferProductLineFromSheetName(parsed.selectedSheet) : null;
      const effectiveLine = inferredLine || importProductLine;
      if (inferredLine && inferredLine !== importProductLine) {
        setImportProductLine(inferredLine);
      }
      setRawBuffer(buf);
      setFileName(file.name);
      setSheetNames(parsed.sheetNames);
      setSelectedSheet(parsed.selectedSheet);
      setHeaders(parsed.headers);
      setRows(parsed.rows);
      setMapping(autoMapColumns(parsed.headers, entityType, effectiveLine));
    } catch (err) {
      setParseError(err instanceof Error ? err.message : 'Unable to read spreadsheet.');
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const handleSheetChange = async (nextSheet: string) => {
    if (!rawBuffer) return;
    try {
      const parsed = await parseSpreadsheetBuffer(rawBuffer, fileName, nextSheet);
      const inferredLine =
        entityType === 'items'
          ? inferProductLineFromSheetName(parsed.selectedSheet) ||
            (parsed.selectedSheet.trim().toLowerCase() === 'items' ? 'all' : null)
          : null;
      const effectiveLine = inferredLine || importProductLine;
      if (inferredLine && inferredLine !== importProductLine) {
        setImportProductLine(inferredLine);
      }
      setSelectedSheet(parsed.selectedSheet);
      setHeaders(parsed.headers);
      setRows(parsed.rows);
      setMapping(autoMapColumns(parsed.headers, entityType, effectiveLine));
      setImportResult(null);
    } catch (err) {
      setParseError(err instanceof Error ? err.message : 'Unable to switch sheet.');
    }
  };

  const validation = useMemo(() => {
    if (rows.length === 0) return { validRows: [], invalidRows: [] };
    return mapAndValidateImportRows(rows, mapping, entityType, {
      defaultProductLine: entityType === 'items' ? importProductLine : undefined,
    });
  }, [rows, mapping, entityType, importProductLine]);

  const fieldSpecs = useMemo(() => {
    const specs =
      entityType === 'items'
        ? getItemFieldSpecsForLine(importProductLine)
        : IMPORT_FIELD_SPECS.parties;
    if (entityType === 'items' && !canViewCost) {
      return specs.filter((s) => s.key !== 'purchase_price');
    }
    return specs;
  }, [entityType, importProductLine, canViewCost]);

  const { coreSpecs, advancedSpecs } = useMemo(() => {
    if (entityType !== 'items') {
      return { coreSpecs: fieldSpecs, advancedSpecs: [] as typeof fieldSpecs };
    }
    return {
      coreSpecs: fieldSpecs.filter((s) => s.core),
      advancedSpecs: fieldSpecs.filter((s) => !s.core),
    };
  }, [entityType, fieldSpecs]);

  const mappedCount = useMemo(
    () => fieldSpecs.filter((s) => Boolean(mapping[s.key])).length,
    [fieldSpecs, mapping]
  );

  const advancedMappedCount = useMemo(
    () => advancedSpecs.filter((s) => Boolean(mapping[s.key])).length,
    [advancedSpecs, mapping]
  );

  const previewRows = useMemo(() => {
    const list: Array<{
      index: number;
      status: 'valid' | 'invalid';
      name: string;
      subtitle: string;
      unit: string;
      price: string;
      cost: string;
      gst: string;
      stock: string;
      extra: string;
      error?: string;
    }> = [];

    if (previewFilter !== 'invalid') {
      validation.validRows.forEach((r, idx) => {
        if (entityType === 'items') {
          const sqft = r.sqft_per_box ? `${r.sqft_per_box} sq.ft/box` : '';
          const dims =
            r.size_length_mm && r.size_width_mm ? `${r.size_length_mm}x${r.size_width_mm}mm` : '';
          list.push({
            index: idx + 1,
            status: 'valid',
            name: String(r.name || ''),
            subtitle: [r.sku, r.product_line, r.category, r.brand].filter(Boolean).join(' · '),
            unit: r.alternate_unit
              ? `${r.unit} (1 ${r.alternate_unit} = ${r.conversion_factor})`
              : String(r.unit || 'pcs'),
            price: `₹${Number(r.selling_price || 0).toFixed(2)}`,
            cost:
              r.purchase_price !== null && r.purchase_price !== undefined
                ? `₹${Number(r.purchase_price).toFixed(2)}`
                : '—',
            gst: `${Number(r.gst_rate || 0)}%`,
            stock: String(r.opening_stock ?? 0),
            extra: [dims, sqft, r.is_published_online ? 'Online' : ''].filter(Boolean).join(' · ') || '—',
          });
        } else {
          list.push({
            index: idx + 1,
            status: 'valid',
            name: String(r.name || ''),
            subtitle: [r.party_type, r.phone, r.city].filter(Boolean).join(' · '),
            unit: String(r.opening_balance_type || 'to_receive'),
            price: `₹${Number(r.opening_balance || 0).toFixed(2)}`,
            cost: '—',
            gst: String(r.gstin || '—'),
            stock: `Limit ₹${Number(r.credit_limit || 0)}`,
            extra: String(r.email || r.pincode || '—'),
          });
        }
      });
    }

    if (previewFilter !== 'valid') {
      validation.invalidRows.forEach((errRow) => {
        list.push({
          index: errRow.row,
          status: 'invalid',
          name: errRow.name,
          subtitle: 'Validation failed',
          unit: '—',
          price: '—',
          cost: '—',
          gst: '—',
          stock: '—',
          extra: '—',
          error: errRow.error,
        });
      });
    }

    return list.slice(0, 25);
  }, [previewFilter, validation.validRows, validation.invalidRows, entityType]);

  const canRunImport =
    (entityType === 'parties' ? canImportParties : canImportItems) &&
    validation.validRows.length > 0 &&
    !importing;

  const handleExecuteImport = async () => {
    if (!canRunImport) return;
    setImporting(true);
    setImportResult(null);
    setImportProgress(null);

    try {
      if (entityType === 'parties') {
        const { data, error } = await supabase.rpc('import_parties_batch', {
          p_rows: validation.validRows,
          p_duplicate_mode: duplicateMode,
          p_file_name: fileName || 'parties.xlsx',
        });
        if (error) throw error;
        const res = data as ImportJobResult;
        setImportResult(res);
        showToast(
          `Imported: ${res.inserted_count} added · ${res.updated_count} updated · ${res.skipped_count} skipped`,
          res.error_count > 0 ? 'info' : 'success'
        );
      } else {
        const valid = validation.validRows;
        const totalChunks = Math.ceil(valid.length / IMPORT_CHUNK_SIZE);
        let consolidatedJobId: string | null = null;
        let insertedCount = 0;
        let updatedCount = 0;
        let skippedCount = 0;
        let errorCount = 0;
        const mergedErrors: Array<{ row: number; name: string; error: string }> = [];

        for (let c = 0; c < totalChunks; c += 1) {
          const offset = c * IMPORT_CHUNK_SIZE;
          const chunk = valid.slice(offset, offset + IMPORT_CHUNK_SIZE);
          setImportProgress(
            totalChunks > 1
              ? `Importing batch ${c + 1} of ${totalChunks} (${offset + chunk.length}/${valid.length} items)...`
              : `Importing ${valid.length} item(s)...`
          );

          const resp = await erpFetch(
            '/api/erp/data/import-items',
            session?.access_token ?? null,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                rows: chunk,
                duplicateMode,
                fileName: fileName || 'items.xlsx',
                productLine: importProductLine,
                adjustExistingStock: duplicateMode === 'update' && adjustExistingStock,
                rowOffset: offset,
                appendToJobId: consolidatedJobId,
              }),
            }
          );

          const bodyData = (await resp.json().catch(() => ({}))) as Partial<ImportJobResult> & {
            error?: string;
          };
          if (!resp.ok) {
            throw new Error(bodyData.error || `Batch ${c + 1} import failed.`);
          }

          consolidatedJobId = bodyData.job_id || consolidatedJobId;
          insertedCount += bodyData.inserted_count || 0;
          updatedCount += bodyData.updated_count || 0;
          skippedCount += bodyData.skipped_count || 0;
          errorCount += bodyData.error_count || 0;
          if (Array.isArray(bodyData.errors)) {
            mergedErrors.push(...bodyData.errors);
          }
        }

        const mergedRes: ImportJobResult = {
          job_id: consolidatedJobId || '',
          total_rows: valid.length,
          inserted_count: insertedCount,
          updated_count: updatedCount,
          skipped_count: skippedCount,
          error_count: errorCount,
          errors: mergedErrors,
        };
        setImportResult(mergedRes);
        showToast(
          `Imported: ${insertedCount} added · ${updatedCount} updated · ${skippedCount} skipped`,
          errorCount > 0 ? 'info' : 'success'
        );
      }

      await loadHistory();
      onImported?.();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Import failed.', 'error');
    } finally {
      setImporting(false);
      setImportProgress(null);
    }
  };

  const handleExportEntity = async (
    target: 'full_workbook' | 'parties' | 'items' | 'bills' | 'purchases' | 'expenses',
    format: 'xlsx' | 'csv'
  ) => {
    setExporting(true);
    try {
      const sheets: Array<{ name: string; headers: string[]; rows: Array<Array<unknown>> }> = [];

      if (target === 'full_workbook' || target === 'parties') {
        const [{ data: partyData, error: partyErr }, { data: addrData, error: addrErr }] =
          await Promise.all([
            supabase.from('party_balances').select('*').order('name'),
            supabase
              .from('party_addresses')
              .select('party_id, address_line1, city, state, pincode, is_default')
              .order('is_default', { ascending: false }),
          ]);
        if (partyErr) throw partyErr;
        if (addrErr) throw addrErr;

        const addrMap = new Map<
          string,
          { address_line1?: string | null; city?: string | null; state?: string | null; pincode?: string | null }
        >();
        for (const a of addrData || []) {
          if (!addrMap.has(a.party_id)) addrMap.set(a.party_id, a);
        }

        sheets.push({
          name: 'Parties',
          headers: [
            'Name',
            'Type',
            'Phone',
            'Email',
            'GSTIN',
            'Net Balance',
            'To Receive',
            'To Give',
            'Credit Limit',
            'Credit Days',
            'Address',
            'City',
            'State',
            'Pincode',
            'Notes',
          ],
          rows: (partyData || []).map((p) => {
            const addr = addrMap.get(p.party_id);
            return [
              p.name,
              p.party_type,
              p.phone || '',
              p.email || '',
              p.gstin || '',
              p.net_balance,
              p.to_receive,
              p.to_give,
              p.credit_limit,
              p.credit_days,
              addr?.address_line1 || '',
              addr?.city || '',
              addr?.state || '',
              addr?.pincode || '',
              p.notes || '',
            ];
          }),
        });
      }

      if (target === 'full_workbook' || target === 'items') {
        let itemsQuery = supabase.from('item_catalog_view').select('*').order('name');
        if (target === 'items') {
          if (itemsExportFilter === 'active') itemsQuery = itemsQuery.eq('is_active', true);
          if (itemsExportFilter === 'low_stock') itemsQuery = itemsQuery.eq('is_low_stock', true);
          if (itemsExportFilter === 'published_online') {
            itemsQuery = itemsQuery.eq('is_published_online', true);
          }
          if (itemsExportLine !== 'all') {
            itemsQuery = itemsQuery.eq('product_line', itemsExportLine);
          }
        }

        const [{ data: itemsData, error: itemsErr }, { data: convData, error: convErr }] =
          await Promise.all([
            itemsQuery,
            supabase
              .from('unit_conversions')
              .select('item_id, conversion_factor, item_units:alternate_unit_id(code)'),
          ]);
        if (itemsErr) throw itemsErr;
        if (convErr) throw convErr;

        const convMap = new Map<string, { code: string; factor: number }>();
        for (const c of convData || []) {
          if (!convMap.has(c.item_id)) {
            const unitJoin = c.item_units as { code?: string } | Array<{ code?: string }> | null;
            const altCode = Array.isArray(unitJoin) ? unitJoin[0]?.code : unitJoin?.code;
            if (altCode) {
              convMap.set(c.item_id, { code: altCode, factor: Number(c.conversion_factor || 0) });
            }
          }
        }

        const safeItems = (itemsData || []) as Array<Record<string, unknown>>;
        const exportLine: ItemImportProductLine =
          target === 'full_workbook' ? 'all' : itemsExportLine;

        sheets.push(
          buildItemsExportSheet(safeItems, convMap, {
            productLine: exportLine,
            canViewCost,
          })
        );

        // Append product-line-wise Excel sheets when exporting All Product Lines in XLSX
        if (exportLine === 'all' && (target === 'full_workbook' || format === 'xlsx')) {
          for (const lineDef of PRODUCT_LINES) {
            const hasLineItems = safeItems.some(
              (it) => (it.product_line || 'other_general') === lineDef.key
            );
            if (!hasLineItems) continue;
            sheets.push(
              buildItemsExportSheet(safeItems, convMap, {
                productLine: lineDef.key,
                canViewCost,
                sheetName: lineDef.shortLabelEn,
              })
            );
          }
        }

        if (target === 'full_workbook' && canViewCost) {
          sheets.push({
            name: 'Stock Valuation',
            headers: [
              'Item Name',
              'SKU',
              'Category',
              'Unit',
              'Qty On Hand',
              'Reserved Qty',
              'Available Qty',
              'Purchase Cost',
              'Selling Price',
              'Stock Cost Value',
            ],
            rows: safeItems
              .filter((i) => i.item_type === 'goods' && i.is_active)
              .map((i) => [
                i.name,
                i.sku || '',
                i.category_name || '',
                i.base_unit_code,
                i.qty_on_hand,
                i.reserved_qty ?? 0,
                i.available_qty ?? i.qty_on_hand,
                i.purchase_price ?? 0,
                i.selling_price,
                i.stock_value ?? 0,
              ]),
          });
        }
      }

      if (target === 'full_workbook' || target === 'bills') {
        const { data, error } = await supabase
          .from('bill_list_view')
          .select('*')
          .order('bill_date', { ascending: false })
          .limit(1000);
        if (error) throw error;
        sheets.push({
          name: 'Sales Bills',
          headers: [
            'Bill No',
            'Doc Type',
            'Status',
            'Payment Status',
            'Date',
            'Party',
            'Site',
            'Taxable',
            'Tax',
            'Grand Total',
            'Paid',
            'Balance',
          ],
          rows: (data || []).map((b) => [
            b.bill_number || 'DRAFT',
            b.doc_type,
            b.status,
            b.payment_status,
            b.bill_date,
            b.party_name,
            b.site_name || '',
            b.subtotal_taxable,
            b.tax_total,
            b.grand_total,
            b.paid_amount,
            b.balance_due,
          ]),
        });
      }

      if (target === 'full_workbook' || target === 'purchases') {
        const { data, error } = await supabase
          .from('purchase_list_view')
          .select('*')
          .order('bill_date', { ascending: false })
          .limit(1000);
        if (error) throw error;
        sheets.push({
          name: 'Purchases',
          headers: [
            'Purchase No',
            'Supplier Inv No',
            'Date',
            'Supplier',
            'Status',
            'Taxable',
            'Tax',
            'Grand Total',
            'Paid',
            'Balance',
          ],
          rows: (data || []).map((p) => [
            p.purchase_number || 'DRAFT',
            p.supplier_invoice_no || '',
            p.bill_date,
            p.party_name,
            p.status,
            p.subtotal_taxable,
            p.tax_total,
            p.grand_total,
            p.paid_amount,
            p.balance_due,
          ]),
        });
      }

      if (target === 'full_workbook' || target === 'expenses') {
        const { data, error } = await supabase
          .from('expense_list_view')
          .select('*')
          .order('expense_date', { ascending: false })
          .limit(1000);
        if (error) throw error;
        sheets.push({
          name: 'Expenses',
          headers: [
            'Expense No',
            'Date',
            'Category',
            'Paid To',
            'Mode',
            'Amount',
            'Status',
            'Notes',
          ],
          rows: (data || []).map((ex) => [
            ex.expense_number,
            ex.expense_date,
            ex.category_name_en,
            ex.paid_to || '',
            ex.payment_mode,
            ex.amount,
            ex.status,
            ex.notes || '',
          ]),
        });
      }

      const exportSuffix =
        target === 'items' && itemsExportLine !== 'all' ? `-${itemsExportLine}` : '';
      await exportSheetsToBrowser(
        `decorbiz-${target}${exportSuffix}-${new Date().toISOString().slice(0, 10)}`,
        sheets,
        target === 'full_workbook' ? 'xlsx' : format
      );
      showToast('Spreadsheet exported.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Export failed.', 'error');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold flex items-center gap-2">
            <IconFileSpreadsheet size={20} stroke={2} className="text-[var(--primary-dark)]" />
            <span>
              {language === 'hi' ? 'डेटा आयात / निर्यात (CSV & XLSX)' : 'CSV & XLSX Import / Export'}
            </span>
          </h2>
          <p className="text-xs text-[var(--text-muted)] mt-0.5">
            Download templates, auto-map showroom fields, preview & validate duplicates, or export
            round-trip spreadsheets.
          </p>
        </div>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setTab('import')}
            className={`h-9 px-3.5 rounded-lg border text-xs font-medium ${
              tab === 'import'
                ? 'bg-[var(--primary)] text-[var(--on-primary)] border-[var(--primary)]'
                : 'bg-[var(--surface)] border-[var(--border)]'
            }`}
          >
            Import CSV / XLSX
          </button>
          <button
            type="button"
            onClick={() => setTab('export')}
            className={`h-9 px-3.5 rounded-lg border text-xs font-medium ${
              tab === 'export'
                ? 'bg-[var(--primary)] text-[var(--on-primary)] border-[var(--primary)]'
                : 'bg-[var(--surface)] border-[var(--border)]'
            }`}
          >
            Export Business Data
          </button>
        </div>
      </div>

      {tab === 'import' && (
        <div className="space-y-5">
          <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4">
            <div
              className={`grid grid-cols-1 gap-4 items-end ${
                entityType === 'items' ? 'sm:grid-cols-2 lg:grid-cols-4' : 'sm:grid-cols-3'
              }`}
            >
              <div>
                <label className="block text-xs font-medium mb-1">1. Target Data Type</label>
                <select
                  value={entityType}
                  onChange={(e) => {
                    const nextType = e.target.value as ImportEntityType;
                    setEntityType(nextType);
                    setImportResult(null);
                    if (headers.length > 0) {
                      setMapping(
                        autoMapColumns(
                          headers,
                          nextType,
                          nextType === 'items' ? importProductLine : 'all'
                        )
                      );
                    }
                  }}
                  className="w-full h-10 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-sm"
                >
                  {canImportItems && <option value="items">Items, Specs & Stock Catalog</option>}
                  {canImportParties && (
                    <option value="parties">Parties (Customers & Suppliers)</option>
                  )}
                </select>
              </div>
              {entityType === 'items' && (
                <div>
                  <label className="block text-xs font-medium mb-1">
                    2. Product Line Template & Specs
                  </label>
                  <select
                    aria-label="Import product line"
                    value={importProductLine}
                    onChange={(e) => {
                      const nextLine = e.target.value as ItemImportProductLine;
                      setImportProductLine(nextLine);
                      setImportResult(null);
                      if (headers.length > 0) {
                        setMapping(autoMapColumns(headers, 'items', nextLine));
                      }
                    }}
                    className="w-full h-10 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-sm"
                  >
                    <option value="all">All Product Lines (Mixed / Multi-Sheet)</option>
                    {PRODUCT_LINES.map((line) => (
                      <option key={line.key} value={line.key}>
                        {language === 'hi' ? line.labelHi : line.labelEn}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div>
                <label className="block text-xs font-medium mb-1">
                  {entityType === 'items' ? '3. Duplicate Handling' : '2. Duplicate Handling'}
                </label>
                <select
                  value={duplicateMode}
                  onChange={(e) => setDuplicateMode(e.target.value as typeof duplicateMode)}
                  className="w-full h-10 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-sm"
                >
                  <option value="skip">Skip existing matching records</option>
                  <option value="update">Update existing prices / details</option>
                  <option value="error">Mark duplicates as errors</option>
                </select>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() =>
                    void downloadImportTemplate(
                      entityType,
                      'xlsx',
                      entityType === 'items' ? importProductLine : 'all'
                    )
                  }
                  className="h-10 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-muted)] text-xs font-medium inline-flex items-center gap-1.5"
                >
                  <IconDownload size={14} stroke={2} />
                  <span>Template .XLSX</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void downloadImportTemplate(
                      entityType,
                      'csv',
                      entityType === 'items' ? importProductLine : 'all'
                    )
                  }
                  className="h-10 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-muted)] text-xs font-medium inline-flex items-center gap-1.5"
                >
                  <IconDownload size={14} stroke={2} />
                  <span>Template .CSV</span>
                </button>
              </div>
            </div>

            {entityType === 'items' && duplicateMode === 'update' && (
              <label className="flex items-start gap-2.5 p-3 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={adjustExistingStock}
                  onChange={(e) => setAdjustExistingStock(e.target.checked)}
                  className="mt-0.5 rounded border-[var(--border)]"
                />
                <span>
                  <span className="font-semibold">Adjust live stock on existing items</span>
                  <span className="block text-[var(--text-muted)] mt-0.5">
                    When checked and Opening / Stock Qty is mapped, existing goods whose sheet
                    quantity differs from current Stock on Hand will record an automatic stock
                    adjustment ledger entry.
                  </span>
                </span>
              </label>
            )}

            <div className="pt-3 border-t border-[var(--border)] flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <input
                  ref={fileRef}
                  type="file"
                  accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  onChange={(e) => void handleFileSelect(e.target.files?.[0])}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  className="h-10 px-4 rounded-lg bg-[var(--primary)] hover:bg-[var(--primary-dark)] text-[var(--on-primary)] text-xs font-semibold inline-flex items-center gap-2"
                >
                  <IconUpload size={15} stroke={2} />
                  <span>{fileName ? `Replace File (${fileName})` : 'Choose CSV or Excel File'}</span>
                </button>

                {fileName && (
                  <button
                    type="button"
                    onClick={clearLoadedFile}
                    className="h-10 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-muted)] text-xs font-medium inline-flex items-center gap-1.5"
                  >
                    <IconX size={14} stroke={2} />
                    <span>Clear</span>
                  </button>
                )}

                {sheetNames.length > 1 && (
                  <select
                    value={selectedSheet}
                    onChange={(e) => void handleSheetChange(e.target.value)}
                    className="h-10 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-xs"
                  >
                    {sheetNames.map((s) => (
                      <option key={s} value={s}>
                        Sheet: {s}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {rows.length > 0 && (
                <p className="text-xs text-[var(--text-muted)] tabular-nums">
                  {rows.length} rows detected · {validation.validRows.length} valid ·{' '}
                  <span
                    className={
                      validation.invalidRows.length > 0 ? 'text-[var(--give)] font-semibold' : ''
                    }
                  >
                    {validation.invalidRows.length} invalid
                  </span>
                </p>
              )}
            </div>

            {parseError && (
              <p className="text-xs font-medium text-[var(--give)] flex items-center gap-1.5">
                <IconAlertCircle size={15} stroke={2} />
                <span>{parseError}</span>
              </p>
            )}
          </section>

          {headers.length > 0 && (
            <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold">Column Mapping & Preview</h3>
                  <span className="px-2 py-0.5 rounded-full bg-[var(--surface-muted)] border border-[var(--border)] text-[11px] font-medium tabular-nums">
                    {mappedCount} / {fieldSpecs.length} mapped
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setMapping(
                        autoMapColumns(
                          headers,
                          entityType,
                          entityType === 'items' ? importProductLine : 'all'
                        )
                      )
                    }
                    className="h-9 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-muted)] text-xs font-medium inline-flex items-center gap-1.5"
                  >
                    <IconRefresh size={14} stroke={2} />
                    <span>Auto-Map</span>
                  </button>
                  {validation.invalidRows.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        triggerBrowserDownload(
                          buildErrorCsvText(validation.invalidRows),
                          `import-validation-errors-${entityType}.csv`,
                          'text/csv;charset=utf-8;'
                        )
                      }
                      className="h-9 px-3 rounded-lg border border-[var(--give)] text-[var(--give)] text-xs font-medium inline-flex items-center gap-1.5"
                    >
                      <IconDownload size={14} stroke={2} />
                      <span>Download {validation.invalidRows.length} Error Row(s)</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={!canRunImport}
                    onClick={() => void handleExecuteImport()}
                    className="h-9 px-4 rounded-lg bg-[var(--primary)] hover:bg-[var(--primary-dark)] text-[var(--on-primary)] text-xs font-semibold disabled:opacity-50 inline-flex items-center gap-1.5"
                  >
                    {importing ? (
                      <IconLoader2 size={14} stroke={2} className="animate-spin" />
                    ) : (
                      <IconCheck size={14} stroke={2} />
                    )}
                    <span>
                      {importing
                        ? importProgress || 'Importing...'
                        : `Import ${validation.validRows.length} Valid Row(s)`}
                    </span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {coreSpecs.map((spec) => (
                  <div key={spec.key} className="space-y-1">
                    <label className="block text-xs font-medium">
                      {language === 'hi' ? spec.labelHi : spec.labelEn}
                    </label>
                    <select
                      value={mapping[spec.key] || ''}
                      onChange={(e) =>
                        setMapping((prev) => ({ ...prev, [spec.key]: e.target.value }))
                      }
                      className="w-full h-9 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-xs"
                    >
                      <option value="">— Ignore / Default —</option>
                      {headers.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>

              {advancedSpecs.length > 0 && (
                <div className="border-t border-[var(--border)] pt-3 space-y-3">
                  <button
                    type="button"
                    onClick={() => setShowAdvancedFields((v) => !v)}
                    className="text-xs font-semibold text-[var(--primary-dark)] inline-flex items-center gap-1.5 hover:underline"
                  >
                    {showAdvancedFields ? (
                      <IconChevronUp size={15} stroke={2} />
                    ) : (
                      <IconChevronDown size={15} stroke={2} />
                    )}
                    <span>
                      {showAdvancedFields ? 'Hide' : 'Show'} Showroom Specs, Conversions & Online
                      Store Fields ({advancedMappedCount} / {advancedSpecs.length} mapped)
                    </span>
                  </button>

                  {showAdvancedFields && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                      {advancedSpecs.map((spec) => (
                        <div key={spec.key} className="space-y-1">
                          <label className="block text-xs font-medium">
                            {language === 'hi' ? spec.labelHi : spec.labelEn}
                          </label>
                          <select
                            value={mapping[spec.key] || ''}
                            onChange={(e) =>
                              setMapping((prev) => ({ ...prev, [spec.key]: e.target.value }))
                            }
                            className="w-full h-9 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-xs"
                          >
                            <option value="">— Ignore / Default —</option>
                            {headers.map((h) => (
                              <option key={h} value={h}>
                                {h}
                              </option>
                            ))}
                          </select>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {rows.length > 0 && (
                <div className="border-t border-[var(--border)] pt-4 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold">
                      Mapped Preview (first {Math.min(25, previewRows.length)} shown)
                    </span>
                    <div className="flex gap-1.5">
                      {(
                        [
                          { id: 'all', label: `All (${rows.length})` },
                          { id: 'valid', label: `Valid (${validation.validRows.length})` },
                          { id: 'invalid', label: `Invalid (${validation.invalidRows.length})` },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setPreviewFilter(opt.id)}
                          className={`h-7 px-2.5 rounded-md border text-[11px] font-medium ${
                            previewFilter === opt.id
                              ? 'bg-[var(--primary)] text-[var(--on-primary)] border-[var(--primary)]'
                              : 'bg-[var(--surface)] border-[var(--border)] text-[var(--text-muted)]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
                    <table className="w-full text-xs">
                      <thead className="bg-[var(--surface-muted)] text-[var(--text-muted)]">
                        <tr>
                          <th className="text-left px-3 py-2 font-medium">#</th>
                          <th className="text-left px-3 py-2 font-medium">Name / Details</th>
                          <th className="text-left px-3 py-2 font-medium">Unit</th>
                          <th className="text-right px-3 py-2 font-medium">
                            {entityType === 'items' ? 'Selling' : 'Balance'}
                          </th>
                          {entityType === 'items' && canViewCost && (
                            <th className="text-right px-3 py-2 font-medium">Cost</th>
                          )}
                          <th className="text-right px-3 py-2 font-medium">
                            {entityType === 'items' ? 'GST' : 'GSTIN'}
                          </th>
                          <th className="text-right px-3 py-2 font-medium">
                            {entityType === 'items' ? 'Stock' : 'Credit Limit'}
                          </th>
                          <th className="text-left px-3 py-2 font-medium">Specs / Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border)]">
                        {previewRows.length === 0 ? (
                          <tr>
                            <td
                              colSpan={entityType === 'items' && canViewCost ? 8 : 7}
                              className="px-3 py-4 text-center text-[var(--text-muted)]"
                            >
                              No rows match the selected preview filter.
                            </td>
                          </tr>
                        ) : (
                          previewRows.map((pRow) => (
                            <tr
                              key={`${pRow.status}-${pRow.index}-${pRow.name}`}
                              className={
                                pRow.status === 'invalid' ? 'bg-[var(--give-soft)]' : ''
                              }
                            >
                              <td className="px-3 py-2 tabular-nums text-[var(--text-muted)]">
                                {pRow.index}
                              </td>
                              <td className="px-3 py-2">
                                <div className="font-medium">{pRow.name}</div>
                                {pRow.subtitle && (
                                  <div className="text-[11px] text-[var(--text-muted)]">
                                    {pRow.subtitle}
                                  </div>
                                )}
                              </td>
                              <td className="px-3 py-2 text-[var(--text-muted)]">{pRow.unit}</td>
                              <td className="px-3 py-2 text-right tabular-nums">{pRow.price}</td>
                              {entityType === 'items' && canViewCost && (
                                <td className="px-3 py-2 text-right tabular-nums">{pRow.cost}</td>
                              )}
                              <td className="px-3 py-2 text-right tabular-nums">{pRow.gst}</td>
                              <td className="px-3 py-2 text-right tabular-nums">{pRow.stock}</td>
                              <td className="px-3 py-2">
                                {pRow.status === 'invalid' ? (
                                  <span className="font-medium text-[var(--give)]">
                                    {pRow.error}
                                  </span>
                                ) : (
                                  <span className="text-[var(--text-muted)]">{pRow.extra}</span>
                                )}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {importResult && (
                <div className="rounded-lg border border-[var(--receive)] bg-[var(--receive-soft)] p-4 text-xs space-y-2">
                  <p className="font-semibold text-sm text-[var(--receive-text)]">
                    Import Complete · Total {importResult.total_rows} rows
                  </p>
                  <p className="tabular-nums">
                    Inserted: {importResult.inserted_count} · Updated: {importResult.updated_count}{' '}
                    · Skipped: {importResult.skipped_count} · Server Errors:{' '}
                    {importResult.error_count}
                  </p>
                  {importResult.errors.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        triggerBrowserDownload(
                          buildErrorCsvText(importResult.errors),
                          `server-import-errors-${entityType}.csv`,
                          'text/csv;charset=utf-8;'
                        )
                      }
                      className="h-8 px-3 rounded border border-[var(--border)] bg-[var(--surface)] text-xs font-medium inline-flex items-center gap-1"
                    >
                      <IconDownload size={14} stroke={2} />
                      <span>Download Server Errors CSV</span>
                    </button>
                  )}
                </div>
              )}
            </section>
          )}

          {history.length > 0 && (
            <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
              <div className="px-5 py-3 border-b border-[var(--border)] bg-[var(--surface-muted)]">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                  Recent Imports
                </h3>
              </div>
              <div className="divide-y divide-[var(--border)]">
                {history.map((h) => (
                  <div
                    key={h.id}
                    className="px-5 py-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div>
                      <span className="font-semibold uppercase">{h.import_type}</span>{' '}
                      <span className="text-[var(--text-muted)]">
                        · {h.file_name} ({h.duplicate_mode})
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="tabular-nums text-[var(--text-muted)]">
                        +{h.inserted_count} ins · {h.updated_count} upd · {h.skipped_count} skip ·{' '}
                        {h.error_count} err · {formatDateTime(h.created_at)}
                      </span>
                      {h.error_count > 0 && Array.isArray(h.errors) && h.errors.length > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            triggerBrowserDownload(
                              buildErrorCsvText(
                                h.errors!.map((e) => ({
                                  row: Number(e.row ?? 0),
                                  name: e.name ?? '',
                                  error: e.error ?? '',
                                }))
                              ),
                              `import-errors-${h.import_type}-${h.id.slice(0, 6)}.csv`,
                              'text/csv;charset=utf-8;'
                            )
                          }
                          className="h-7 px-2.5 rounded border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-muted)] text-[11px] font-medium inline-flex items-center gap-1"
                        >
                          <IconDownload size={12} stroke={2} />
                          <span>Errors</span>
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {tab === 'export' && (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4">
          {!canExportItems ? (
            <p className="text-xs text-[var(--text-muted)]">
              Only Owner, Manager, Accountant, or Storekeeper roles can export spreadsheets.
            </p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {canExportFull && (
                <div className="p-4 rounded-xl border border-[var(--border)] space-y-3">
                  <h3 className="text-sm font-semibold">Full Business Workbook (.XLSX)</h3>
                  <p className="text-xs text-[var(--text-muted)]">
                    Exports Parties, Items (with specs), Stock Valuation, Sales Bills, Purchases &
                    Expenses as a multi-sheet Excel workbook.
                  </p>
                  <button
                    type="button"
                    disabled={exporting}
                    onClick={() => void handleExportEntity('full_workbook', 'xlsx')}
                    className="h-9 px-3.5 rounded-lg bg-[var(--primary)] text-[var(--on-primary)] text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <IconDownload size={14} stroke={2} />
                    <span>Download Full .XLSX</span>
                  </button>
                </div>
              )}

              <div className="p-4 rounded-xl border border-[var(--border)] space-y-3">
                <h3 className="text-sm font-semibold">Items & Stock Catalog</h3>
                <select
                  aria-label="Items export product line"
                  value={itemsExportLine}
                  onChange={(e) => setItemsExportLine(e.target.value as ItemImportProductLine)}
                  className="w-full h-8 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-xs"
                >
                  <option value="all">All Product Lines (Multi-Sheet .XLSX)</option>
                  {PRODUCT_LINES.map((line) => (
                    <option key={line.key} value={line.key}>
                      {line.labelEn}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Items export filter"
                  value={itemsExportFilter}
                  onChange={(e) => setItemsExportFilter(e.target.value as ItemsExportFilter)}
                  className="w-full h-8 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-xs"
                >
                  <option value="all">All Items</option>
                  <option value="active">Active Items Only</option>
                  <option value="low_stock">Low Stock Items Only</option>
                  <option value="published_online">Online Store Published Only</option>
                </select>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={exporting}
                    onClick={() => void handleExportEntity('items', 'xlsx')}
                    className="h-8 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-muted)] text-xs font-medium"
                  >
                    .XLSX
                  </button>
                  <button
                    type="button"
                    disabled={exporting}
                    onClick={() => void handleExportEntity('items', 'csv')}
                    className="h-8 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-muted)] text-xs font-medium"
                  >
                    .CSV
                  </button>
                </div>
              </div>

              {canExportFull &&
                (
                  [
                    { id: 'parties', title: 'Parties & Khata Balances' },
                    { id: 'bills', title: 'Sales Invoices & Quotations' },
                    { id: 'purchases', title: 'Supplier Purchase Bills' },
                    { id: 'expenses', title: 'Shop Expenses Log' },
                  ] as const
                ).map((entry) => (
                  <div key={entry.id} className="p-4 rounded-xl border border-[var(--border)] space-y-3">
                    <h3 className="text-sm font-semibold">{entry.title}</h3>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={exporting}
                        onClick={() => void handleExportEntity(entry.id, 'xlsx')}
                        className="h-8 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-muted)] text-xs font-medium"
                      >
                        .XLSX
                      </button>
                      <button
                        type="button"
                        disabled={exporting}
                        onClick={() => void handleExportEntity(entry.id, 'csv')}
                        className="h-8 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-muted)] text-xs font-medium"
                      >
                        .CSV
                      </button>
                    </div>
                  </div>
                ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
