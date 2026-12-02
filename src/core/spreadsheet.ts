/**
 * CSV & XLSX Spreadsheet Import / Template / Export Engine
 * Built around `read-excel-file` + `write-excel-file` for XLSX and native RFC-4180 CSV.
 * Supports product-line-wise item templates, column mapping, validation, and export sheets.
 */
import readXlsxFile from 'read-excel-file/universal';
import writeXlsxFile, { type Cell, type Row, type Sheet, type SheetData } from 'write-excel-file/universal';
import {
  getProductLineMeta,
  PRODUCT_LINES,
  type ProductLineKey,
} from './productLines.ts';

export type ImportEntityType = 'parties' | 'items';
export type ItemImportProductLine = ProductLineKey | 'all';

export interface ImportFieldSpec {
  key: string;
  labelEn: string;
  labelHi: string;
  required?: boolean;
  aliases: string[];
  example: string | number;
  productLines?: ProductLineKey[];
  core?: boolean;
}

const CORE_ITEM_SPEC_PREFIX: ImportFieldSpec[] = [
  { key: 'name', labelEn: 'Item Name *', labelHi: 'आइटम का नाम *', required: true, core: true, aliases: ['name', 'item name', 'product name', 'item', 'product'], example: 'Kajaria Vitrified Floor Tile 600x600mm' },
  { key: 'sku', labelEn: 'SKU / Code', labelHi: 'SKU / कोड', core: true, aliases: ['sku', 'item code', 'code', 'product code'], example: 'TILE-KAJ-600' },
  { key: 'barcode', labelEn: 'Barcode', labelHi: 'बारकोड', core: true, aliases: ['barcode', 'ean', 'upc'], example: '8901234567890' },
  { key: 'item_type', labelEn: 'Type (goods/service)', labelHi: 'प्रकार (goods/service)', core: true, aliases: ['item_type', 'type'], example: 'goods' },
  { key: 'product_line', labelEn: 'Product Line (tiles_slabs / sanitaryware / faucets_cp / tile_adhesive / other_general)', labelHi: 'प्रोडक्ट लाइन', core: true, aliases: ['product_line', 'product line', 'line', 'department', 'collection'], example: 'tiles_slabs' },
  { key: 'category', labelEn: 'Category', labelHi: 'श्रेणी', core: true, aliases: ['category', 'group', 'category name'], example: 'Vitrified Tiles' },
  { key: 'brand', labelEn: 'Brand', labelHi: 'ब्रांड', core: true, aliases: ['brand', 'company', 'make'], example: 'Kajaria' },
  { key: 'unit', labelEn: 'Base Unit (box/pcs/sqft/sqm/kg/ltr/mtr/bag)', labelHi: 'इकाई', core: true, aliases: ['unit', 'uom', 'base_unit', 'base unit', 'unit code'], example: 'box' },
  { key: 'alternate_unit', labelEn: 'Alternate Unit (optional)', labelHi: 'वैकल्पिक इकाई', aliases: ['alternate_unit', 'alt_unit', 'alt unit', 'secondary unit'], example: 'sqft' },
  { key: 'conversion_factor', labelEn: 'Alt Conversion Factor (1 Alt = X Base)', labelHi: 'इकाई रूपांतरण गुणक (1 वैकल्पिक = X मुख्य)', aliases: ['conversion_factor', 'conv_factor', 'alt_factor', 'alt conversion factor'], example: 0.064516 },
  { key: 'selling_price', labelEn: 'Selling Price *', labelHi: 'बिक्री मूल्य *', required: true, core: true, aliases: ['selling_price', 'selling price', 'sale price', 'rate', 'price'], example: 850 },
  { key: 'mrp', labelEn: 'MRP', labelHi: 'एमआरपी', core: true, aliases: ['mrp', 'max retail price'], example: 950 },
  { key: 'purchase_price', labelEn: 'Purchase Cost', labelHi: 'खरीद मूल्य', core: true, aliases: ['purchase_price', 'purchase cost', 'cost', 'cost price', 'buy price'], example: 640 },
  { key: 'gst_rate', labelEn: 'GST %', labelHi: 'जीएसटी %', core: true, aliases: ['gst_rate', 'gst', 'gst %', 'tax', 'tax %', 'tax rate'], example: 18 },
  { key: 'tax_inclusive', labelEn: 'Tax Inclusive (true/false)', labelHi: 'कर सहित (true/false)', core: true, aliases: ['tax_inclusive', 'tax inclusive', 'inclusive gst', 'gst included'], example: 'false' },
  { key: 'hsn_code', labelEn: 'HSN / SAC Code', labelHi: 'HSN / SAC कोड', core: true, aliases: ['hsn_code', 'hsn', 'hsn sac', 'sac', 'sac_code'], example: '6907' },
  { key: 'opening_stock', labelEn: 'Opening / Stock Qty', labelHi: 'प्रारंभिक / स्टॉक मात्रा', core: true, aliases: ['opening_stock', 'opening stock', 'stock', 'stock qty', 'qty', 'opening qty'], example: 50 },
  { key: 'low_stock_alert', labelEn: 'Low Stock Alert', labelHi: 'कम स्टॉक अलर्ट', core: true, aliases: ['low_stock_alert', 'low alert', 'min stock', 'reorder level'], example: 10 },
  { key: 'allow_negative_stock', labelEn: 'Allow Negative Stock (true/false)', labelHi: 'नकारात्मक स्टॉक अनुमति', aliases: ['allow_negative_stock', 'negative stock'], example: 'false' },
];

const CORE_ITEM_SPEC_SUFFIX: ImportFieldSpec[] = [
  { key: 'supplier', labelEn: 'Default Supplier', labelHi: 'आपूर्तिकर्ता', aliases: ['supplier', 'supplier_name', 'vendor'], example: '' },
  { key: 'country_of_origin', labelEn: 'Country of Origin', labelHi: 'मूल देश', aliases: ['country_of_origin', 'origin', 'country'], example: 'India' },
  { key: 'warranty_months', labelEn: 'Warranty (Months)', labelHi: 'वारंटी (महीने)', aliases: ['warranty_months', 'warranty months'], example: 0 },
  { key: 'is_published_online', labelEn: 'Publish Online (true/false)', labelHi: 'ऑनलाइन प्रकाशित (true/false)', aliases: ['is_published_online', 'published online', 'publish online', 'online'], example: 'false' },
  { key: 'online_price', labelEn: 'Online Store Price', labelHi: 'ऑनलाइन मूल्य', aliases: ['online_price', 'online price', 'store price', 'web price'], example: 850 },
  { key: 'online_description', labelEn: 'Online Store Description', labelHi: 'ऑनलाइन विवरण', aliases: ['online_description', 'online desc'], example: 'Premium quality showroom product ready for fast dispatch.' },
  { key: 'description', labelEn: 'Description', labelHi: 'विवरण', aliases: ['description', 'item description', 'details'], example: '' },
  { key: 'notes', labelEn: 'Internal Notes', labelHi: 'नोट्स', aliases: ['notes', 'remark', 'remarks'], example: '' },
  { key: 'is_active', labelEn: 'Active (true/false)', labelHi: 'सक्रिय (true/false)', aliases: ['is_active', 'active', 'status'], example: 'true' },
];

