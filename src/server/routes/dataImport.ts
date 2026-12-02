import crypto from 'node:crypto';
import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import { isValidProductLine, type ProductLineKey } from '../../core/productLines.ts';
import {
  requireActiveStaff,
  requireModuleEnabled,
  UUID_SCHEMA,
  writeAudit,
  type AuthenticatedRequest,
} from '../middleware.ts';

function asyncHandler<TReq extends Request = AuthenticatedRequest>(
  fn: (req: TReq, res: Response, next: NextFunction) => Promise<void> | void
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req as TReq, res, next)).catch(next);
  };
}

function slugifyText(raw: string): string {
  return raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

const VALID_TILE_MATERIALS = new Set([
  'ceramic',
  'vitrified',
  'porcelain',
  'marble',
  'granite',
  'quartz',
  'other',
]);
const VALID_TILE_FINISHES = new Set([
  'glossy',
  'matte',
  'satin',
  'rustic',
  'polished',
  'carving',
]);
const VALID_TILE_USE_AREAS = new Set([
  'floor',
  'wall',
  'outdoor',
  'parking',
  'bathroom',
  'kitchen',
]);

function normalizeTileMaterial(raw: string | null | undefined): string {
  const c = (raw || '').trim().toLowerCase();
  if (!c) return 'vitrified';
  if (VALID_TILE_MATERIALS.has(c)) return c;
  if (c.includes('porcelain')) return 'porcelain';
  if (c.includes('ceramic')) return 'ceramic';
  if (c.includes('marble')) return 'marble';
  if (c.includes('granite')) return 'granite';
  if (c.includes('quartz')) return 'quartz';
  if (c.includes('vitrified') || c.includes('pgvt') || c.includes('gvt')) return 'vitrified';
  return 'other';
}

function normalizeTileFinish(raw: string | null | undefined): string {
  const c = (raw || '').trim().toLowerCase();
  if (!c) return 'glossy';
  if (VALID_TILE_FINISHES.has(c)) return c;
  if (c === 'matt' || c.includes('matte')) return 'matte';
  if (c.includes('polish')) return 'polished';
  if (c.includes('carv')) return 'carving';
  if (c.includes('rust')) return 'rustic';
  if (c.includes('satin') || c.includes('sugar')) return 'satin';
  return 'glossy';
}

function normalizeTileUseArea(raw: string | null | undefined): string {
  const c = (raw || '').trim().toLowerCase();
  if (!c) return 'floor';
  if (VALID_TILE_USE_AREAS.has(c)) return c;
  if (c.includes('wall')) return 'wall';
  if (c.includes('out')) return 'outdoor';
  if (c.includes('park')) return 'parking';
  if (c.includes('bath')) return 'bathroom';
  if (c.includes('kitch')) return 'kitchen';
  return 'floor';
}

function normalizeTileEdgeType(raw: string | null | undefined): string | null {
  const c = (raw || '').trim().toLowerCase();
  if (!c) return null;
  if (c === 'rectified') return 'rectified';
  if (c === 'non-rectified' || c === 'non rectified' || c === 'unrectified') return 'non-rectified';
  return null;
}

function normalizeSanitaryProductType(raw: string | null | undefined): string {
  const c = (raw || '').trim().toLowerCase();
  if (!c) return 'WC';
  if (c === 'wc' || c.includes('closet') || c.includes('commode') || c.includes('toilet')) return 'WC';
  if (c.includes('basin') || c.includes('sink')) return 'wash basin';
  if (c.includes('urinal')) return 'urinal';
  if (c.includes('cistern') || c.includes('flush tank')) return 'cistern';
  if (c.includes('bathtub') || c.includes('tub')) return 'bathtub';
  if (c.includes('pedestal')) return 'pedestal';
  if (c.includes('shower tray') || c.includes('tray')) return 'shower tray';
  return 'WC';
}

function normalizeSanitaryMounting(raw: string | null | undefined): string {
  const c = (raw || '').trim().toLowerCase();
  if (!c) return 'floor';
  if (c === 'wall-hung' || c.includes('wall')) return 'wall-hung';
  if (c === 'under-counter' || c.includes('under')) return 'under-counter';
  if (c === 'counter' || c.includes('table')) return 'counter';
  return 'floor';
}

function normalizeSanitaryTrap(raw: string | null | undefined): string {
  const c = (raw || '').trim().toLowerCase();
  if (!c) return 'P';
  if (c === 'p' || c.startsWith('p ') || c.startsWith('p-')) return 'P';
  if (c === 's' || c.startsWith('s ') || c.startsWith('s-')) return 'S';
  if (c.includes('conceal')) return 'concealed';
  return 'P';
}

function normalizeFaucetProductType(raw: string | null | undefined): string {
  const c = (raw || '').trim().toLowerCase();
  if (!c) return 'tap';
  if (c.includes('mixer') || c.includes('diverter')) return 'mixer';
  if (c.includes('shower')) return 'shower';
  if (c.includes('valve') || c.includes('cock')) return 'valve';
  if (c.includes('health')) return 'health faucet';
  if (c.includes('accessor') || c.includes('towel') || c.includes('soap')) return 'accessory';
  return 'tap';
}

function normalizeFaucetFinish(raw: string | null | undefined): string {
  const c = (raw || '').trim().toLowerCase();
  if (!c) return 'chrome';
  if (c.includes('rose')) return 'rose gold';
  if (c.includes('black')) return 'black';
  if (c.includes('gold')) return 'gold';
  if (c.includes('nickel') || c.includes('brushed') || c.includes('steel')) return 'nickel';
  return 'chrome';
}

function normalizeFaucetBodyMaterial(raw: string | null | undefined): string {
  const c = (raw || '').trim().toLowerCase();
  if (!c) return 'brass';
  if (c === 'ss' || c.includes('stainless') || c.includes('steel')) return 'SS';
  if (c === 'abs' || c.includes('plastic')) return 'ABS';
  return 'brass';
}

function normalizeFaucetOperation(raw: string | null | undefined): string {
  const c = (raw || '').trim().toLowerCase();
  if (!c) return 'single-lever';
  if (c.includes('two') || c.includes('quarter') || c.includes('half')) return 'two-handle';
  if (c.includes('sensor') || c.includes('touchless') || c.includes('auto')) return 'sensor';
  if (c.includes('pillar')) return 'pillar';
  return 'single-lever';
}

function normalizeAdhesiveType(raw: string | null | undefined): string {
  const c = (raw || '').trim().toLowerCase();
  if (!c) return 'cement-based';
  if (c.includes('epoxy')) return 'epoxy';
  if (c.includes('grout')) return 'grout';
  if (c.includes('waterproof')) return 'waterproofing';
  return 'cement-based';
}

function normalizeAdhesiveSuitableFor(raw: string | null | undefined): string {
  const c = (raw || '').trim().toLowerCase();
  if (!c) return 'floor';
  if (c.includes('large')) return 'large format';
  if (c.includes('stone') || c.includes('marble') || c.includes('granite')) return 'stone';
  if (c.includes('out') || c.includes('ext')) return 'outdoor';
  if (c.includes('wall')) return 'wall';
  return 'floor';
}

const importItemRowSchema = z.object({
  name: z.string().trim().min(1, 'Item name is required.').max(180),
  sku: z.string().trim().max(80).nullable().optional(),
  barcode: z.string().trim().max(80).nullable().optional(),
  item_type: z.enum(['goods', 'service']).default('goods'),
  product_line: z.string().trim().max(40).default('other_general'),
  has_product_line: z.boolean().optional().default(false),
  category: z.string().trim().max(100).nullable().optional(),
  brand: z.string().trim().max(100).nullable().optional(),
  unit: z.string().trim().max(24).default('pcs'),
  has_unit: z.boolean().optional().default(false),
  alternate_unit: z.string().trim().max(24).nullable().optional(),
  conversion_factor: z.number().finite().positive().nullable().optional(),
  selling_price: z.number().finite().min(0).default(0),
  mrp: z.number().finite().min(0).nullable().optional(),
  purchase_price: z.number().finite().min(0).nullable().optional(),
  gst_rate: z.number().finite().min(0).max(28).default(0),
  tax_inclusive: z.boolean().default(false),
  has_tax_inclusive: z.boolean().optional().default(false),
  hsn_code: z.string().trim().max(32).nullable().optional(),
  opening_stock: z.number().finite().min(0).default(0),
  has_opening_stock: z.boolean().optional().default(false),
  low_stock_alert: z.number().finite().min(0).default(0),
  allow_negative_stock: z.boolean().default(false),
  has_allow_negative_stock: z.boolean().optional().default(false),
  sqft_per_box: z.number().finite().positive().nullable().optional(),
  sqm_per_box: z.number().finite().positive().nullable().optional(),
  pieces_per_box: z.number().int().positive().nullable().optional(),
  size_length_mm: z.number().finite().positive().nullable().optional(),
  size_width_mm: z.number().finite().positive().nullable().optional(),
  thickness_mm: z.number().finite().positive().nullable().optional(),
  weight_per_box_kg: z.number().finite().positive().nullable().optional(),
  material: z.string().trim().max(120).nullable().optional(),
  finish: z.string().trim().max(80).nullable().optional(),
  use_area: z.string().trim().max(80).nullable().optional(),
  shade: z.string().trim().max(60).nullable().optional(),
  batch_lot: z.string().trim().max(60).nullable().optional(),
  series: z.string().trim().max(100).nullable().optional(),
  design_name: z.string().trim().max(160).nullable().optional(),
  pei_rating: z.string().trim().max(40).nullable().optional(),
  water_absorption_pct: z.number().finite().min(0).nullable().optional(),
  slip_resistance: z.string().trim().max(40).nullable().optional(),
  edge_type: z.string().trim().max(40).nullable().optional(),
  faces_per_design: z.number().int().positive().nullable().optional(),
  anti_skid: z.boolean().nullable().optional(),
  anti_bacterial: z.boolean().nullable().optional(),
  // Sanitaryware & Faucets
  product_type: z.string().trim().max(80).nullable().optional(),
  mounting: z.string().trim().max(60).nullable().optional(),
  trap_type: z.string().trim().max(40).nullable().optional(),
  colour: z.string().trim().max(80).nullable().optional(),
  flush_type_and_litres: z.string().trim().max(120).nullable().optional(),
  seat_cover_included: z.boolean().nullable().optional(),
  set_contents: z.string().trim().max(300).nullable().optional(),
  dimensions: z.string().trim().max(120).nullable().optional(),
  warranty: z.string().trim().max(120).nullable().optional(),
  rough_in_distance: z.string().trim().max(80).nullable().optional(),
  water_saving_rating: z.string().trim().max(80).nullable().optional(),
  soft_close: z.boolean().nullable().optional(),
  body_material: z.string().trim().max(60).nullable().optional(),
  size_and_connection: z.string().trim().max(120).nullable().optional(),
  operation: z.string().trim().max(60).nullable().optional(),
  cartridge_type: z.string().trim().max(120).nullable().optional(),
  flow_rate: z.string().trim().max(120).nullable().optional(),
  pressure_range: z.string().trim().max(120).nullable().optional(),
  spout_length: z.string().trim().max(80).nullable().optional(),
  // Tile Adhesive & Grout
  adhesive_type: z.string().trim().max(60).nullable().optional(),
  grade: z.string().trim().max(80).nullable().optional(),
  pack_size_and_unit: z.string().trim().max(80).nullable().optional(),
  coverage_per_pack: z.string().trim().max(120).nullable().optional(),
  pot_life: z.string().trim().max(80).nullable().optional(),
  shelf_life: z.string().trim().max(80).nullable().optional(),
  suitable_for: z.string().trim().max(80).nullable().optional(),
  open_time: z.string().trim().max(80).nullable().optional(),
  curing_time: z.string().trim().max(80).nullable().optional(),
  mixing_ratio: z.string().trim().max(120).nullable().optional(),
  // Other / General
  item_label: z.string().trim().max(120).nullable().optional(),
  unit_label: z.string().trim().max(80).nullable().optional(),
  size_or_description: z.string().trim().max(300).nullable().optional(),
  // Common tail
  supplier: z.string().trim().max(160).nullable().optional(),
  country_of_origin: z.string().trim().max(80).nullable().optional(),
  warranty_months: z.number().int().min(0).nullable().optional(),
  is_published_online: z.boolean().default(false),
  has_is_published_online: z.boolean().optional().default(false),
  online_price: z.number().finite().min(0).nullable().optional(),
  online_description: z.string().trim().max(4000).nullable().optional(),
  description: z.string().trim().max(4000).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  is_active: z.boolean().default(true),
  has_is_active: z.boolean().optional().default(false),
});

type ImportItemRow = z.infer<typeof importItemRowSchema>;

const LINE_SPEC_TABLES: Record<ProductLineKey, string> = {
  tiles_slabs: 'item_specs_tiles_slabs',
  sanitaryware: 'item_specs_sanitaryware',
  faucets_cp: 'item_specs_faucets_cp',
  tile_adhesive: 'item_specs_tile_adhesive',
  other_general: 'item_specs_other_general',
};

const importItemsPayloadSchema = z.object({
  rows: z.array(importItemRowSchema).min(1, 'At least 1 item row is required.').max(1000),
  duplicateMode: z.enum(['skip', 'update', 'error']).default('skip'),
  fileName: z.string().trim().max(200).default('items_import.csv'),
  productLine: z.string().trim().max(40).optional(),
  adjustExistingStock: z.boolean().default(false),
  rowOffset: z.number().int().min(0).default(0),
  appendToJobId: UUID_SCHEMA.nullable().optional(),
});

interface CachedItem {
  id: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  item_type: string;
  product_line: string;
  base_unit_id: string;
  selling_price: number;
  mrp: number | null;
  purchase_price: number;
  gst_rate: number;
  hsn_code: string | null;
  tax_inclusive: boolean;
  low_stock_alert: number;
  allow_negative_stock: boolean;
  pack_metadata: Record<string, unknown> | null;
  online_slug: string | null;
  is_published_online: boolean;
  version: number;
}

export function registerDataImportRoutes(app: Express): void {
  // Fetch recent import jobs safely for Owner, Manager, Accountant, and Storekeeper
  app.get(
    ['/api/data/import-history', '/api/erp/data/import-history'],
    requireActiveStaff,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const role = req.staffUser!.role;
      if (!['owner', 'manager', 'accountant', 'storekeeper'].includes(role)) {
        res.status(403).json({ error: 'Insufficient permission to view import history.' });
        return;
      }

      const admin = req.supabaseAdmin!;
      let query = admin
        .from('import_jobs')
        .select(
          'id, import_type, file_name, duplicate_mode, total_rows, inserted_count, updated_count, skipped_count, error_count, errors, created_at'
        )
        .order('created_at', { ascending: false })
        .limit(15);

      if (role === 'storekeeper') {
        query = query.eq('import_type', 'items');
      }

      const { data, error } = await query;
      if (error) {
        res.status(500).json({ error: error.message });
        return;
      }
      res.json({ history: data || [] });
    })
  );

  // Enhanced batch Items import (categories, brands, conversions, tile specs, online publish, optional stock sync)
  app.post(
    ['/api/data/import-items', '/api/erp/data/import-items'],
    requireActiveStaff,
    requireModuleEnabled('inventory'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const role = req.staffUser!.role;
      if (!['owner', 'manager', 'storekeeper'].includes(role)) {
        res.status(403).json({ error: 'Only Owner, Manager, or Storekeeper can import items.' });
        return;
      }

      const parsed = importItemsPayloadSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Invalid items import payload.',
        });
        return;
      }

      const {
        rows,
        duplicateMode,
        fileName,
        productLine: requestedProductLine,
        adjustExistingStock,
        rowOffset,
        appendToJobId,
      } = parsed.data;
      const canEditCost = role === 'owner' || role === 'manager';
      const admin = req.supabaseAdmin!;

      try {
        // Preload reference tables and existing item lookup maps
        const [
          { data: unitsData, error: unitsErr },
          { data: categoriesData, error: catsErr },
          { data: brandsData, error: brandsErr },
          { data: suppliersData, error: supErr },
          { data: existingItemsData, error: itemsErr },
          { data: stockData, error: stockErr },
        ] = await Promise.all([
          admin
            .from('item_units')
            .select('id, code, name_en, is_active, is_system')
            .eq('is_active', true),
          admin
            .from('item_categories')
            .select('id, name, product_line, is_active'),
          admin
            .from('brands')
            .select('id, name, product_line, is_active'),
          admin
            .from('parties')
            .select('id, name, party_type')
            .in('party_type', ['supplier', 'both']),
          admin
            .from('items')
            .select(
              'id, name, sku, barcode, item_type, product_line, base_unit_id, selling_price, mrp, purchase_price, gst_rate, hsn_code, tax_inclusive, low_stock_alert, allow_negative_stock, pack_metadata, online_slug, is_published_online, version'
            )
            .limit(10000),
          admin.from('stock_balances').select('item_id, qty_on_hand').limit(10000),
        ]);

        if (unitsErr) throw unitsErr;
        if (catsErr) throw catsErr;
        if (brandsErr) throw brandsErr;
        if (supErr) throw supErr;
        if (itemsErr) throw itemsErr;
        if (stockErr) throw stockErr;

        const unitsList = (unitsData || []) as Array<{
          id: string;
          code: string;
          name_en: string;
          is_system: boolean;
        }>;
        const unitByCode = new Map<string, { id: string; code: string }>();
        const unitByName = new Map<string, { id: string; code: string }>();
        for (const u of unitsList) {
          unitByCode.set(u.code.trim().toLowerCase(), { id: u.id, code: u.code.toUpperCase() });
          unitByName.set(u.name_en.trim().toLowerCase(), { id: u.id, code: u.code.toUpperCase() });
        }
        const fallbackUnit =
          unitByCode.get('pcs') ||
          unitsList.find((u) => u.is_system) ||
          unitsList[0];
        if (!fallbackUnit) {
          res.status(400).json({ error: 'No active units exist in item_units.' });
          return;
        }

        const catList = (categoriesData || []) as Array<{
          id: string;
          name: string;
          product_line: string;
        }>;
        const brandList = (brandsData || []) as Array<{
          id: string;
          name: string;
          product_line: string;
        }>;

        const supplierByName = new Map<string, string>();
        for (const s of (suppliersData || []) as Array<{ id: string; name: string }>) {
          supplierByName.set(s.name.trim().toLowerCase(), s.id);
        }

        const itemsBySku = new Map<string, CachedItem>();
        const itemsByBarcode = new Map<string, CachedItem>();
        const itemsByName = new Map<string, CachedItem>();
        for (const item of (existingItemsData || []) as CachedItem[]) {
          if (item.sku) itemsBySku.set(item.sku.trim().toUpperCase(), item);
          if (item.barcode) itemsByBarcode.set(item.barcode.trim().toUpperCase(), item);
          itemsByName.set(item.name.trim().toLowerCase(), item);
        }

        const stockByItemId = new Map<string, number>();
        for (const sb of (stockData || []) as Array<{ item_id: string; qty_on_hand: number }>) {
          stockByItemId.set(sb.item_id, Number(sb.qty_on_hand || 0));
        }

        const resolveOrCreateCategory = async (
          name: string,
          line: ProductLineKey
        ): Promise<string> => {
          const norm = name.trim().toLowerCase();
          const exactLine = catList.find(
            (c) => c.name.trim().toLowerCase() === norm && c.product_line === line
          );
          if (exactLine) return exactLine.id;
          const anyLine = catList.find((c) => c.name.trim().toLowerCase() === norm);
          if (anyLine) return anyLine.id;

          const { data: created, error: createErr } = await admin
            .from('item_categories')
            .insert({
              name: name.trim(),
              product_line: line,
              is_active: true,
              created_by: req.staffUser!.id,
            })
            .select('id, name, product_line')
            .single();

          if (createErr) {
            const { data: refetch } = await admin
              .from('item_categories')
              .select('id, name, product_line')
              .ilike('name', name.trim())
              .limit(1)
              .maybeSingle();
            if (refetch?.id) {
              catList.push(refetch as { id: string; name: string; product_line: string });
              return refetch.id;
            }
            throw createErr;
          }
          catList.push(created as { id: string; name: string; product_line: string });
          return created.id;
        };

        const resolveOrCreateBrand = async (
          name: string,
          line: ProductLineKey
        ): Promise<string> => {
          const norm = name.trim().toLowerCase();
          const exactLine = brandList.find(
            (b) => b.name.trim().toLowerCase() === norm && b.product_line === line
          );
          if (exactLine) return exactLine.id;
          const anyLine = brandList.find((b) => b.name.trim().toLowerCase() === norm);
          if (anyLine) return anyLine.id;

          const { data: created, error: createErr } = await admin
            .from('brands')
            .insert({
              name: name.trim(),
              product_line: line,
              is_active: true,
              created_by: req.staffUser!.id,
            })
            .select('id, name, product_line')
            .single();

          if (createErr) {
            const { data: refetch } = await admin
              .from('brands')
              .select('id, name, product_line')
              .ilike('name', name.trim())
              .limit(1)
              .maybeSingle();
            if (refetch?.id) {
              brandList.push(refetch as { id: string; name: string; product_line: string });
              return refetch.id;
            }
            throw createErr;
          }
          brandList.push(created as { id: string; name: string; product_line: string });
          return created.id;
        };

        const upsertUnitConversion = async (
          itemId: string,
          altUnitId: string,
          factor: number
        ): Promise<void> => {
          if (factor <= 0) return;
          const { error: convErr } = await admin.from('unit_conversions').upsert(
            {
              item_id: itemId,
              alternate_unit_id: altUnitId,
              conversion_factor: Number(factor.toFixed(6)),
            },
            { onConflict: 'item_id,alternate_unit_id' }
          );
          if (convErr) throw convErr;
        };

        const upsertLineTypedSpecs = async (
          itemId: string,
          line: ProductLineKey,
          itemType: 'goods' | 'service',
          row: ImportItemRow,
          itemName: string,
          baseUnitCode: string,
          cleanOtherTables: boolean
        ): Promise<void> => {
          if (itemType === 'service') {
            if (cleanOtherTables) {
              for (const tbl of Object.values(LINE_SPEC_TABLES)) {
                await admin.from(tbl).delete().eq('item_id', itemId);
              }
            }
            return;
          }

          if (cleanOtherTables) {
            for (const [k, tbl] of Object.entries(LINE_SPEC_TABLES)) {
              if (k !== line) {
                await admin.from(tbl).delete().eq('item_id', itemId);
              }
            }
          }

          if (line === 'tiles_slabs') {
            const hasTileInput = Boolean(
              row.size_length_mm ||
                row.size_width_mm ||
                row.sqft_per_box ||
                row.sqm_per_box ||
                row.pieces_per_box ||
                row.material ||
                row.finish ||
                row.use_area ||
                row.shade ||
                row.batch_lot ||
                row.series ||
                row.design_name ||
                row.pei_rating ||
                row.edge_type
            );
            if (!hasTileInput) return;

            const sqftBox = round4(
              row.sqft_per_box ||
                (row.sqm_per_box ? row.sqm_per_box * 10.7639104 : 15.5)
            );
            const sqmBox = row.sqm_per_box
              ? round4(row.sqm_per_box)
              : round4(sqftBox / 10.7639104);

            const { error: specErr } = await admin.from('item_specs_tiles_slabs').upsert(
              {
                item_id: itemId,
                size_length_mm: round2(row.size_length_mm || 600),
                size_width_mm: round2(row.size_width_mm || 600),
                thickness_mm: round2(row.thickness_mm || 9),
                material: normalizeTileMaterial(row.material),
                finish: normalizeTileFinish(row.finish),
                use_area: normalizeTileUseArea(row.use_area),
                pieces_per_box: row.pieces_per_box || 4,
                sqft_per_box: sqftBox,
                sqm_per_box: sqmBox,
                weight_per_box_kg: round3(row.weight_per_box_kg || 27),
                shade: row.shade || 'STD',
                batch_lot: row.batch_lot || 'DEFAULT',
                series: row.series || row.category || row.brand || 'Standard',
                design_name: row.design_name || itemName,
                pei_rating: row.pei_rating || null,
                water_absorption_pct: row.water_absorption_pct ?? null,
                slip_resistance: row.slip_resistance || null,
                edge_type: normalizeTileEdgeType(row.edge_type),
                faces_per_design: row.faces_per_design ?? null,
                anti_skid: row.anti_skid ?? false,
                anti_bacterial: row.anti_bacterial ?? false,
              },
              { onConflict: 'item_id' }
            );
            if (specErr) throw specErr;
            return;
          }

          if (line === 'sanitaryware') {
            const hasSanitaryInput = Boolean(
              row.product_type ||
                row.mounting ||
                row.trap_type ||
                row.colour ||
                row.material ||
                row.flush_type_and_litres ||
                row.seat_cover_included !== null && row.seat_cover_included !== undefined ||
                row.set_contents ||
                row.dimensions ||
                row.warranty ||
                row.rough_in_distance ||
                row.water_saving_rating ||
                row.soft_close !== null && row.soft_close !== undefined ||
                row.series
            );
            if (!hasSanitaryInput) return;

            const { error: specErr } = await admin.from('item_specs_sanitaryware').upsert(
              {
                item_id: itemId,
                product_type: normalizeSanitaryProductType(row.product_type),
                mounting: normalizeSanitaryMounting(row.mounting),
                trap_type: normalizeSanitaryTrap(row.trap_type),
                colour: row.colour || 'Star White',
                material: row.material || 'Vitreous China',
                flush_type_and_litres: row.flush_type_and_litres || 'Dual Flush 3/6L',
                seat_cover_included: row.seat_cover_included ?? false,
                set_contents: row.set_contents || itemName,
                dimensions: row.dimensions || 'Standard',
                warranty:
                  row.warranty ||
                  (row.warranty_months ? `${row.warranty_months} Months` : '5 Years'),
                rough_in_distance: row.rough_in_distance || null,
                water_saving_rating: row.water_saving_rating || null,
                soft_close: row.soft_close ?? false,
                series: row.series || row.category || null,
              },
              { onConflict: 'item_id' }
            );
            if (specErr) throw specErr;
            return;
          }

          if (line === 'faucets_cp') {
            const hasFaucetInput = Boolean(
              row.product_type ||
                row.finish ||
                row.body_material ||
                row.size_and_connection ||
                row.operation ||
                row.cartridge_type ||
                row.flow_rate ||
                row.warranty ||
                row.pressure_range ||
                row.set_contents ||
                row.spout_length
            );
            if (!hasFaucetInput) return;

            const { error: specErr } = await admin.from('item_specs_faucets_cp').upsert(
              {
                item_id: itemId,
                product_type: normalizeFaucetProductType(row.product_type),
                finish: normalizeFaucetFinish(row.finish),
                body_material: normalizeFaucetBodyMaterial(row.body_material),
                size_and_connection: row.size_and_connection || '15mm (1/2 inch BSP)',
                operation: normalizeFaucetOperation(row.operation),
                cartridge_type: row.cartridge_type || 'Ceramic Disc',
                flow_rate: row.flow_rate || 'Standard',
                warranty:
                  row.warranty ||
                  (row.warranty_months ? `${row.warranty_months} Months` : '5 Years'),
                pressure_range: row.pressure_range || null,
                set_contents: row.set_contents || null,
                spout_length: row.spout_length || null,
              },
              { onConflict: 'item_id' }
            );
            if (specErr) throw specErr;
            return;
          }

          if (line === 'tile_adhesive') {
            const hasAdhesiveInput = Boolean(
              row.adhesive_type ||
                row.grade ||
                row.pack_size_and_unit ||
                row.coverage_per_pack ||
                row.pot_life ||
                row.shelf_life ||
                row.colour ||
                row.suitable_for ||
                row.open_time ||
                row.curing_time ||
                row.mixing_ratio
            );
            if (!hasAdhesiveInput) return;

            const { error: specErr } = await admin.from('item_specs_tile_adhesive').upsert(
              {
                item_id: itemId,
                adhesive_type: normalizeAdhesiveType(row.adhesive_type),
                grade: row.grade || 'C2TE',
                pack_size_and_unit: row.pack_size_and_unit || baseUnitCode,
                coverage_per_pack: row.coverage_per_pack || '40-50 sq.ft',
                pot_life: row.pot_life || '2 Hours',
                shelf_life: row.shelf_life || '12 Months',
                colour: row.colour || 'Grey',
                suitable_for: normalizeAdhesiveSuitableFor(row.suitable_for),
                open_time: row.open_time || null,
                curing_time: row.curing_time || null,
                mixing_ratio: row.mixing_ratio || null,
              },
              { onConflict: 'item_id' }
            );
            if (specErr) throw specErr;
            return;
          }

          // other_general
          const hasOtherInput = Boolean(
            row.item_label ||
              row.unit_label ||
              row.size_or_description ||
              row.colour ||
              row.material
          );
          if (!hasOtherInput) return;

          const { error: specErr } = await admin.from('item_specs_other_general').upsert(
            {
              item_id: itemId,
              item_label: row.item_label || itemName,
              unit_label: row.unit_label || baseUnitCode,
              size_or_description:
                row.size_or_description || row.description || itemName,
              colour: row.colour || 'Standard',
              material: row.material || 'Standard',
              attributes: {},
            },
            { onConflict: 'item_id' }
          );
          if (specErr) throw specErr;
        };

        let inserted = 0;
        let updated = 0;
        let skipped = 0;
        let errorCount = 0;
        const errors: Array<{ row: number; name: string; error: string }> = [];
        const todayStr = new Date().toISOString().slice(0, 10);

        for (let i = 0; i < rows.length; i += 1) {
          const row = rows[i];
          const displayRowNumber = rowOffset + i + 1;
          try {
            const name = row.name.trim();
            const sku = row.sku ? row.sku.trim().toUpperCase() : null;
            const barcode = row.barcode ? row.barcode.trim().toUpperCase() : null;
            const itemType = row.item_type;
            const productLine: ProductLineKey =
              itemType === 'service'
                ? 'other_general'
                : isValidProductLine(row.product_line)
                  ? row.product_line
                  : 'other_general';

            const baseUnitKey = (row.unit || 'pcs').trim().toLowerCase();
            const resolvedBaseUnit =
              unitByCode.get(baseUnitKey) ||
              unitByName.get(baseUnitKey) ||
              { id: fallbackUnit.id, code: fallbackUnit.code.toUpperCase() };

            let resolvedAltUnit: { id: string; code: string } | null = null;
            if (row.alternate_unit) {
              const altKey = row.alternate_unit.trim().toLowerCase();
              const foundAlt = unitByCode.get(altKey) || unitByName.get(altKey);
              if (!foundAlt) {
                throw new Error(
                  `Alternate unit "${row.alternate_unit}" does not exist in Item Units.`
                );
              }
              if (foundAlt.id !== resolvedBaseUnit.id) {
                resolvedAltUnit = foundAlt;
              }
            }

            let resolvedSupplierId: string | null = null;
            if (row.supplier) {
              const supId = supplierByName.get(row.supplier.trim().toLowerCase());
              if (!supId) {
                throw new Error(
                  `Supplier "${row.supplier}" not found in Parties (supplier/both).`
                );
              }
              resolvedSupplierId = supId;
            }

            const existing =
              (sku ? itemsBySku.get(sku) : undefined) ||
              (barcode ? itemsByBarcode.get(barcode) : undefined) ||
              itemsByName.get(name.toLowerCase()) ||
              null;

            const categoryId = row.category
              ? await resolveOrCreateCategory(row.category, productLine)
              : null;
            const brandId = row.brand
              ? await resolveOrCreateBrand(row.brand, productLine)
              : null;

            const packMetaAdditions: Record<string, unknown> = {};
            if (row.sqft_per_box) packMetaAdditions.sqft_per_box = round4(row.sqft_per_box);
            if (row.sqm_per_box) packMetaAdditions.sqm_per_box = round4(row.sqm_per_box);
            if (row.pieces_per_box) packMetaAdditions.pieces_per_box = row.pieces_per_box;

            const sellingPrice = round2(row.selling_price);
            const mrp = row.mrp !== null && row.mrp !== undefined ? round2(row.mrp) : null;
            const gstRate = round2(Math.min(28, Math.max(0, row.gst_rate)));
            const lowAlert = itemType === 'service' ? 0 : round3(row.low_stock_alert);

            if (existing) {
              if (duplicateMode === 'error') {
                throw new Error(`Duplicate item "${name}" already exists.`);
              }
              if (duplicateMode === 'skip') {
                skipped += 1;
                continue;
              }

              const effectiveLine: ProductLineKey =
                itemType === 'service'
                  ? 'other_general'
                  : row.has_product_line
                    ? productLine
                    : isValidProductLine(existing.product_line)
                      ? existing.product_line
                      : 'other_general';

              const effectiveBaseUnitId = row.has_unit
                ? resolvedBaseUnit.id
                : existing.base_unit_id;

              const updatePatch: Record<string, unknown> = {
                name,
                item_type: itemType,
                product_line: effectiveLine,
                selling_price: sellingPrice,
                gst_rate: gstRate,
                low_stock_alert: lowAlert,
                pack_metadata: {
                  ...(existing.pack_metadata || {}),
                  ...packMetaAdditions,
                },
                version: existing.version + 1,
              };

              if (sku && !existing.sku) updatePatch.sku = sku;
              if (barcode && !existing.barcode) updatePatch.barcode = barcode;
              if (row.has_unit) updatePatch.base_unit_id = resolvedBaseUnit.id;
              if (mrp !== null) updatePatch.mrp = mrp;
              if (canEditCost && row.purchase_price !== null && row.purchase_price !== undefined) {
                updatePatch.purchase_price = round2(row.purchase_price);
              }
              if (row.hsn_code) updatePatch.hsn_code = row.hsn_code;
              if (categoryId) updatePatch.category_id = categoryId;
              if (brandId) updatePatch.brand_id = brandId;
              if (resolvedSupplierId) updatePatch.supplier_id = resolvedSupplierId;
              if (row.country_of_origin) updatePatch.country_of_origin = row.country_of_origin;
              if (row.warranty_months !== null && row.warranty_months !== undefined) {
                updatePatch.warranty_months = row.warranty_months;
              }
              if (row.description) updatePatch.description = row.description;
              if (row.notes) updatePatch.notes = row.notes;
              if (row.has_tax_inclusive) updatePatch.tax_inclusive = row.tax_inclusive;
              if (itemType === 'service') {
                updatePatch.allow_negative_stock = true;
              } else if (row.has_allow_negative_stock) {
                updatePatch.allow_negative_stock = row.allow_negative_stock;
              }
              if (row.has_is_active) updatePatch.is_active = row.is_active;
              if (row.online_price !== null && row.online_price !== undefined) {
                updatePatch.online_price = round2(row.online_price);
              }
              if (row.online_description) updatePatch.online_description = row.online_description;
              if (row.has_is_published_online) {
                updatePatch.is_published_online = row.is_published_online;
                if (row.is_published_online && !existing.online_slug) {
                  updatePatch.online_slug = `${slugifyText(name) || 'item'}-${existing.id.slice(0, 6)}`;
                }
              }

              const { data: updatedRow, error: updErr } = await admin
                .from('items')
                .update(updatePatch)
                .eq('id', existing.id)
                .select(
                  'id, name, sku, barcode, item_type, product_line, base_unit_id, selling_price, mrp, purchase_price, gst_rate, hsn_code, tax_inclusive, low_stock_alert, allow_negative_stock, pack_metadata, online_slug, is_published_online, version'
                )
                .single();
              if (updErr) throw updErr;

              const cachedUpdated = updatedRow as CachedItem;
              itemsByName.set(cachedUpdated.name.trim().toLowerCase(), cachedUpdated);
              if (cachedUpdated.sku) itemsBySku.set(cachedUpdated.sku.trim().toUpperCase(), cachedUpdated);
              if (cachedUpdated.barcode) {
                itemsByBarcode.set(cachedUpdated.barcode.trim().toUpperCase(), cachedUpdated);
              }

              if (resolvedAltUnit && row.conversion_factor) {
                await upsertUnitConversion(existing.id, resolvedAltUnit.id, row.conversion_factor);
              }

              await upsertLineTypedSpecs(
                existing.id,
                effectiveLine,
                itemType,
                row,
                name,
                resolvedBaseUnit.code,
                effectiveLine !== existing.product_line || itemType === 'service'
              );

              if (adjustExistingStock && row.has_opening_stock && itemType === 'goods') {
                const currentQty = stockByItemId.get(existing.id) ?? 0;
                const targetQty = round3(row.opening_stock);
                const delta = round3(targetQty - currentQty);
                if (delta !== 0) {
                  const unitCost =
                    canEditCost && row.purchase_price !== null && row.purchase_price !== undefined
                      ? round2(row.purchase_price)
                      : Number(existing.purchase_price || 0);
                  const { error: ledErr } = await admin.from('stock_ledger').insert({
                    item_id: existing.id,
                    movement_type: delta > 0 ? 'adjustment_in' : 'adjustment_out',
                    movement_date: todayStr,
                    entered_qty: Math.abs(delta),
                    entered_unit_id: effectiveBaseUnitId,
                    conversion_factor: 1,
                    signed_base_qty: delta,
                    unit_cost: unitCost,
                    reason: 'CSV/XLSX import stock sync',
                    source_table: 'items',
                    source_id: existing.id,
                    created_by: req.staffUser!.id,
                  });
                  if (ledErr) throw ledErr;
                  stockByItemId.set(existing.id, targetQty);
                }
              }

              updated += 1;
              continue;
            }

            // Insert brand-new item
            const newItemId = crypto.randomUUID();
            const effectiveCost =
              canEditCost && row.purchase_price !== null && row.purchase_price !== undefined
                ? round2(row.purchase_price)
                : 0;
            const onlineSlug = row.is_published_online
              ? `${slugifyText(name) || 'item'}-${newItemId.slice(0, 6)}`
              : null;

            const { data: insertedRow, error: insErr } = await admin
              .from('items')
              .insert({
                id: newItemId,
                name,
                sku,
                barcode,
                category_id: categoryId,
                brand_id: brandId,
                base_unit_id: resolvedBaseUnit.id,
                selling_price: sellingPrice,
                mrp,
                purchase_price: effectiveCost,
                gst_rate: gstRate,
                hsn_code: row.hsn_code || null,
                tax_inclusive: row.tax_inclusive,
                low_stock_alert: lowAlert,
                allow_negative_stock: itemType === 'service' ? true : row.allow_negative_stock,
                item_type: itemType,
                product_line: productLine,
                supplier_id: resolvedSupplierId,
                country_of_origin:
                  row.country_of_origin || (itemType === 'goods' ? 'India' : null),
                warranty_months: row.warranty_months ?? null,
                description: row.description || row.online_description || null,
                notes: row.notes || null,
                pack_metadata: packMetaAdditions,
                is_active: row.is_active,
                is_published_online: row.is_published_online,
                online_price:
                  row.online_price !== null && row.online_price !== undefined
                    ? round2(row.online_price)
                    : null,
                online_description: row.online_description || row.description || null,
                online_slug: onlineSlug,
                created_by: req.staffUser!.id,
              })
              .select(
                'id, name, sku, barcode, item_type, product_line, base_unit_id, selling_price, mrp, purchase_price, gst_rate, hsn_code, tax_inclusive, low_stock_alert, allow_negative_stock, pack_metadata, online_slug, is_published_online, version'
              )
              .single();
            if (insErr) throw insErr;

            const { error: sbErr } = await admin
              .from('stock_balances')
              .upsert(
                { item_id: newItemId, qty_on_hand: 0 },
                { onConflict: 'item_id', ignoreDuplicates: true }
              );
            if (sbErr) throw sbErr;

            if (itemType === 'goods' && row.opening_stock > 0) {
              const openQty = round3(row.opening_stock);
              const { error: ledErr } = await admin.from('stock_ledger').insert({
                item_id: newItemId,
                movement_type: 'opening_stock',
                movement_date: todayStr,
                entered_qty: openQty,
                entered_unit_id: resolvedBaseUnit.id,
                conversion_factor: 1,
                signed_base_qty: openQty,
                unit_cost: effectiveCost,
                reason: 'Imported opening stock',
                source_table: 'items',
                source_id: newItemId,
                created_by: req.staffUser!.id,
              });
              if (ledErr) throw ledErr;
              stockByItemId.set(newItemId, openQty);
            } else {
              stockByItemId.set(newItemId, 0);
            }

            if (resolvedAltUnit && row.conversion_factor) {
              await upsertUnitConversion(newItemId, resolvedAltUnit.id, row.conversion_factor);
            } else if (productLine === 'tiles_slabs' && row.sqft_per_box && itemType === 'goods') {
              const sqft = row.sqft_per_box;
              const sqm = row.sqm_per_box || sqft / 10.7639104;
              const perBox: Record<string, number> = {
                BOX: 1,
                SQFT: sqft,
                SQM: sqm,
              };
              if (row.pieces_per_box) perBox.PCS = row.pieces_per_box;
              const basePerBox = perBox[resolvedBaseUnit.code];
              if (basePerBox && basePerBox > 0) {
                for (const code of ['BOX', 'PCS', 'SQFT', 'SQM']) {
                  if (code === resolvedBaseUnit.code) continue;
                  const altUnit = unitByCode.get(code.toLowerCase());
                  const altPerBox = perBox[code];
                  if (!altUnit || !altPerBox || altPerBox <= 0) continue;
                  const factor = Math.round((basePerBox / altPerBox) * 1000000) / 1000000;
                  if (factor > 0) {
                    await upsertUnitConversion(newItemId, altUnit.id, factor);
                  }
                }
              }
            }

            await upsertLineTypedSpecs(
              newItemId,
              productLine,
              itemType,
              row,
              name,
              resolvedBaseUnit.code,
              false
            );

            const cachedNew = insertedRow as CachedItem;
            itemsByName.set(cachedNew.name.trim().toLowerCase(), cachedNew);
            if (cachedNew.sku) itemsBySku.set(cachedNew.sku.trim().toUpperCase(), cachedNew);
            if (cachedNew.barcode) {
              itemsByBarcode.set(cachedNew.barcode.trim().toUpperCase(), cachedNew);
            }

            inserted += 1;
          } catch (rowErr) {
            errorCount += 1;
            errors.push({
              row: displayRowNumber,
              name: row.name,
              error: rowErr instanceof Error ? rowErr.message : 'Unable to import item.',
            });
          }
        }

        // Persist consolidated or single import_jobs record + audit log
        let jobId: string | null = null;
        if (appendToJobId) {
          const { data: prevJob } = await admin
            .from('import_jobs')
            .select(
              'id, total_rows, inserted_count, updated_count, skipped_count, error_count, errors, created_by'
            )
            .eq('id', appendToJobId)
            .eq('import_type', 'items')
            .maybeSingle();

          if (prevJob && prevJob.created_by === req.staffUser!.id) {
            const mergedErrors = [
              ...(Array.isArray(prevJob.errors) ? prevJob.errors : []),
              ...errors,
            ];
            await admin
              .from('import_jobs')
              .update({
                total_rows: Number(prevJob.total_rows || 0) + rows.length,
                inserted_count: Number(prevJob.inserted_count || 0) + inserted,
                updated_count: Number(prevJob.updated_count || 0) + updated,
                skipped_count: Number(prevJob.skipped_count || 0) + skipped,
                error_count: Number(prevJob.error_count || 0) + errorCount,
                errors: mergedErrors,
              })
              .eq('id', prevJob.id);
            jobId = prevJob.id;
          }
        }

        if (!jobId) {
          const { data: createdJob, error: jobErr } = await admin
            .from('import_jobs')
            .insert({
              import_type: 'items',
              file_name: fileName || 'items_import.csv',
              duplicate_mode: duplicateMode,
              total_rows: rows.length,
              inserted_count: inserted,
              updated_count: updated,
              skipped_count: skipped,
              error_count: errorCount,
              errors,
              created_by: req.staffUser!.id,
            })
            .select('id')
            .single();
          if (jobErr) throw jobErr;
          jobId = createdJob.id;
        }

        await writeAudit(
          req.staffUser!.id,
          req.staffUser!.email,
          'import.items',
          'import_job',
          jobId,
          {
            product_line: requestedProductLine || 'mixed',
            inserted,
            updated,
            skipped,
            errors: errorCount,
            adjust_existing_stock: adjustExistingStock,
          }
        );

        res.json({
          job_id: jobId,
          total_rows: rows.length,
          inserted_count: inserted,
          updated_count: updated,
          skipped_count: skipped,
          error_count: errorCount,
          errors,
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Items import failed.',
        });
      }
    })
  );
}