const LINE_SPEC_FIELDS: Record<ProductLineKey, ImportFieldSpec[]> = {
  tiles_slabs: [
    { key: 'sqft_per_box', labelEn: 'Sq.Ft per Box', labelHi: 'वर्ग फुट / बॉक्स', productLines: ['tiles_slabs'], aliases: ['sqft_per_box', 'sq ft per box', 'sqft box', 'coverage sqft'], example: 15.5 },
    { key: 'sqm_per_box', labelEn: 'Sq.M per Box', labelHi: 'वर्ग मीटर / बॉक्स', productLines: ['tiles_slabs'], aliases: ['sqm_per_box', 'sq m per box', 'sqm box'], example: 1.44 },
    { key: 'pieces_per_box', labelEn: 'Pieces per Box', labelHi: 'पीस / बॉक्स', productLines: ['tiles_slabs'], aliases: ['pieces_per_box', 'pcs per box', 'pieces box'], example: 4 },
    { key: 'size_length_mm', labelEn: 'Length (mm)', labelHi: 'लंबाई (mm)', productLines: ['tiles_slabs'], aliases: ['size_length_mm', 'length_mm', 'length mm', 'length'], example: 600 },
    { key: 'size_width_mm', labelEn: 'Width (mm)', labelHi: 'चौड़ाई (mm)', productLines: ['tiles_slabs'], aliases: ['size_width_mm', 'width_mm', 'width mm', 'width'], example: 600 },
    { key: 'thickness_mm', labelEn: 'Thickness (mm)', labelHi: 'मोटाई (mm)', productLines: ['tiles_slabs'], aliases: ['thickness_mm', 'thickness mm', 'thickness'], example: 9 },
    { key: 'weight_per_box_kg', labelEn: 'Weight / Box (kg)', labelHi: 'वजन / बॉक्स (kg)', productLines: ['tiles_slabs'], aliases: ['weight_per_box_kg', 'weight kg', 'box weight'], example: 27 },
    { key: 'material', labelEn: 'Tile Material (ceramic/vitrified/porcelain/marble/granite/quartz)', labelHi: 'सामग्री', productLines: ['tiles_slabs'], aliases: ['material', 'tile material'], example: 'vitrified' },
    { key: 'finish', labelEn: 'Finish (glossy/matte/satin/rustic/polished/carving)', labelHi: 'फिनिश', productLines: ['tiles_slabs'], aliases: ['finish', 'surface'], example: 'glossy' },
    { key: 'use_area', labelEn: 'Use Area (floor/wall/outdoor/parking/bathroom/kitchen)', labelHi: 'उपयोग क्षेत्र', productLines: ['tiles_slabs'], aliases: ['use_area', 'use area', 'application'], example: 'floor' },
    { key: 'shade', labelEn: 'Shade / Tone', labelHi: 'शेड / टोन', productLines: ['tiles_slabs'], aliases: ['shade', 'tone'], example: 'A1' },
    { key: 'batch_lot', labelEn: 'Batch / Lot', labelHi: 'बैच / लॉट', productLines: ['tiles_slabs'], aliases: ['batch_lot', 'batch', 'lot'], example: 'LOT-26' },
    { key: 'series', labelEn: 'Series', labelHi: 'सीरीज़', productLines: ['tiles_slabs'], aliases: ['series', 'range'], example: 'Eternity' },
    { key: 'design_name', labelEn: 'Design Name', labelHi: 'डिज़ाइन नाम', productLines: ['tiles_slabs'], aliases: ['design_name', 'design'], example: 'Statuario Pearl' },
    { key: 'pei_rating', labelEn: 'PEI Rating', labelHi: 'PEI रेटिंग', productLines: ['tiles_slabs'], aliases: ['pei_rating', 'pei rating', 'pei'], example: 'PEI 4' },
    { key: 'water_absorption_pct', labelEn: 'Water Absorption %', labelHi: 'जल अवशोषण %', productLines: ['tiles_slabs'], aliases: ['water_absorption_pct', 'water absorption'], example: '0.5' },
    { key: 'slip_resistance', labelEn: 'Slip Resistance', labelHi: 'स्लिप रेजिस्टेंस', productLines: ['tiles_slabs'], aliases: ['slip_resistance', 'slip rating'], example: 'R9' },
    { key: 'edge_type', labelEn: 'Edge Type (rectified/non-rectified)', labelHi: 'एज प्रकार', productLines: ['tiles_slabs'], aliases: ['edge_type', 'edge type'], example: 'rectified' },
    { key: 'faces_per_design', labelEn: 'Faces per Design', labelHi: 'डिज़ाइन फेस', productLines: ['tiles_slabs'], aliases: ['faces_per_design', 'faces'], example: 4 },
    { key: 'anti_skid', labelEn: 'Anti-Skid (true/false)', labelHi: 'एंटी-स्किड (true/false)', productLines: ['tiles_slabs'], aliases: ['anti_skid', 'anti skid'], example: 'false' },
    { key: 'anti_bacterial', labelEn: 'Anti-Bacterial (true/false)', labelHi: 'एंटी-बैक्टीरियल (true/false)', productLines: ['tiles_slabs'], aliases: ['anti_bacterial', 'anti bacterial'], example: 'false' },
  ],
  sanitaryware: [
    { key: 'product_type', labelEn: 'Product Type (WC/wash basin/urinal/cistern/bathtub/pedestal/shower tray)', labelHi: 'उत्पाद प्रकार', productLines: ['sanitaryware'], aliases: ['product_type', 'product type', 'sanitary type'], example: 'WC' },
    { key: 'mounting', labelEn: 'Mounting (wall-hung/floor/counter/under-counter)', labelHi: 'माउंटिंग', productLines: ['sanitaryware'], aliases: ['mounting', 'mount type', 'installation'], example: 'wall-hung' },
    { key: 'trap_type', labelEn: 'Trap Type (P/S/concealed)', labelHi: 'ट्रैप प्रकार', productLines: ['sanitaryware'], aliases: ['trap_type', 'trap type', 'trap'], example: 'P' },
    { key: 'colour', labelEn: 'Colour', labelHi: 'रंग', productLines: ['sanitaryware'], aliases: ['colour', 'color'], example: 'Star White' },
    { key: 'material', labelEn: 'Material', labelHi: 'सामग्री', productLines: ['sanitaryware'], aliases: ['material', 'body material'], example: 'Ceramic Vitreous China' },
    { key: 'flush_type_and_litres', labelEn: 'Flush Type & Litres', labelHi: 'फ्लश प्रकार और लीटर', productLines: ['sanitaryware'], aliases: ['flush_type_and_litres', 'flush type', 'flush'], example: 'Dual Flush 3/6L' },
    { key: 'seat_cover_included', labelEn: 'Seat Cover Included (true/false)', labelHi: 'सीट कवर शामिल (true/false)', productLines: ['sanitaryware'], aliases: ['seat_cover_included', 'seat cover'], example: 'true' },
    { key: 'set_contents', labelEn: 'Set Contents', labelHi: 'सेट सामग्री', productLines: ['sanitaryware'], aliases: ['set_contents', 'box contents', 'in the box'], example: 'WC Bowl, UF Soft-Close Seat Cover, Wall Fixing Bolts' },
    { key: 'dimensions', labelEn: 'Dimensions', labelHi: 'आयाम', productLines: ['sanitaryware'], aliases: ['dimensions', 'size dimensions'], example: '530 x 365 x 380 mm' },
    { key: 'warranty', labelEn: 'Warranty Text (e.g. 10 Years)', labelHi: 'वारंटी', productLines: ['sanitaryware'], aliases: ['warranty', 'warranty text', 'warranty period'], example: '10 Years' },
    { key: 'rough_in_distance', labelEn: 'Rough-in Distance', labelHi: 'रफ-इन दूरी', productLines: ['sanitaryware'], aliases: ['rough_in_distance', 'rough in'], example: '180 mm' },
    { key: 'water_saving_rating', labelEn: 'Water Saving Rating', labelHi: 'वाटर सेविंग रेटिंग', productLines: ['sanitaryware'], aliases: ['water_saving_rating', 'water rating'], example: 'WELS 4 Star' },
    { key: 'soft_close', labelEn: 'Soft Close (true/false)', labelHi: 'सॉफ्ट क्लोज़ (true/false)', productLines: ['sanitaryware'], aliases: ['soft_close', 'soft close'], example: 'true' },
    { key: 'series', labelEn: 'Series', labelHi: 'सीरीज़', productLines: ['sanitaryware'], aliases: ['series', 'range'], example: 'Opal Rimless' },
  ],
  faucets_cp: [
    { key: 'product_type', labelEn: 'Product Type (tap/mixer/shower/valve/health faucet/accessory)', labelHi: 'उत्पाद प्रकार', productLines: ['faucets_cp'], aliases: ['product_type', 'product type', 'faucet type'], example: 'mixer' },
    { key: 'finish', labelEn: 'Finish (chrome/black/gold/nickel/rose gold)', labelHi: 'फिनिश', productLines: ['faucets_cp'], aliases: ['finish', 'plating'], example: 'chrome' },
    { key: 'body_material', labelEn: 'Body Material (brass/SS/ABS)', labelHi: 'बॉडी सामग्री', productLines: ['faucets_cp'], aliases: ['body_material', 'body material'], example: 'brass' },
    { key: 'size_and_connection', labelEn: 'Size & Connection', labelHi: 'आकार और कनेक्शन', productLines: ['faucets_cp'], aliases: ['size_and_connection', 'connection size', 'connection'], example: '15mm (1/2 inch BSP)' },
    { key: 'operation', labelEn: 'Operation (single-lever/two-handle/sensor/pillar)', labelHi: 'ऑपरेशन', productLines: ['faucets_cp'], aliases: ['operation', 'handle type'], example: 'single-lever' },
    { key: 'cartridge_type', labelEn: 'Cartridge Type', labelHi: 'कार्ट्रिज प्रकार', productLines: ['faucets_cp'], aliases: ['cartridge_type', 'cartridge'], example: '35mm Ceramic Disc' },
    { key: 'flow_rate', labelEn: 'Flow Rate', labelHi: 'फ्लो रेट', productLines: ['faucets_cp'], aliases: ['flow_rate', 'flow'], example: '12 LPM @ 3 Bar' },
    { key: 'warranty', labelEn: 'Warranty Text (e.g. 7 Years)', labelHi: 'वारंटी', productLines: ['faucets_cp'], aliases: ['warranty', 'warranty text', 'warranty period'], example: '7 Years' },
    { key: 'pressure_range', labelEn: 'Pressure Range', labelHi: 'प्रेशर रेंज', productLines: ['faucets_cp'], aliases: ['pressure_range', 'pressure'], example: '0.5 - 5 Bar' },
    { key: 'set_contents', labelEn: 'Set Contents', labelHi: 'सेट सामग्री', productLines: ['faucets_cp'], aliases: ['set_contents', 'box contents'], example: 'Basin Mixer, Braided Hose Pair, Flange' },
    { key: 'spout_length', labelEn: 'Spout Length', labelHi: 'स्पाउट लंबाई', productLines: ['faucets_cp'], aliases: ['spout_length', 'spout'], example: '135 mm' },
  ],
  tile_adhesive: [
    { key: 'adhesive_type', labelEn: 'Adhesive Type (cement-based/epoxy/grout/waterproofing)', labelHi: 'एडहेसिव प्रकार', productLines: ['tile_adhesive'], aliases: ['adhesive_type', 'adhesive type'], example: 'cement-based' },
    { key: 'grade', labelEn: 'Grade / Standard', labelHi: 'ग्रेड', productLines: ['tile_adhesive'], aliases: ['grade', 'classification'], example: 'C2TE S1' },
    { key: 'pack_size_and_unit', labelEn: 'Pack Size & Unit', labelHi: 'पैक आकार और इकाई', productLines: ['tile_adhesive'], aliases: ['pack_size_and_unit', 'pack size'], example: '20 kg Bag' },
    { key: 'coverage_per_pack', labelEn: 'Coverage per Pack', labelHi: 'कवरेज प्रति पैक', productLines: ['tile_adhesive'], aliases: ['coverage_per_pack', 'coverage'], example: '45-55 sq.ft @ 3mm' },
    { key: 'pot_life', labelEn: 'Pot Life', labelHi: 'पॉट लाइफ', productLines: ['tile_adhesive'], aliases: ['pot_life', 'pot life'], example: '2 Hours' },
    { key: 'shelf_life', labelEn: 'Shelf Life', labelHi: 'शेल्फ लाइफ', productLines: ['tile_adhesive'], aliases: ['shelf_life', 'shelf life'], example: '12 Months' },
    { key: 'colour', labelEn: 'Colour', labelHi: 'रंग', productLines: ['tile_adhesive'], aliases: ['colour', 'color'], example: 'Grey' },
    { key: 'suitable_for', labelEn: 'Suitable For (floor/wall/outdoor/stone/large format)', labelHi: 'उपयुक्त क्षेत्र', productLines: ['tile_adhesive'], aliases: ['suitable_for', 'suitable for'], example: 'large format' },
    { key: 'open_time', labelEn: 'Open Time', labelHi: 'ओपन टाइम', productLines: ['tile_adhesive'], aliases: ['open_time', 'open time'], example: '25 Minutes' },
    { key: 'curing_time', labelEn: 'Curing Time', labelHi: 'क्योरिंग टाइम', productLines: ['tile_adhesive'], aliases: ['curing_time', 'curing time'], example: '24 Hours' },
    { key: 'mixing_ratio', labelEn: 'Mixing Ratio', labelHi: 'मिक्सिंग अनुपात', productLines: ['tile_adhesive'], aliases: ['mixing_ratio', 'mixing ratio'], example: '5.2L Water : 20kg Powder' },
  ],
  other_general: [
    { key: 'item_label', labelEn: 'Item Label', labelHi: 'आइटम लेबल', productLines: ['other_general'], aliases: ['item_label', 'item label'], example: 'Tile Leveling Spacer' },
    { key: 'unit_label', labelEn: 'Pack / Unit Label', labelHi: 'पैक / इकाई लेबल', productLines: ['other_general'], aliases: ['unit_label', 'unit label'], example: '100 Pcs Pouch' },
    { key: 'size_or_description', labelEn: 'Size / Spec Description', labelHi: 'आकार / विवरण', productLines: ['other_general'], aliases: ['size_or_description', 'spec description', 'size spec'], example: '2 mm Heavy-Duty Cross Spacer' },
    { key: 'colour', labelEn: 'Colour', labelHi: 'रंग', productLines: ['other_general'], aliases: ['colour', 'color'], example: 'White' },
    { key: 'material', labelEn: 'Material', labelHi: 'सामग्री', productLines: ['other_general'], aliases: ['material'], example: 'Virgin Polypropylene' },
  ],
};

const LINE_SAMPLE_OVERRIDES: Record<ProductLineKey, Record<string, string | number>> = {
  tiles_slabs: {
    name: 'Kajaria Vitrified Floor Tile 600x600mm',
    sku: 'TILE-KAJ-600',
    product_line: 'tiles_slabs',
    category: 'Vitrified Tiles',
    brand: 'Kajaria',
    unit: 'box',
    alternate_unit: 'sqft',
    conversion_factor: 0.064516,
    selling_price: 850,
    mrp: 950,
    purchase_price: 640,
    gst_rate: 18,
    hsn_code: '6907',
    opening_stock: 50,
    low_stock_alert: 10,
    online_price: 850,
    online_description: 'High-gloss vitrified floor tile suitable for living and commercial spaces.',
  },
  sanitaryware: {
    name: 'Hindware Opal Rimless Wall-Hung WC',
    sku: 'SAN-HIN-OPAL',
    product_line: 'sanitaryware',
    category: 'Wall-Hung WCs',
    brand: 'Hindware',
    unit: 'pcs',
    alternate_unit: '',
    conversion_factor: '',
    selling_price: 9450,
    mrp: 11200,
    purchase_price: 6800,
    gst_rate: 18,
    hsn_code: '6910',
    opening_stock: 12,
    low_stock_alert: 3,
    warranty_months: 120,
    online_price: 9450,
    online_description: 'Rimless hygiene glaze wall-hung closet with urea soft-close seat cover.',
  },
  faucets_cp: {
    name: 'Jaquar Continental Single-Lever Basin Mixer',
    sku: 'FCT-JAQ-CON01',
    product_line: 'faucets_cp',
    category: 'Basin Mixers',
    brand: 'Jaquar',
    unit: 'pcs',
    alternate_unit: '',
    conversion_factor: '',
    selling_price: 3850,
    mrp: 4500,
    purchase_price: 2750,
    gst_rate: 18,
    hsn_code: '8481',
    opening_stock: 18,
    low_stock_alert: 4,
    warranty_months: 84,
    online_price: 3850,
    online_description: 'Solid brass chrome-plated single-lever mixer with ceramic disc cartridge.',
  },
  tile_adhesive: {
    name: 'MYK Laticrete 315 Plus High-Bond Adhesive 20kg',
    sku: 'ADH-MYK-315',
    product_line: 'tile_adhesive',
    category: 'Polymer Tile Adhesives',
    brand: 'MYK Laticrete',
    unit: 'bag',
    alternate_unit: '',
    conversion_factor: '',
    selling_price: 680,
    mrp: 790,
    purchase_price: 495,
    gst_rate: 18,
    hsn_code: '3214',
    opening_stock: 80,
    low_stock_alert: 15,
    online_price: 680,
    online_description: 'High-strength C2TE S1 adhesive for large-format vitrified tiles and natural stone.',
  },
  other_general: {
    name: 'Tile Leveling Cross Spacer 2mm (100 Pcs)',
    sku: 'GEN-SPC-002',
    product_line: 'other_general',
    category: 'Tiling Accessories',
    brand: 'DecorBiz Tools',
    unit: 'pcs',
    alternate_unit: '',
    conversion_factor: '',
    selling_price: 180,
    mrp: 220,
    purchase_price: 110,
    gst_rate: 18,
    hsn_code: '3925',
    opening_stock: 120,
    low_stock_alert: 20,
    online_price: 180,
    online_description: 'Precision 2mm virgin polypropylene spacers for uniform tile grout joints.',
  },
};

function mergeUniqueSpecs(lists: ImportFieldSpec[][]): ImportFieldSpec[] {
  const seen = new Map<string, ImportFieldSpec>();
  for (const list of lists) {
    for (const spec of list) {
      if (!seen.has(spec.key)) {
        seen.set(spec.key, spec);
      } else if (spec.aliases.length > 0) {
        const prev = seen.get(spec.key)!;
        const mergedAliases = Array.from(new Set([...prev.aliases, ...spec.aliases]));
        const mergedLines = Array.from(
          new Set([...(prev.productLines || []), ...(spec.productLines || [])])
        );
        seen.set(spec.key, {
          ...prev,
          aliases: mergedAliases,
          productLines: mergedLines,
        });
      }
    }
  }
  return Array.from(seen.values());
}

export function getItemFieldSpecsForLine(
  productLine: ItemImportProductLine = 'all'
): ImportFieldSpec[] {
  if (productLine === 'all') {
    return mergeUniqueSpecs([
      CORE_ITEM_SPEC_PREFIX,
      LINE_SPEC_FIELDS.tiles_slabs,
      LINE_SPEC_FIELDS.sanitaryware,
      LINE_SPEC_FIELDS.faucets_cp,
      LINE_SPEC_FIELDS.tile_adhesive,
      LINE_SPEC_FIELDS.other_general,
      CORE_ITEM_SPEC_SUFFIX,
    ]);
  }

  const overrides = LINE_SAMPLE_OVERRIDES[productLine] || {};
  const lineSpecific = LINE_SPEC_FIELDS[productLine] || [];
  return [...CORE_ITEM_SPEC_PREFIX, ...lineSpecific, ...CORE_ITEM_SPEC_SUFFIX].map((spec) => {
    const override = overrides[spec.key];
    return override !== undefined ? { ...spec, example: override } : spec;
  });
}

export const IMPORT_FIELD_SPECS: Record<ImportEntityType, ImportFieldSpec[]> = {
  parties: [
    { key: 'name', labelEn: 'Party Name *', labelHi: 'पार्टी का नाम *', required: true, aliases: ['name', 'party name', 'customer name', 'supplier name', 'party'], example: 'Sharma Traders' },
    { key: 'party_type', labelEn: 'Party Type (customer/supplier/both)', labelHi: 'प्रकार (customer/supplier/both)', aliases: ['party_type', 'type', 'category'], example: 'customer' },
    { key: 'phone', labelEn: 'Phone', labelHi: 'फ़ोन नंबर', aliases: ['phone', 'mobile', 'contact', 'mobile no', 'phone number'], example: '9876543210' },
    { key: 'email', labelEn: 'Email', labelHi: 'ईमेल', aliases: ['email', 'mail', 'email id'], example: 'accounts@sharma.example' },
    { key: 'gstin', labelEn: 'GSTIN', labelHi: 'जीएसटीआईएन', aliases: ['gstin', 'gst', 'gst number', 'gst no'], example: '27ABCDE1234F1Z5' },
    { key: 'opening_balance', labelEn: 'Opening Balance', labelHi: 'प्रारंभिक शेष', aliases: ['opening_balance', 'opening', 'balance', 'ob'], example: 2500 },
    { key: 'opening_balance_type', labelEn: 'Balance Type (to_receive/to_give)', labelHi: 'शेष प्रकार', aliases: ['opening_balance_type', 'balance_type', 'dr_cr'], example: 'to_receive' },
    { key: 'credit_limit', labelEn: 'Credit Limit', labelHi: 'क्रेडिट सीमा', aliases: ['credit_limit', 'limit'], example: 50000 },
    { key: 'credit_days', labelEn: 'Credit Days', labelHi: 'क्रेडिट दिन', aliases: ['credit_days', 'days', 'terms'], example: 30 },
    { key: 'address', labelEn: 'Address', labelHi: 'पता', aliases: ['address', 'address_line1', 'street'], example: 'Shop 12, Main Market' },
    { key: 'city', labelEn: 'City', labelHi: 'शहर', aliases: ['city', 'town'], example: 'Pune' },
    { key: 'state', labelEn: 'State', labelHi: 'राज्य', aliases: ['state'], example: 'Maharashtra' },
    { key: 'pincode', labelEn: 'Pincode', labelHi: 'पिन कोड', aliases: ['pincode', 'pin', 'zip'], example: '411001' },
    { key: 'notes', labelEn: 'Notes', labelHi: 'नोट्स', aliases: ['notes', 'remark', 'remarks'], example: 'Regular B2B customer' },
  ],
  items: getItemFieldSpecsForLine('all'),
};

export interface ParsedSpreadsheetResult {
  sheetNames: string[];
  selectedSheet: string;
  headers: string[];
  rows: Array<Record<string, unknown>>;
}

export interface InvalidImportRow {
  row: number;
  name: string;
  error: string;
  raw: Record<string, unknown>;
}

const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export function normalizeHeaderKey(header: string): string {
  return String(header || '')
    .trim()
    .toLowerCase()
    .replace(/[*()%/]/g, ' ')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function parseCsvMatrix(csvInput: string): string[][] {
  const text = csvInput.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(cell);
      if (row.some((v) => v.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      if (row.some((v) => v.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  row.push(cell);
  if (row.some((v) => v.trim() !== '')) rows.push(row);
  return rows;
}

function isZipMagicHeader(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
}

function isLegacyXlsMagicHeader(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0
  );
}

export async function parseSpreadsheetBuffer(
  data: ArrayBuffer | Uint8Array,
  fileName = 'import.xlsx',
  preferredSheet?: string
): Promise<ParsedSpreadsheetResult> {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.byteLength === 0) {
    throw new Error('Spreadsheet file is empty.');
  }

  if (isLegacyXlsMagicHeader(bytes)) {
    throw new Error('Legacy binary .xls files are not supported. Please save the file as .xlsx or .csv.');
  }

  let sheetNames: string[] = [];
  let selectedSheet = 'Sheet1';
  let matrix: unknown[][] = [];

  if (isZipMagicHeader(bytes)) {
    const sheets = await readXlsxFile(bytes);
    if (!sheets || sheets.length === 0) {
      throw new Error('Spreadsheet does not contain any sheets.');
    }
    sheetNames = sheets.map((s) => s.sheet);
    selectedSheet =
      preferredSheet && sheetNames.includes(preferredSheet)
        ? preferredSheet
        : sheetNames[0];
    const target = sheets.find((s) => s.sheet === selectedSheet) || sheets[0];
    matrix = (target.data || [])
      .map((row) =>
        (row || []).map((cell) => {
          if (cell instanceof Date) return cell.toISOString().slice(0, 10);
          return cell ?? '';
        })
      )
      .filter((row) => row.some((v) => String(v).trim() !== ''));
  } else {
    if (fileName.toLowerCase().endsWith('.xlsx')) {
      throw new Error('Invalid .xlsx file format. Please upload a valid .xlsx or .csv file.');
    }
    const decoded = new TextDecoder('utf-8').decode(bytes);
    sheetNames = ['Sheet1'];
    selectedSheet = 'Sheet1';
    matrix = parseCsvMatrix(decoded);
  }

  if (matrix.length === 0) {
    return { sheetNames, selectedSheet, headers: [], rows: [] };
  }

  const rawHeaders = (matrix[0] || []).map((h, i) => {
    const label = String(h ?? '').trim();
    return label || `Column_${i + 1}`;
  });
  const rows: Array<Record<string, unknown>> = [];

  for (let r = 1; r < matrix.length; r += 1) {
    const arr = matrix[r] || [];
    const obj: Record<string, unknown> = {};
    let hasValue = false;
    rawHeaders.forEach((header, idx) => {
      const val = arr[idx] ?? '';
      if (String(val).trim() !== '') hasValue = true;
      obj[header] = val;
    });
    if (hasValue) rows.push(obj);
  }

  return {
    sheetNames,
    selectedSheet,
    headers: rawHeaders,
    rows,
  };
}

export function autoMapColumns(
  headers: string[],
  entityType: ImportEntityType,
  productLine: ItemImportProductLine = 'all'
): Record<string, string> {
  const specs =
    entityType === 'items'
      ? getItemFieldSpecsForLine(productLine)
      : IMPORT_FIELD_SPECS.parties;
  const mapping: Record<string, string> = {};
  const usedHeaders = new Set<string>();
  const normalizedHeaders = headers.map((h) => ({
    original: h,
    norm: normalizeHeaderKey(h),
  }));

  // Pass 1: Exact normalized token match (prevents e.g. "unit" matching "alternate_unit")
  for (const spec of specs) {
    const candidateTokens = [spec.key, ...spec.aliases].map((a) => normalizeHeaderKey(a));
    const exact = normalizedHeaders.find(
      (h) => !usedHeaders.has(h.original) && candidateTokens.includes(h.norm)
    );
    if (exact) {
      mapping[spec.key] = exact.original;
      usedHeaders.add(exact.original);
    }
  }

  // Pass 2: Partial match only for unclaimed headers & non-trivial tokens
  for (const spec of specs) {
    if (mapping[spec.key]) continue;
    const candidateTokens = [spec.key, ...spec.aliases]
      .map((a) => normalizeHeaderKey(a))
      .filter((t) => t.length >= 3);
    const partial = normalizedHeaders.find(
      (h) =>
        !usedHeaders.has(h.original) &&
        h.norm.length >= 3 &&
        candidateTokens.some((t) => h.norm.includes(t) || t.includes(h.norm))
    );
    if (partial) {
      mapping[spec.key] = partial.original;
      usedHeaders.add(partial.original);
    }
  }

  return mapping;
}

export function normalizeImportProductLine(raw: string): string {
  const clean = raw.trim().toLowerCase();
  if (!clean) return 'other_general';
  if (
    clean === 'tiles_slabs' ||
    clean === 'tiles' ||
    clean === 'tile' ||
    clean === 'tiles & slabs' ||
    clean === 'tiles and slabs' ||
    clean === 'slabs'
  ) {
    return 'tiles_slabs';
  }
  if (clean === 'sanitaryware' || clean === 'sanitary' || clean === 'bathware') {
    return 'sanitaryware';
  }
  if (
    clean === 'faucets_cp' ||
    clean === 'faucets' ||
    clean === 'cp' ||
    clean === 'cp fittings' ||
    clean === 'faucets & cp' ||
    clean === 'faucets & cp fittings'
  ) {
    return 'faucets_cp';
  }
  if (
    clean === 'tile_adhesive' ||
    clean === 'adhesive' ||
    clean === 'tile adhesive' ||
    clean === 'tile adhesive & grout' ||
    clean === 'grout'
  ) {
    return 'tile_adhesive';
  }
  if (clean === 'other_general' || clean === 'other' || clean === 'general' || clean === 'other / general') {
    return 'other_general';
  }
  throw new Error(
    `Invalid Product Line "${raw}" (expected tiles_slabs, sanitaryware, faucets_cp, tile_adhesive, or other_general).`
  );
}

export function parseImportBoolean(
  raw: string,
  fieldLabel: string,
  defaultValue: boolean
): boolean {
  const clean = raw.trim().toLowerCase();
  if (!clean) return defaultValue;
  if (['true', 'yes', 'y', '1', 'active', 'on'].includes(clean)) return true;
  if (['false', 'no', 'n', '0', 'inactive', 'off'].includes(clean)) return false;
  throw new Error(`${fieldLabel} "${raw}" must be true/false or yes/no.`);
}

export function mapAndValidateImportRows(
  rows: Array<Record<string, unknown>>,
  mapping: Record<string, string>,
  entityType: ImportEntityType,
  options?: { defaultProductLine?: ItemImportProductLine }
): {
  validRows: Array<Record<string, unknown>>;
  invalidRows: InvalidImportRow[];
} {
  const validRows: Array<Record<string, unknown>> = [];
  const invalidRows: InvalidImportRow[] = [];
  const seenSkus = new Map<string, number>();
  const seenBarcodes = new Map<string, number>();
  const defaultLine =
    options?.defaultProductLine && options.defaultProductLine !== 'all'
      ? options.defaultProductLine
      : null;

  const pick = (row: Record<string, unknown>, fieldKey: string): string => {
    const col = mapping[fieldKey];
    if (!col) return '';
    return String(row[col] ?? '').trim();
  };

  const parseNum = (raw: string, fieldLabel: string): number => {
    if (!raw) return 0;
    const cleaned = raw.replace(/[₹,\s]/g, '');
    const n = Number(cleaned);
    if (!Number.isFinite(n)) {
      throw new Error(`${fieldLabel} "${raw}" is not a valid number.`);
    }
    if (n < 0) {
      throw new Error(`${fieldLabel} cannot be negative.`);
    }
    return n;
  };

  const parseOptPosNum = (raw: string, fieldLabel: string): number | null => {
    if (!raw) return null;
    const n = parseNum(raw, fieldLabel);
    if (n <= 0) {
      throw new Error(`${fieldLabel} must be greater than 0.`);
    }
    return n;
  };

  const parseOptBool = (raw: string, fieldLabel: string): boolean | null => {
    if (!raw.trim()) return null;
    return parseImportBoolean(raw, fieldLabel, false);
  };

  rows.forEach((rawRow, idx) => {
    const rowNumber = idx + 2;
    const name = pick(rawRow, 'name');

    try {
      if (!name) {
        throw new Error(entityType === 'parties' ? 'Party Name is required.' : 'Item Name is required.');
      }

      if (entityType === 'parties') {
        const gstin = pick(rawRow, 'gstin').toUpperCase();
        if (gstin && !GSTIN_REGEX.test(gstin)) {
          throw new Error(`Invalid GSTIN format "${gstin}".`);
        }

        const ptypeRaw = pick(rawRow, 'party_type').toLowerCase();
        const party_type =
          ptypeRaw && ['customer', 'supplier', 'both'].includes(ptypeRaw)
            ? ptypeRaw
            : ptypeRaw
              ? (() => {
                  throw new Error(`Invalid party_type "${ptypeRaw}" (expected customer, supplier, or both).`);
                })()
              : 'customer';

        const ob = parseNum(pick(rawRow, 'opening_balance'), 'Opening Balance');
        const credit_limit = parseNum(pick(rawRow, 'credit_limit'), 'Credit Limit');
        const credit_days = Math.round(parseNum(pick(rawRow, 'credit_days'), 'Credit Days'));
        const obTypeRaw = pick(rawRow, 'opening_balance_type').toLowerCase();
        const opening_balance_type = obTypeRaw === 'to_give' ? 'to_give' : 'to_receive';

        validRows.push({
          name,
          party_type,
          phone: pick(rawRow, 'phone') || null,
          email: pick(rawRow, 'email') || null,
          gstin: gstin || null,
          opening_balance: ob,
          opening_balance_type,
          credit_limit,
          credit_days,
          address: pick(rawRow, 'address') || null,
          city: pick(rawRow, 'city') || null,
          state: pick(rawRow, 'state') || null,
          pincode: pick(rawRow, 'pincode') || null,
          notes: pick(rawRow, 'notes') || null,
        });
      } else {
        const sku = pick(rawRow, 'sku').toUpperCase();
        const barcode = pick(rawRow, 'barcode').toUpperCase();
        if (sku) {
          const prevRow = seenSkus.get(sku);
          if (prevRow !== undefined) {
            throw new Error(`Duplicate SKU "${sku}" already appears on row ${prevRow}.`);
          }
          seenSkus.set(sku, rowNumber);
        }
        if (barcode) {
          const prevRow = seenBarcodes.get(barcode);
          if (prevRow !== undefined) {
            throw new Error(`Duplicate Barcode "${barcode}" already appears on row ${prevRow}.`);
          }
          seenBarcodes.set(barcode, rowNumber);
        }

        const sellingRaw = pick(rawRow, 'selling_price');
        const selling_price = parseNum(sellingRaw, 'Selling Price');
        const mrpRaw = pick(rawRow, 'mrp');
        const mrp = mrpRaw ? parseNum(mrpRaw, 'MRP') : null;
        const purchaseRaw = pick(rawRow, 'purchase_price');
        const purchase_price = purchaseRaw ? parseNum(purchaseRaw, 'Purchase Price') : null;
        const gstRaw = pick(rawRow, 'gst_rate');
        const gst_rate = gstRaw
          ? parseNum(gstRaw, 'GST %')
          : defaultLine
            ? getProductLineMeta(defaultLine).defaultGst
            : 0;
        if (gst_rate > 28) {
          throw new Error(`GST % (${gst_rate}) must be between 0 and 28.`);
        }
        const openingRaw = pick(rawRow, 'opening_stock');
        const opening_stock = parseNum(openingRaw, 'Opening Stock');
        const low_stock_alert = parseNum(pick(rawRow, 'low_stock_alert'), 'Low Stock Alert');

        const typeRaw = pick(rawRow, 'item_type').toLowerCase();
        if (typeRaw && typeRaw !== 'goods' && typeRaw !== 'service') {
          throw new Error(`Invalid item_type "${typeRaw}" (expected goods or service).`);
        }
        const item_type = typeRaw === 'service' ? 'service' : 'goods';

        const productLineRaw = pick(rawRow, 'product_line');
        const product_line = productLineRaw
          ? normalizeImportProductLine(productLineRaw)
          : defaultLine || 'other_general';
        const lineMeta = getProductLineMeta(product_line);

        const tax_inclusive = parseImportBoolean(pick(rawRow, 'tax_inclusive'), 'Tax Inclusive', false);
        const allow_negative_stock = parseImportBoolean(
          pick(rawRow, 'allow_negative_stock'),
          'Allow Negative Stock',
          false
        );
        const is_published_online = parseImportBoolean(
          pick(rawRow, 'is_published_online'),
          'Publish Online',
          false
        );
        const is_active = parseImportBoolean(pick(rawRow, 'is_active'), 'Active', true);

        const unitRaw = pick(rawRow, 'unit');
        const effectiveUnit =
          unitRaw || (defaultLine ? lineMeta.defaultUnitCode.toLowerCase() : 'pcs');
        const hsnRaw = pick(rawRow, 'hsn_code');
        const effectiveHsn =
          hsnRaw || (defaultLine && lineMeta.defaultHsn ? lineMeta.defaultHsn : null);

        const alternate_unit = pick(rawRow, 'alternate_unit') || null;
        const convRaw = pick(rawRow, 'conversion_factor');
        const conversion_factor = convRaw ? parseOptPosNum(convRaw, 'Alt Conversion Factor') : null;
        if (alternate_unit && !conversion_factor) {
          throw new Error('Alt Conversion Factor (> 0) is required when Alternate Unit is specified.');
        }

        let sqft_per_box = parseOptPosNum(pick(rawRow, 'sqft_per_box'), 'Sq.Ft per Box');
        let sqm_per_box = parseOptPosNum(pick(rawRow, 'sqm_per_box'), 'Sq.M per Box');
        if (sqft_per_box && !sqm_per_box) {
          sqm_per_box = Number((sqft_per_box / 10.7639104).toFixed(4));
        } else if (sqm_per_box && !sqft_per_box) {
          sqft_per_box = Number((sqm_per_box * 10.7639104).toFixed(4));
        }

        const piecesRaw = pick(rawRow, 'pieces_per_box');
        const pieces_per_box = piecesRaw ? Math.round(parseOptPosNum(piecesRaw, 'Pieces per Box')!) : null;
        const size_length_mm = parseOptPosNum(pick(rawRow, 'size_length_mm'), 'Length (mm)');
        const size_width_mm = parseOptPosNum(pick(rawRow, 'size_width_mm'), 'Width (mm)');
        const thickness_mm = parseOptPosNum(pick(rawRow, 'thickness_mm'), 'Thickness (mm)');
        const weight_per_box_kg = parseOptPosNum(pick(rawRow, 'weight_per_box_kg'), 'Weight / Box (kg)');

        const waterAbsRaw = pick(rawRow, 'water_absorption_pct');
        const water_absorption_pct = waterAbsRaw
          ? parseNum(waterAbsRaw, 'Water Absorption %')
          : null;
        const facesRaw = pick(rawRow, 'faces_per_design');
        const faces_per_design = facesRaw
          ? Math.round(parseOptPosNum(facesRaw, 'Faces per Design')!)
          : null;

        const warrantyRaw = pick(rawRow, 'warranty_months');
        const warranty_months = warrantyRaw ? Math.round(parseNum(warrantyRaw, 'Warranty (Months)')) : null;

        const onlinePriceRaw = pick(rawRow, 'online_price');
        const online_price = onlinePriceRaw ? parseNum(onlinePriceRaw, 'Online Store Price') : null;

        validRows.push({
          name,
          sku: sku || null,
          barcode: barcode || null,
          item_type,
          product_line,
          has_product_line: Boolean(productLineRaw || defaultLine),
          category: pick(rawRow, 'category') || null,
          brand: pick(rawRow, 'brand') || null,
          unit: effectiveUnit,
          has_unit: Boolean(unitRaw || defaultLine),
          alternate_unit,
          conversion_factor,
          selling_price,
          mrp,
          purchase_price,
          gst_rate,
          tax_inclusive,
          has_tax_inclusive: Boolean(pick(rawRow, 'tax_inclusive')),
          hsn_code: effectiveHsn,
          opening_stock,
          has_opening_stock: Boolean(openingRaw),
          low_stock_alert,
          allow_negative_stock,
          has_allow_negative_stock: Boolean(pick(rawRow, 'allow_negative_stock')),
          sqft_per_box,
          sqm_per_box,
          pieces_per_box,
          size_length_mm,
          size_width_mm,
          thickness_mm,
          weight_per_box_kg,
          material: pick(rawRow, 'material') || null,
          finish: pick(rawRow, 'finish') || null,
          use_area: pick(rawRow, 'use_area') || null,
          shade: pick(rawRow, 'shade') || null,
          batch_lot: pick(rawRow, 'batch_lot') || null,
          series: pick(rawRow, 'series') || null,
          design_name: pick(rawRow, 'design_name') || null,
          pei_rating: pick(rawRow, 'pei_rating') || null,
          water_absorption_pct,
          slip_resistance: pick(rawRow, 'slip_resistance') || null,
          edge_type: pick(rawRow, 'edge_type') || null,
          faces_per_design,
          anti_skid: parseOptBool(pick(rawRow, 'anti_skid'), 'Anti-Skid'),
          anti_bacterial: parseOptBool(pick(rawRow, 'anti_bacterial'), 'Anti-Bacterial'),
          // Sanitaryware & Faucets
          product_type: pick(rawRow, 'product_type') || null,
          mounting: pick(rawRow, 'mounting') || null,
          trap_type: pick(rawRow, 'trap_type') || null,
          colour: pick(rawRow, 'colour') || null,
          flush_type_and_litres: pick(rawRow, 'flush_type_and_litres') || null,
          seat_cover_included: parseOptBool(pick(rawRow, 'seat_cover_included'), 'Seat Cover Included'),
          set_contents: pick(rawRow, 'set_contents') || null,
          dimensions: pick(rawRow, 'dimensions') || null,
          warranty: pick(rawRow, 'warranty') || null,
          rough_in_distance: pick(rawRow, 'rough_in_distance') || null,
          water_saving_rating: pick(rawRow, 'water_saving_rating') || null,
          soft_close: parseOptBool(pick(rawRow, 'soft_close'), 'Soft Close'),
          body_material: pick(rawRow, 'body_material') || null,
          size_and_connection: pick(rawRow, 'size_and_connection') || null,
          operation: pick(rawRow, 'operation') || null,
          cartridge_type: pick(rawRow, 'cartridge_type') || null,
          flow_rate: pick(rawRow, 'flow_rate') || null,
          pressure_range: pick(rawRow, 'pressure_range') || null,
          spout_length: pick(rawRow, 'spout_length') || null,
          // Tile Adhesive & Grout
          adhesive_type: pick(rawRow, 'adhesive_type') || null,
          grade: pick(rawRow, 'grade') || null,
          pack_size_and_unit: pick(rawRow, 'pack_size_and_unit') || null,
          coverage_per_pack: pick(rawRow, 'coverage_per_pack') || null,
          pot_life: pick(rawRow, 'pot_life') || null,
          shelf_life: pick(rawRow, 'shelf_life') || null,
          suitable_for: pick(rawRow, 'suitable_for') || null,
          open_time: pick(rawRow, 'open_time') || null,
          curing_time: pick(rawRow, 'curing_time') || null,
          mixing_ratio: pick(rawRow, 'mixing_ratio') || null,
          // Other / General
          item_label: pick(rawRow, 'item_label') || null,
          unit_label: pick(rawRow, 'unit_label') || null,
          size_or_description: pick(rawRow, 'size_or_description') || null,
          // Common tail
          supplier: pick(rawRow, 'supplier') || null,
          country_of_origin: pick(rawRow, 'country_of_origin') || null,
          warranty_months,
          is_published_online,
          has_is_published_online: Boolean(pick(rawRow, 'is_published_online')),
          online_price,
          online_description: pick(rawRow, 'online_description') || null,
          description: pick(rawRow, 'description') || null,
          notes: pick(rawRow, 'notes') || null,
          is_active,
          has_is_active: Boolean(pick(rawRow, 'is_active')),
        });
      }
    } catch (err) {
      invalidRows.push({
        row: rowNumber,
        name: name || `(Row ${rowNumber})`,
        error: err instanceof Error ? err.message : 'Validation failed.',
        raw: rawRow,
      });
    }
  });

  return { validRows, invalidRows };
}

export function buildItemsExportSheet(
  items: Array<Record<string, unknown>>,
  convMap: Map<string, { code: string; factor: number }>,
  options: {
    productLine: ItemImportProductLine;
    canViewCost: boolean;
    sheetName?: string;
  }
): { name: string; headers: string[]; rows: Array<Array<unknown>> } {
  const { productLine, canViewCost, sheetName } = options;
  const specs = getItemFieldSpecsForLine(productLine).filter(
    (s) => canViewCost || s.key !== 'purchase_price'
  );
  const headers = specs.map((s) => s.key);
  const filteredItems =
    productLine === 'all'
      ? items
      : items.filter((it) => (it.product_line || 'other_general') === productLine);

  const rows = filteredItems.map((it) => {
    const itemSpecs = ((it.specs as Record<string, unknown> | null) || {}) as Record<
      string,
      unknown
    >;
    const meta = ((it.pack_metadata as Record<string, unknown> | null) || {}) as Record<
      string,
      unknown
    >;
    const conv = convMap.get(String(it.id));

    return specs.map((spec): unknown => {
      switch (spec.key) {
        case 'name':
          return it.name || '';
        case 'sku':
          return it.sku || '';
        case 'barcode':
          return it.barcode || '';
        case 'item_type':
          return it.item_type || 'goods';
        case 'product_line':
          return it.product_line || 'other_general';
        case 'category':
          return it.category_name || '';
        case 'brand':
          return it.brand_name || '';
        case 'unit':
          return it.base_unit_code || '';
        case 'alternate_unit':
          return conv?.code || '';
        case 'conversion_factor':
          return conv?.factor ?? '';
        case 'selling_price':
          return it.selling_price ?? 0;
        case 'mrp':
          return it.mrp ?? '';
        case 'purchase_price':
          return it.purchase_price ?? '';
        case 'gst_rate':
          return it.gst_rate ?? 0;
        case 'tax_inclusive':
          return Boolean(it.tax_inclusive);
        case 'hsn_code':
          return it.hsn_code || '';
        case 'opening_stock':
          return it.qty_on_hand ?? 0;
        case 'low_stock_alert':
          return it.low_stock_alert ?? 0;
        case 'allow_negative_stock':
          return Boolean(it.allow_negative_stock);
        case 'sqft_per_box':
          return itemSpecs.sqft_per_box ?? meta.sqft_per_box ?? '';
        case 'sqm_per_box':
          return itemSpecs.sqm_per_box ?? meta.sqm_per_box ?? '';
        case 'pieces_per_box':
          return itemSpecs.pieces_per_box ?? meta.pieces_per_box ?? '';
        case 'supplier':
          return it.supplier_name || '';
        case 'country_of_origin':
          return it.country_of_origin || '';
        case 'warranty_months':
          return it.warranty_months ?? '';
        case 'is_published_online':
          return Boolean(it.is_published_online);
        case 'online_price':
          return it.online_price ?? '';
        case 'online_description':
          return it.online_description || '';
        case 'description':
          return it.description || '';
        case 'notes':
          return it.notes || '';
        case 'is_active':
          return Boolean(it.is_active);
        default: {
          const val = itemSpecs[spec.key];
          return val !== undefined && val !== null ? val : '';
        }
      }
    });
  });

  const defaultSheet =
    productLine === 'all' ? 'Items' : getProductLineSheetName(productLine);
  return {
    name: sanitizeExcelSheetName(sheetName || defaultSheet),
    headers,
    rows,
  };
}

export function sanitizeExcelSheetName(name: string): string {
  const cleaned = String(name || 'Sheet1')
    .replace(/\s*\/\s*/g, ' & ')
    .replace(/[\[\]\\:*?]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned || 'Sheet1').slice(0, 31);
}

export function getProductLineSheetName(line: ProductLineKey): string {
  return sanitizeExcelSheetName(getProductLineMeta(line).shortLabelEn);
}

function sanitizeCsvCellValue(value: unknown): unknown {
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(value)) {
    return `'${value}`;
  }
  return value;
}

function encodeCsvCell(value: unknown, sanitizeFormula = true): string {
  const safeVal = sanitizeFormula ? sanitizeCsvCellValue(value) : value;
  const raw = safeVal === null || safeVal === undefined ? '' : String(safeVal);
  if (/[",\n\r]/.test(raw)) {
    return `"${raw.replace(/"/g, '""')}"`;
  }
  return raw;
}

function stringifyCsvRows(rows: Array<Array<unknown>>): string {
  const body = rows
    .map((row) => row.map((cell) => encodeCsvCell(cell, true)).join(','))
    .join('\r\n');
  return `\uFEFF${body}`;
}

function toExcelCell(value: unknown): Cell {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'boolean' || value instanceof Date || typeof value === 'string') {
    return value;
  }
  return String(value);
}

function toSheetData(rows: Array<Array<unknown>>): SheetData {
  return rows.map((row): Row => row.map((cell) => toExcelCell(cell)));
}

async function writeSheetsToXlsxUint8Array(
  sheets: Array<{ name: string; data: SheetData }>
): Promise<Uint8Array> {
  const entries: Sheet<Blob>[] =
    sheets.length > 0
      ? sheets.map((s, idx) => ({
          sheet: sanitizeExcelSheetName(s.name || `Sheet${idx + 1}`),
          data: s.data,
        }))
      : [{ sheet: 'Sheet1', data: [[]] }];

  const blob = await writeXlsxFile(entries).toBlob();
  const ab = await blob.arrayBuffer();
  return new Uint8Array(ab);
}

export async function buildTemplateWorkbookBuffer(
  entityType: ImportEntityType,
  format: 'xlsx' | 'csv',
  productLine: ItemImportProductLine = 'all'
): Promise<{ buffer: Uint8Array; mimeType: string; filename: string }> {
  const specs =
    entityType === 'items'
      ? getItemFieldSpecsForLine(productLine)
      : IMPORT_FIELD_SPECS.parties;
  const headers = specs.map((s) => s.key);
  const sampleRow = specs.map((s) => s.example);
  const suffix =
    entityType === 'items' && productLine !== 'all' ? `-${productLine}` : '';

  if (format === 'csv') {
    const csvText = stringifyCsvRows([headers, sampleRow]);
    return {
      buffer: new TextEncoder().encode(csvText),
      mimeType: 'text/csv;charset=utf-8;',
      filename: `decorbiz-${entityType}${suffix}-template.csv`,
    };
  }

  const sheetName =
    entityType === 'parties'
      ? 'Parties'
      : productLine === 'all'
        ? 'Items'
        : getProductLineSheetName(productLine);

  const sheetsToWrite: Array<{ name: string; data: SheetData }> = [
    { name: sanitizeExcelSheetName(sheetName), data: toSheetData([headers, sampleRow]) },
  ];

  // When downloading generic Items XLSX, keep 'Items' first with 1 sample row (expected by suite),
  // and append per-product-line reference sheets so bulk teams can fill any line accurately.
  if (entityType === 'items' && productLine === 'all') {
    for (const line of PRODUCT_LINES) {
      const lineSpecs = getItemFieldSpecsForLine(line.key);
      sheetsToWrite.push({
        name: getProductLineSheetName(line.key),
        data: toSheetData([
          lineSpecs.map((s) => s.key),
          lineSpecs.map((s) => s.example),
        ]),
      });
    }
  }

  const buffer = await writeSheetsToXlsxUint8Array(sheetsToWrite);
  return {
    buffer,
    mimeType: XLSX_MIME,
    filename: `decorbiz-${entityType}${suffix}-template.xlsx`,
  };
}

export async function buildExportWorkbookBuffer(
  sheets: Array<{ name: string; headers: string[]; rows: Array<Array<unknown>> }>,
  format: 'xlsx' | 'csv'
): Promise<{ buffer: Uint8Array; mimeType: string }> {
  if (format === 'csv') {
    const firstSheet = sheets[0];
    if (!firstSheet) {
      return {
        buffer: new TextEncoder().encode('\uFEFF'),
        mimeType: 'text/csv;charset=utf-8;',
      };
    }
    const csvText = stringifyCsvRows([firstSheet.headers, ...firstSheet.rows]);
    return {
      buffer: new TextEncoder().encode(csvText),
      mimeType: 'text/csv;charset=utf-8;',
    };
  }

  const buffer = await writeSheetsToXlsxUint8Array(
    sheets.map((s) => ({
      name: sanitizeExcelSheetName(s.name),
      data: toSheetData([s.headers, ...s.rows]),
    }))
  );
  return {
    buffer,
    mimeType: XLSX_MIME,
  };
}

export function buildErrorCsvText(
  invalidRows: Array<{ row: number; name: string; error: string }>
): string {
  return stringifyCsvRows([
    ['Row', 'Name', 'Error'],
    ...invalidRows.map((r) => [r.row, r.name, r.error]),
  ]);
}

// ----------------------------------------------------------------------------
// Browser Download Helpers
// ----------------------------------------------------------------------------
export function triggerBrowserDownload(
  bytes: Uint8Array | string,
  filename: string,
  mimeType: string
): void {
  const blobPart: BlobPart =
    typeof bytes === 'string'
      ? bytes
      : bytes.slice().buffer;
  const blob = new Blob([blobPart], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function downloadImportTemplate(
  entityType: ImportEntityType,
  format: 'xlsx' | 'csv',
  productLine: ItemImportProductLine = 'all'
): Promise<void> {
  const { buffer, mimeType, filename } = await buildTemplateWorkbookBuffer(
    entityType,
    format,
    productLine
  );
  triggerBrowserDownload(buffer, filename, mimeType);
}

export async function exportSheetsToBrowser(
  filenameBase: string,
  sheets: Array<{ name: string; headers: string[]; rows: Array<Array<unknown>> }>,
  format: 'xlsx' | 'csv'
): Promise<void> {
  const { buffer, mimeType } = await buildExportWorkbookBuffer(sheets, format);
  const ext = format === 'csv' ? '.csv' : '.xlsx';
  const filename = filenameBase.endsWith(ext) ? filenameBase : `${filenameBase}${ext}`;
  triggerBrowserDownload(buffer, filename, mimeType);
}
