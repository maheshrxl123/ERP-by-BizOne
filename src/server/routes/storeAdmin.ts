import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import { createUserScopedClient } from '../config.ts';
import { sendSmtpOrWebhookEmail } from '../mailer.ts';
import {
  isModuleEnabledServer,
  requireActiveStaff,
  requireModuleEnabled,
  UUID_SCHEMA,
  writeAudit,
  type AuthenticatedRequest,
} from '../middleware.ts';
import {
  createEmptyServiceSpecs,
  validateServiceSpecs,
} from '../../core/productSpecs.ts';
import { isValidProductLine, type ProductLineKey } from '../../core/productLines.ts';
import {
  getAllowedNextOrderStatuses,
  isValidOrderTransition,
  VALID_ORDER_STATUSES,
} from '../../core/orderWorkflow.ts';
import {
  normalizeStoreCustomization,
  resolveSafeStorePath,
} from '../../core/storeCatalog.ts';
import type { StoreOrderStatus } from '../../types/decorbiz.ts';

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
    .slice(0, 90);
}

function generateTripNumber(): string {
  const now = new Date();
  const y = String(now.getUTCFullYear()).slice(-2);
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  const rand = Math.floor(100 + Math.random() * 900);
  return `TRP-${y}${m}${d}-${rand}`;
}

async function notifyCustomerOnOrderStatus(
  req: AuthenticatedRequest,
  order: {
    order_number: string;
    customer_email: string;
    grand_total: number;
  },
  status: StoreOrderStatus
): Promise<void> {
  const emailEnabled = await isModuleEnabledServer('email_notifications');
  if (!emailEnabled || !order.customer_email) return;

  const admin = req.supabaseAdmin!;
  const labelMap: Record<StoreOrderStatus, string> = {
    pending: 'Received',
    confirmed: 'Confirmed & Stock Reserved',
    packing: 'Being Packed',
    out_for_delivery: 'Out for Delivery',
    ready_for_pickup: 'Ready for Showroom Pickup',
    delivered: 'Delivered',
    picked_up: 'Picked Up',
    cancelled: 'Cancelled',
  };

  const subject = `Order ${order.order_number}: ${labelMap[status]}`;
  const text = `Order ${order.order_number}: ${labelMap[status]} (Total Rs ${Number(order.grand_total).toFixed(2)}).`;
  const mailResult = await sendSmtpOrWebhookEmail(admin, {
    to: order.customer_email,
    subject,
    text,
    entityType: 'store_order',
    entityId: order.order_number,
  });

  await admin.from('message_logs').insert({
    channel: 'email',
    recipient: order.customer_email,
    template_key: `store_order_${status}`,
    rendered_body: text,
    status: mailResult.status,
    error_message: mailResult.errorMessage,
    entity_type: 'store_order',
    entity_id: order.order_number,
    sent_by: req.staffUser!.id,
  });
}

const zoneSchema = z.object({
  zone_name: z.string().trim().min(1).max(120),
  pincodes: z.array(z.string().trim().min(3).max(16)).default([]),
  area_keywords: z.array(z.string().trim().min(1).max(80)).default([]),
  delivery_charge: z.number().min(0),
  min_order_amount: z.number().min(0).default(0),
  estimated_days: z.number().int().min(0).max(60).default(2),
  is_active: z.boolean().default(true),
});

const couponSchema = z
  .object({
    code: z.string().trim().min(2).max(40),
    description: z.string().trim().max(200).nullable().optional(),
    discount_type: z.enum(['pct', 'flat']),
    discount_value: z.number().finite().positive(),
    min_order_amount: z.number().finite().min(0).default(0),
    max_discount: z.number().finite().min(0).nullable().optional(),
    valid_until: z
      .string()
      .trim()
      .nullable()
      .optional()
      .transform((v) => (v && v.length > 0 ? v : null)),
    usage_limit: z.number().int().positive().nullable().optional(),
    is_active: z.boolean().default(true),
  })
  .superRefine((val, ctx) => {
    if (val.discount_type === 'pct' && val.discount_value > 100) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Percentage discount cannot exceed 100%.',
        path: ['discount_value'],
      });
    }
  });

const bannerSchema = z.object({
  title: z.string().trim().min(1).max(160),
  subtitle: z.string().trim().max(300).nullable().optional(),
  cta_label: z.string().trim().max(60).nullable().optional(),
  cta_link: z.string().trim().max(240).nullable().optional(),
  image_file_id: UUID_SCHEMA.nullable().optional(),
  sort_order: z.number().int().min(0).default(0),
  is_active: z.boolean().default(true),
});

const pageSchema = z.object({
  slug: z.string().trim().min(1).max(120),
  title: z.string().trim().min(1).max(180),
  content: z.string().max(40000).default(''),
  is_published: z.boolean().default(false),
});

const tripSchema = z.object({
  trip_date: z.string().trim().min(8).max(20),
  driver_name: z.string().trim().min(1).max(120),
  driver_phone: z.string().trim().max(30).nullable().optional(),
  vehicle_no: z.string().trim().max(40).nullable().optional(),
  status: z.enum(['planned', 'dispatched', 'completed', 'cancelled']).default('planned'),
  notes: z.string().trim().max(500).nullable().optional(),
});

export function registerStoreAdminRoutes(app: Express): void {
  const guard = [requireActiveStaff, requireModuleEnabled('online_store', 'inventory')] as const;

  app.get('/api/store-admin/overview', ...guard, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    if (!['owner', 'manager', 'storekeeper', 'cashier', 'accountant'].includes(req.staffUser!.role)) {
      res.status(403).json({ error: 'Insufficient permission to view store administration overview.' });
      return;
    }
    const admin = req.supabaseAdmin!;
    const userClient = createUserScopedClient(req.headers.authorization!);
    try {
      const [
        razorpaySlot,
        { data: onlineStoreSlot },
        { data: items, error: itemsErr },
        { data: orders, error: ordersErr },
        { data: trips },
        { data: zones },
        { data: coupons },
        { data: banners },
        { data: pages },
        { data: reviews },
        { data: quotations },
        { data: categories },
        { data: brands },
        { data: units },
        { data: itemImages },
      ] = await Promise.all([
        (async () => {
          const enabled = await isModuleEnabledServer('online_payments');
          if (!enabled) return null;
          const { data } = await admin
            .from('integration_settings')
            .select('enabled, config_public, has_secret')
            .eq('integration_key', 'online_payments')
            .maybeSingle();
          return data;
        })(),
        admin.from('integration_settings').select('enabled, config_public').eq('integration_key', 'online_store').maybeSingle(),
        userClient.from('item_catalog_view').select('*').eq('is_active', true).order('name'),
        admin.from('store_orders').select('*, store_order_lines(*)').order('created_at', { ascending: false }).limit(200),
        admin.from('store_delivery_trips').select('*').order('trip_date', { ascending: false }).limit(100),
        admin.from('store_delivery_zones').select('*').order('zone_name'),
        admin.from('store_coupons').select('*').order('created_at', { ascending: false }),
        admin.from('store_banners').select('*').order('sort_order', { ascending: true }),
        admin.from('store_pages').select('*').order('title'),
        admin.from('product_reviews').select('*').order('created_at', { ascending: false }).limit(200),
        admin.from('store_quotation_requests').select('*').order('created_at', { ascending: false }).limit(200),
        admin.from('item_categories').select('*').eq('is_active', true).order('name'),
        admin.from('brands').select('*').eq('is_active', true).order('name'),
        admin.from('item_units').select('*').eq('is_active', true).order('is_system', { ascending: false }).order('code'),
        admin.from('item_images').select('item_id, file_id, is_primary, sort_order').order('is_primary', { ascending: false }).order('sort_order', { ascending: true }),
      ]);

      if (itemsErr) throw itemsErr;
      if (ordersErr) throw ordersErr;

      const tripMap = new Map((trips || []).map((t) => [t.id, t]));
      const itemNameMap = new Map((items || []).map((i) => [i.id, i.name]));
      const itemImagesMap: Record<string, Array<{ file_id: string; is_primary: boolean; sort_order: number }>> = {};
      for (const img of itemImages || []) {
        const key = String(img.item_id);
        if (!itemImagesMap[key]) itemImagesMap[key] = [];
        itemImagesMap[key].push({
          file_id: String(img.file_id),
          is_primary: Boolean(img.is_primary),
          sort_order: Number(img.sort_order ?? 0),
        });
      }

      const customization = normalizeStoreCustomization(
        (onlineStoreSlot?.config_public || {}) as Record<string, unknown>
      );

      const mappedOrders = (orders || []).map((o) => {
        const rec = o as Record<string, unknown>;
        const { store_order_lines, ...rest } = rec;
        return {
          ...rest,
          lines: store_order_lines || [],
          delivery_trip: rest.delivery_trip_id ? tripMap.get(String(rest.delivery_trip_id)) || null : null,
        };
      });

      const mappedReviews = (reviews || []).map((r) => ({
        ...r,
        item_name: itemNameMap.get(r.item_id) || 'Product',
      }));

      res.json({
        items: items || [],
        orders: mappedOrders,
        trips: trips || [],
        zones: zones || [],
        coupons: coupons || [],
        banners: banners || [],
        pages: pages || [],
        reviews: mappedReviews,
        quotations: quotations || [],
        categories: categories || [],
        brands: brands || [],
        units: units || [],
        itemImagesMap,
        customization,
        razorpayConfigured: Boolean((razorpaySlot as { enabled?: boolean; has_secret?: boolean } | null)?.enabled && (razorpaySlot as { enabled?: boolean; has_secret?: boolean } | null)?.has_secret),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to load store admin overview.',
      });
    }
  }));

  // Create new Goods or Service item directly from Store Admin & publish online
  app.post('/api/store-admin/items', ...guard, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    if (!['owner', 'manager', 'storekeeper'].includes(req.staffUser!.role)) {
      res.status(403).json({ error: 'Only Owner, Manager, or Storekeeper can add online items.' });
      return;
    }

    const createOnlineItemSchema = z.object({
      name: z.string().trim().min(1).max(160),
      item_type: z.enum(['goods', 'service']).default('goods'),
      product_line: z.string().trim().optional().default('tiles_slabs'),
      category_id: UUID_SCHEMA.nullable().optional(),
      brand_id: UUID_SCHEMA.nullable().optional(),
      base_unit_id: UUID_SCHEMA,
      sku: z.string().trim().max(64).nullable().optional(),
      selling_price: z.number().min(0),
      mrp: z.number().min(0).nullable().optional(),
      gst_rate: z.number().min(0).max(28).default(18),
      hsn_code: z.string().trim().max(32).nullable().optional(),
      tax_inclusive: z.boolean().default(true),
      opening_stock: z.number().min(0).default(0),
      image_file_ids: z.array(UUID_SCHEMA).max(8).default([]),
      video_url: z.string().trim().max(500).nullable().optional(),
      description: z.string().trim().max(4000).nullable().optional(),
      service_specs: z
        .object({
          service_category: z.string().trim().default('Other Service'),
          billing_basis: z.string().trim().default('Per Job / Visit'),
          est_duration: z.string().trim().default(''),
          service_area: z.string().trim().default(''),
          scope_deliverables: z.string().trim().default(''),
          sac_code: z.string().trim().default(''),
          service_terms: z.string().trim().default(''),
        })
        .optional(),
      sqft_per_box: z.number().positive().nullable().optional(),
      is_published_online: z.boolean().default(true),
      online_price: z.number().min(0).nullable().optional(),
      online_slug: z.string().trim().max(120).nullable().optional(),
      online_description: z.string().trim().max(4000).nullable().optional(),
    });

    const parsed = createOnlineItemSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid online item payload.' });
      return;
    }

    const input = parsed.data;
    const isService = input.item_type === 'service';
    const effectiveLine: ProductLineKey = isService
      ? 'other_general'
      : isValidProductLine(input.product_line)
        ? input.product_line
        : 'other_general';

    const packMeta: Record<string, unknown> = {};
    let effectiveHsn = input.hsn_code || null;

    if (isService) {
      const mergedSrv = {
        ...createEmptyServiceSpecs({ sacCode: input.hsn_code || '' }),
        ...(input.service_specs || {}),
      };
      const checkSrv = validateServiceSpecs(mergedSrv);
      if (!checkSrv.valid) {
        res.status(400).json({ error: Object.values(checkSrv.errors)[0] || 'Invalid service specs.' });
        return;
      }
      packMeta.service_specs = checkSrv.cleaned;
      if (checkSrv.cleaned.sac_code) {
        packMeta.sac_code = checkSrv.cleaned.sac_code;
        if (!effectiveHsn) effectiveHsn = checkSrv.cleaned.sac_code;
      }
    } else if (input.sqft_per_box) {
      packMeta.sqft_per_box = String(input.sqft_per_box);
    }

    try {
      const userClient = createUserScopedClient(req.headers.authorization!);
      const { data: rpcData, error: rpcErr } = await userClient.rpc('save_item', {
        p_id: null,
        p_name: input.name,
        p_sku: input.sku || null,
        p_barcode: null,
        p_category_id: input.category_id || null,
        p_brand_id: input.brand_id || null,
        p_base_unit_id: input.base_unit_id,
        p_selling_price: input.selling_price,
        p_mrp: input.mrp ?? null,
        p_purchase_price: null,
        p_gst_rate: input.gst_rate,
        p_hsn_code: effectiveHsn,
        p_tax_inclusive: input.tax_inclusive,
        p_low_stock_alert: 0,
        p_allow_negative_stock: isService,
        p_opening_stock: isService ? 0 : input.opening_stock,
        p_opening_unit_id: isService ? null : input.base_unit_id,
        p_pack_metadata: packMeta,
        p_notes: null,
        p_conversions: [],
        p_images: input.image_file_ids.map((fid, idx) => ({
          file_id: fid,
          sort_order: idx,
          is_primary: idx === 0,
        })),
        p_expected_version: null,
        p_item_type: input.item_type,
        p_product_line: effectiveLine,
        p_supplier_id: null,
        p_country_of_origin: isService ? null : 'India',
        p_warranty_months: null,
        p_video_url: input.video_url || null,
        p_description: input.description || input.online_description || null,
        p_specs: null,
      });

      if (rpcErr || !rpcData?.id) {
        res.status(400).json({ error: rpcErr?.message || 'Unable to create item.' });
        return;
      }

      const itemId = String(rpcData.id);
      const slug = input.online_slug?.trim()
        ? slugifyText(input.online_slug)
        : input.is_published_online
          ? `${slugifyText(input.name)}-${itemId.slice(0, 6)}`
          : null;

      const admin = req.supabaseAdmin!;
      const { data: updated, error: updErr } = await admin
        .from('items')
        .update({
          is_published_online: input.is_published_online,
          online_price: input.online_price ?? null,
          online_slug: slug,
          online_description: input.online_description || input.description || null,
        })
        .eq('id', itemId)
        .select('id, name, is_published_online, online_price, online_slug, online_description')
        .single();

      if (updErr) {
        res.status(400).json({ error: updErr.message });
        return;
      }

      await writeAudit(req.staffUser!.id, req.staffUser!.email, 'store.item_created', 'item', itemId, {
        name: input.name,
        item_type: input.item_type,
        is_published_online: input.is_published_online,
      });

      res.status(201).json({ item: updated });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to create online store item.',
      });
    }
  }));

  // Publish / Unpublish Item + Online Price, Slug, Description, Category & Gallery Images
  app.patch('/api/store-admin/items/:id', ...guard, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    if (!['owner', 'manager', 'storekeeper'].includes(req.staffUser!.role)) {
      res.status(403).json({ error: 'Only Owner, Manager, or Storekeeper can update online listings.' });
      return;
    }
    const parsedId = UUID_SCHEMA.safeParse(req.params.id);
    if (!parsedId.success) {
      res.status(400).json({ error: 'Valid item ID required.' });
      return;
    }

    const isPublished = Boolean(req.body?.is_published_online);
    const rawPrice = req.body?.online_price;
    const onlinePrice =
      rawPrice === null || rawPrice === '' || rawPrice === undefined ? null : Number(rawPrice);
    if (onlinePrice !== null && (!Number.isFinite(onlinePrice) || onlinePrice < 0)) {
      res.status(400).json({ error: 'Online price must be a non-negative number.' });
      return;
    }

    const admin = req.supabaseAdmin!;
    const { data: existingItem } = await admin
      .from('items')
      .select('id, name, category_id, product_line, primary_image_file_id')
      .eq('id', parsedId.data)
      .maybeSingle();
    if (!existingItem) {
      res.status(404).json({ error: 'Item not found.' });
      return;
    }

    const rawSlug = typeof req.body?.online_slug === 'string' ? req.body.online_slug.trim() : '';
    const onlineSlug = rawSlug
      ? slugifyText(rawSlug)
      : isPublished
        ? `${slugifyText(existingItem.name)}-${parsedId.data.slice(0, 6)}`
        : null;
    const onlineDescription =
      typeof req.body?.online_description === 'string'
        ? req.body.online_description.trim() || null
        : null;

    const updateFields: Record<string, unknown> = {
      is_published_online: isPublished,
      online_price: onlinePrice,
      online_slug: onlineSlug,
      online_description: onlineDescription,
    };

    if (req.body?.category_id !== undefined) {
      if (req.body.category_id === null || req.body.category_id === '') {
        updateFields.category_id = null;
      } else {
        const parsedCat = UUID_SCHEMA.safeParse(req.body.category_id);
        if (!parsedCat.success) {
          res.status(400).json({ error: 'Valid category ID is required.' });
          return;
        }
        updateFields.category_id = parsedCat.data;
      }
    }

    if (req.body?.product_line !== undefined) {
      const pl = String(req.body.product_line || '');
      if (!isValidProductLine(pl)) {
        res.status(400).json({ error: 'Invalid product line.' });
        return;
      }
      updateFields.product_line = pl;
    }

    if (Array.isArray(req.body?.image_file_ids)) {
      const validIds: string[] = [];
      const seen = new Set<string>();
      for (const rawFid of req.body.image_file_ids.slice(0, 8)) {
        const p = UUID_SCHEMA.safeParse(rawFid);
        if (p.success && !seen.has(p.data)) {
          seen.add(p.data);
          validIds.push(p.data);
        }
      }

      // Reconcile item_images rows cleanly
      await admin.from('item_images').delete().eq('item_id', parsedId.data);
      if (validIds.length > 0) {
        const { error: imgInsErr } = await admin.from('item_images').insert(
          validIds.map((fid, idx) => ({
            item_id: parsedId.data,
            file_id: fid,
            sort_order: idx,
            is_primary: idx === 0,
          }))
        );
        if (imgInsErr) {
          res.status(400).json({ error: imgInsErr.message });
          return;
        }
      }
      updateFields.primary_image_file_id = validIds[0] || null;
    }

    const { data, error } = await admin
      .from('items')
      .update(updateFields)
      .eq('id', parsedId.data)
      .select('id, is_published_online, online_price, online_slug, online_description, category_id, product_line, primary_image_file_id')
      .single();

    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }

    await writeAudit(req.staffUser!.id, req.staffUser!.email, 'store.item_updated', 'item', parsedId.data, {
      is_published_online: isPublished,
      online_price: onlinePrice,
      online_slug: onlineSlug,
      category_id: updateFields.category_id ?? existingItem.category_id,
    });

    res.json({ item: data });
  }));

  // Order Status Update (reserves on confirm, deducts on delivery/pickup, releases on cancel) & Trip Assignment
  app.patch('/api/store-admin/orders/:id', ...guard, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    if (!['owner', 'manager', 'storekeeper', 'cashier'].includes(req.staffUser!.role)) {
      res.status(403).json({ error: 'Insufficient permission to update store orders.' });
      return;
    }
    const parsedId = UUID_SCHEMA.safeParse(req.params.id);
    if (!parsedId.success) {
      res.status(400).json({ error: 'Valid order ID required.' });
      return;
    }

    const admin = req.supabaseAdmin!;
    try {
      const targetStatusRaw = req.body?.status;
      if (
        targetStatusRaw !== undefined &&
        !VALID_ORDER_STATUSES.includes(targetStatusRaw as StoreOrderStatus)
      ) {
        res.status(400).json({ error: 'Invalid target order status.' });
        return;
      }
      const targetStatus = targetStatusRaw as StoreOrderStatus | undefined;
      const deliveryTripId =
        req.body?.delivery_trip_id === null || req.body?.delivery_trip_id === ''
          ? null
          : req.body?.delivery_trip_id;
      const internalNotes =
        typeof req.body?.internal_notes === 'string' ? req.body.internal_notes.trim().slice(0, 1000) || null : undefined;

      if (deliveryTripId !== undefined && deliveryTripId !== null && !UUID_SCHEMA.safeParse(deliveryTripId).success) {
        res.status(400).json({ error: 'Invalid delivery trip ID.' });
        return;
      }

      const { data: currentOrder } = await admin
        .from('store_orders')
        .select('id, status, fulfillment_type')
        .eq('id', parsedId.data)
        .maybeSingle();

      if (!currentOrder) {
        res.status(404).json({ error: 'Store order not found.' });
        return;
      }

      if (targetStatus) {
        const curStatus = currentOrder.status as StoreOrderStatus;
        const fulfillmentType =
          currentOrder.fulfillment_type === 'pickup' ? 'pickup' : 'delivery';
        if (!isValidOrderTransition(curStatus, targetStatus, fulfillmentType)) {
          const allowed = getAllowedNextOrderStatuses(curStatus, fulfillmentType);
          res.status(400).json({
            error:
              allowed.length === 0
                ? `Order is already ${curStatus} and cannot change status.`
                : `Invalid sequential transition from "${curStatus}" to "${targetStatus}". Allowed next step(s): ${allowed.join(', ')}.`,
          });
          return;
        }
      }

      let orderRow: Record<string, unknown> | null = null;
      if (targetStatus) {
        const { data: transitioned, error: rpcErr } = await admin.rpc('store_transition_order_stock', {
          p_order_id: parsedId.data,
          p_target_status: targetStatus,
        });
        if (rpcErr) {
          res.status(400).json({ error: rpcErr.message });
          return;
        }
        orderRow = transitioned as Record<string, unknown>;
      }

      const patch: Record<string, unknown> = {};
      if (deliveryTripId !== undefined) patch.delivery_trip_id = deliveryTripId;
      if (internalNotes !== undefined) patch.internal_notes = internalNotes;
      if (typeof req.body?.payment_status === 'string' && ['unpaid', 'pending', 'paid', 'failed', 'refunded'].includes(req.body.payment_status)) {
        patch.payment_status = req.body.payment_status;
      }

      if (Object.keys(patch).length > 0) {
        const { data: patched, error: patchErr } = await admin
          .from('store_orders')
          .update(patch)
          .eq('id', parsedId.data)
          .select('*')
          .single();
        if (patchErr) {
          res.status(400).json({ error: patchErr.message });
          return;
        }
        orderRow = patched as Record<string, unknown>;
      }

      if (!orderRow) {
        const { data: fetched } = await admin.from('store_orders').select('*').eq('id', parsedId.data).maybeSingle();
        orderRow = fetched as Record<string, unknown> | null;
      }

      if (targetStatus && orderRow) {
        await notifyCustomerOnOrderStatus(
          req,
          {
            order_number: String(orderRow.order_number),
            customer_email: String(orderRow.customer_email || ''),
            grand_total: Number(orderRow.grand_total || 0),
          },
          targetStatus
        );
      }

      await writeAudit(req.staffUser!.id, req.staffUser!.email, 'store.order_updated', 'store_order', parsedId.data, {
        status: targetStatus || null,
        delivery_trip_id: deliveryTripId ?? null,
      });

      res.json({ order: orderRow });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Order update failed.' });
    }
  }));

  // Delivery Trips CRUD
  app.post('/api/store-admin/trips', ...guard, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    if (!['owner', 'manager', 'storekeeper'].includes(req.staffUser!.role)) {
      res.status(403).json({ error: 'Only Owner, Manager, or Storekeeper can create delivery trips.' });
      return;
    }
    const parsed = tripSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid trip payload.' });
      return;
    }
    const { data, error } = await req.supabaseAdmin!
      .from('store_delivery_trips')
      .insert({
        trip_number: generateTripNumber(),
        ...parsed.data,
        created_by: req.staffUser!.id,
      })
      .select('*')
      .single();
    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }
    res.status(201).json({ trip: data });
  }));

  app.patch('/api/store-admin/trips/:id', ...guard, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    if (!['owner', 'manager', 'storekeeper', 'cashier'].includes(req.staffUser!.role)) {
      res.status(403).json({ error: 'Insufficient permission to update delivery trips.' });
      return;
    }
    const parsedId = UUID_SCHEMA.safeParse(req.params.id);
    if (!parsedId.success) {
      res.status(400).json({ error: 'Valid trip ID required.' });
      return;
    }
    const status = String(req.body?.status || '');
    if (!['planned', 'dispatched', 'completed', 'cancelled'].includes(status)) {
      res.status(400).json({ error: 'Invalid trip status.' });
      return;
    }
    const { data, error } = await req.supabaseAdmin!
      .from('store_delivery_trips')
      .update({ status })
      .eq('id', parsedId.data)
      .select('*')
      .single();
    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }
    res.json({ trip: data });
  }));

  // Delivery Zones CRUD
  app.post('/api/store-admin/zones', ...guard, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    if (!['owner', 'manager', 'storekeeper'].includes(req.staffUser!.role)) {
      res.status(403).json({ error: 'Only Owner, Manager, or Storekeeper can manage delivery zones.' });
      return;
    }
    const parsed = zoneSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid zone data.' });
      return;
    }
    const { data, error } = await req.supabaseAdmin!
      .from('store_delivery_zones')
      .insert(parsed.data)
      .select('*')
      .single();
    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }
    res.status(201).json({ zone: data });
  }));

  app.patch('/api/store-admin/zones/:id', ...guard, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    if (!['owner', 'manager', 'storekeeper'].includes(req.staffUser!.role)) {
      res.status(403).json({ error: 'Only Owner, Manager, or Storekeeper can manage delivery zones.' });
      return;
    }
    const parsedId = UUID_SCHEMA.safeParse(req.params.id);
    const parsed = zoneSchema.partial().safeParse(req.body);
    if (!parsedId.success || !parsed.success) {
      res.status(400).json({ error: 'Invalid zone update payload.' });
      return;
    }
    const { data, error } = await req.supabaseAdmin!
      .from('store_delivery_zones')
      .update(parsed.data)
      .eq('id', parsedId.data)
      .select('*')
      .single();
    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }
    res.json({ zone: data });
  }));

  app.delete('/api/store-admin/zones/:id', ...guard, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    if (!['owner', 'manager', 'storekeeper'].includes(req.staffUser!.role)) {
      res.status(403).json({ error: 'Only Owner, Manager, or Storekeeper can delete delivery zones.' });
      return;
    }
    const parsedId = UUID_SCHEMA.safeParse(req.params.id);
    if (!parsedId.success) {
      res.status(400).json({ error: 'Valid zone ID required.' });
      return;
    }
    await req.supabaseAdmin!.from('store_delivery_zones').delete().eq('id', parsedId.data);
    res.json({ ok: true });
  }));

  // Coupons CRUD
  app.post('/api/store-admin/coupons', ...guard, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    if (!['owner', 'manager'].includes(req.staffUser!.role)) {
      res.status(403).json({ error: 'Only Owner or Manager can create coupons.' });
      return;
    }
    const parsed = couponSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid coupon data.' });
      return;
    }
    const { data, error } = await req.supabaseAdmin!
      .from('store_coupons')
      .insert({ ...parsed.data, code: parsed.data.code.toUpperCase() })
      .select('*')
      .single();
    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }
    res.status(201).json({ coupon: data });
  }));

  app.patch('/api/store-admin/coupons/:id', ...guard, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    if (!['owner', 'manager'].includes(req.staffUser!.role)) {
      res.status(403).json({ error: 'Only Owner or Manager can update coupons.' });
      return;
    }
    const parsedId = UUID_SCHEMA.safeParse(req.params.id);
    const couponPatchSchema = z.object({
      code: z.string().trim().min(2).max(40).optional(),
      description: z.string().trim().max(200).nullable().optional(),
      discount_type: z.enum(['pct', 'flat']).optional(),
      discount_value: z.number().finite().positive().optional(),
      min_order_amount: z.number().finite().min(0).optional(),
      max_discount: z.number().finite().min(0).nullable().optional(),
      valid_until: z
        .string()
        .trim()
        .nullable()
        .optional()
        .transform((v) => (v === undefined ? undefined : v && v.length > 0 ? v : null)),
      usage_limit: z.number().int().positive().nullable().optional(),
      is_active: z.boolean().optional(),
    });
    const parsed = couponPatchSchema.safeParse(req.body);
    if (!parsedId.success || !parsed.success) {
      res.status(400).json({ error: parsed.success ? 'Valid coupon ID required.' : parsed.error.issues[0]?.message || 'Valid coupon update payload required.' });
      return;
    }
    const { data: existingCoupon } = await req.supabaseAdmin!
      .from('store_coupons')
      .select('id, discount_type, discount_value')
      .eq('id', parsedId.data)
      .maybeSingle();
    if (!existingCoupon) {
      res.status(404).json({ error: 'Coupon not found.' });
      return;
    }
    const nextType = parsed.data.discount_type ?? existingCoupon.discount_type;
    const nextValue = parsed.data.discount_value ?? Number(existingCoupon.discount_value);
    if (nextType === 'pct' && nextValue > 100) {
      res.status(400).json({ error: 'Percentage discount cannot exceed 100%.' });
      return;
    }
    const patch = {
      ...parsed.data,
      ...(parsed.data.code ? { code: parsed.data.code.toUpperCase() } : {}),
    };
    const { data, error } = await req.supabaseAdmin!
      .from('store_coupons')
      .update(patch)
      .eq('id', parsedId.data)
      .select('*')
      .single();
    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }
    res.json({ coupon: data });
  }));

  app.delete('/api/store-admin/coupons/:id', ...guard, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    if (!['owner', 'manager'].includes(req.staffUser!.role)) {
      res.status(403).json({ error: 'Only Owner or Manager can delete coupons.' });
      return;
    }
    const parsedId = UUID_SCHEMA.safeParse(req.params.id);
    if (!parsedId.success) {
      res.status(400).json({ error: 'Valid coupon ID required.' });
      return;
    }
    await req.supabaseAdmin!.from('store_coupons').delete().eq('id', parsedId.data);
    res.json({ ok: true });
  }));

  // Banners CRUD
  app.post('/api/store-admin/banners', ...guard, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    if (!['owner', 'manager', 'storekeeper'].includes(req.staffUser!.role)) {
      res.status(403).json({ error: 'Only Owner, Manager, or Storekeeper can manage banners.' });
      return;
    }
    const parsed = bannerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid banner data.' });
      return;
    }
    const { data, error } = await req.supabaseAdmin!
      .from('store_banners')
      .insert(parsed.data)
      .select('*')
      .single();
    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }
    res.status(201).json({ banner: data });
  }));

  app.patch('/api/store-admin/banners/:id', ...guard, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    if (!['owner', 'manager', 'storekeeper'].includes(req.staffUser!.role)) {
      res.status(403).json({ error: 'Only Owner, Manager, or Storekeeper can manage banners.' });
      return;
    }
    const parsedId = UUID_SCHEMA.safeParse(req.params.id);
    const parsed = bannerSchema.partial().safeParse(req.body);
    if (!parsedId.success || !parsed.success) {
      res.status(400).json({ error: 'Valid banner ID and update payload required.' });
      return;
    }
    const { data, error } = await req.supabaseAdmin!
      .from('store_banners')
      .update(parsed.data)
      .eq('id', parsedId.data)
      .select('*')
      .single();
    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }
    res.json({ banner: data });
  }));

  app.delete('/api/store-admin/banners/:id', ...guard, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    if (!['owner', 'manager', 'storekeeper'].includes(req.staffUser!.role)) {
      res.status(403).json({ error: 'Only Owner, Manager, or Storekeeper can delete banners.' });
      return;
    }
    const parsedId = UUID_SCHEMA.safeParse(req.params.id);
    if (!parsedId.success) {
      res.status(400).json({ error: 'Valid banner ID required.' });
      return;
    }
    await req.supabaseAdmin!.from('store_banners').delete().eq('id', parsedId.data);
    res.json({ ok: true });
  }));

  // Static Pages CRUD
  app.post('/api/store-admin/pages', ...guard, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    if (!['owner', 'manager'].includes(req.staffUser!.role)) {
      res.status(403).json({ error: 'Only Owner or Manager can manage storefront CMS pages.' });
      return;
    }
    const parsed = pageSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid page data.' });
      return;
    }
    const { data, error } = await req.supabaseAdmin!
      .from('store_pages')
      .upsert(
        {
          slug: slugifyText(parsed.data.slug),
          title: parsed.data.title,
          content: parsed.data.content,
          is_published: parsed.data.is_published,
        },
        { onConflict: 'slug' }
      )
      .select('*')
      .single();
    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }
    res.status(201).json({ page: data });
  }));

  app.delete('/api/store-admin/pages/:id', ...guard, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    if (!['owner', 'manager'].includes(req.staffUser!.role)) {
      res.status(403).json({ error: 'Only Owner or Manager can delete storefront CMS pages.' });
      return;
    }
    const parsedId = UUID_SCHEMA.safeParse(req.params.id);
    if (!parsedId.success) {
      res.status(400).json({ error: 'Valid page ID required.' });
      return;
    }
    await req.supabaseAdmin!.from('store_pages').delete().eq('id', parsedId.data);
    res.json({ ok: true });
  }));

  // Review Moderation
  app.patch('/api/store-admin/reviews/:id', ...guard, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    if (!['owner', 'manager'].includes(req.staffUser!.role)) {
      res.status(403).json({ error: 'Only Owner or Manager can moderate product reviews.' });
      return;
    }
    const parsedId = UUID_SCHEMA.safeParse(req.params.id);
    const status = String(req.body?.status || '');
    if (!parsedId.success || !['approved', 'rejected', 'pending'].includes(status)) {
      res.status(400).json({ error: 'Valid review ID and moderation status required.' });
      return;
    }
    const { data, error } = await req.supabaseAdmin!
      .from('product_reviews')
      .update({ status })
      .eq('id', parsedId.data)
      .select('*')
      .single();
    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }
    res.json({ review: data });
  }));

  // Quotation Requests Management
  app.patch('/api/store-admin/quotations/:id', ...guard, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    if (!['owner', 'manager', 'storekeeper', 'cashier', 'accountant'].includes(req.staffUser!.role)) {
      res.status(403).json({ error: 'Insufficient permission to manage quotations.' });
      return;
    }
    const parsedId = UUID_SCHEMA.safeParse(req.params.id);
    const status = String(req.body?.status || '');
    const adminNotes = typeof req.body?.admin_notes === 'string' ? req.body.admin_notes.trim().slice(0, 1000) : null;
    if (!parsedId.success || !['pending', 'reviewed', 'converted', 'rejected'].includes(status)) {
      res.status(400).json({ error: 'Valid quotation ID and valid status required.' });
      return;
    }
    const updatePayload: Record<string, unknown> = { status };
    if (adminNotes !== null) updatePayload.admin_notes = adminNotes;

    const { data, error } = await req.supabaseAdmin!
      .from('store_quotation_requests')
      .update(updatePayload)
      .eq('id', parsedId.data)
      .select('*')
      .single();
    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }
    res.json({ quotation: data });
  }));

  // Storefront Customization (Hero Slider, Announcement Bar, Showcase Category Cards, COD/Pickup)
  const showcaseCategorySchema = z.object({
    id: z.string().trim().min(1).max(64),
    title: z.string().trim().min(1).max(80),
    subtitle: z.string().trim().max(140).default(''),
    product_line: z.string().trim().max(40).default('all'),
    category_id: UUID_SCHEMA.nullable().optional(),
    cta_link: z.string().trim().max(240).nullable().optional(),
    image_file_id: UUID_SCHEMA.nullable().optional(),
    sort_order: z.number().int().min(0).default(0),
    is_active: z.boolean().default(true),
  });

  const customizationSchema = z.object({
    pickup_enabled: z.boolean().optional(),
    cod_enabled: z.boolean().optional(),
    hero_autoplay: z.boolean().optional(),
    hero_interval_ms: z.number().int().min(2500).max(15000).optional(),
    hero_eyebrow: z.string().trim().max(80).optional(),
    announcement_enabled: z.boolean().optional(),
    announcement_text: z.string().trim().max(180).optional(),
    category_section_title: z.string().trim().max(100).optional(),
    category_section_subtitle: z.string().trim().max(200).optional(),
    custom_categories: z.array(showcaseCategorySchema).max(24).optional(),
    category_images: z.record(UUID_SCHEMA, UUID_SCHEMA).optional(),
  });

  app.put('/api/store-admin/customization', ...guard, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    if (!['owner', 'manager', 'storekeeper'].includes(req.staffUser!.role)) {
      res.status(403).json({ error: 'Only Owner, Manager, or Storekeeper can customize the storefront.' });
      return;
    }
    const parsed = customizationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid storefront customization payload.' });
      return;
    }

    const admin = req.supabaseAdmin!;
    const { data: existingSlot } = await admin
      .from('integration_settings')
      .select('enabled, status, config_public')
      .eq('integration_key', 'online_store')
      .maybeSingle();

    const prevPub = ((existingSlot?.config_public || {}) as Record<string, unknown>);
    const input = parsed.data;
    const nextPub: Record<string, unknown> = {
      ...prevPub,
      ...(input.pickup_enabled !== undefined ? { pickup_enabled: input.pickup_enabled } : {}),
      ...(input.cod_enabled !== undefined ? { cod_enabled: input.cod_enabled } : {}),
      ...(input.hero_autoplay !== undefined ? { hero_autoplay: input.hero_autoplay } : {}),
      ...(input.hero_interval_ms !== undefined ? { hero_interval_ms: input.hero_interval_ms } : {}),
      ...(input.hero_eyebrow !== undefined ? { hero_eyebrow: input.hero_eyebrow } : {}),
      ...(input.announcement_enabled !== undefined ? { announcement_enabled: input.announcement_enabled } : {}),
      ...(input.announcement_text !== undefined ? { announcement_text: input.announcement_text } : {}),
      ...(input.category_section_title !== undefined ? { category_section_title: input.category_section_title } : {}),
      ...(input.category_section_subtitle !== undefined ? { category_section_subtitle: input.category_section_subtitle } : {}),
      ...(input.custom_categories !== undefined
        ? {
            custom_categories: input.custom_categories.map((cat, idx) => ({
              ...cat,
              category_id: cat.category_id || null,
              image_file_id: cat.image_file_id || null,
              cta_link: cat.cta_link ? resolveSafeStorePath(cat.cta_link, '/catalogue') : null,
              sort_order: cat.sort_order ?? idx,
            })),
          }
        : {}),
      ...(input.category_images !== undefined ? { category_images: input.category_images } : {}),
    };

    const { error: updErr } = await admin
      .from('integration_settings')
      .upsert(
        {
          integration_key: 'online_store',
          enabled: existingSlot?.enabled ?? true,
          status: existingSlot?.status || 'configured',
          config_public: nextPub,
        },
        { onConflict: 'integration_key' }
      );

    if (updErr) {
      res.status(400).json({ error: updErr.message });
      return;
    }

    await writeAudit(req.staffUser!.id, req.staffUser!.email, 'store.customization_updated', 'integration_settings', null, {
      custom_categories_count: Array.isArray(nextPub.custom_categories) ? nextPub.custom_categories.length : null,
    });

    res.json({ customization: normalizeStoreCustomization(nextPub) });
  }));

  // E-Commerce & ERP Product Categories CRUD (with optional category image stored in online_store config_public)
  const storeCategorySchema = z.object({
    name: z.string().trim().min(1).max(100),
    description: z.string().trim().max(300).nullable().optional(),
    image_file_id: UUID_SCHEMA.nullable().optional(),
  });

  app.post('/api/store-admin/categories', ...guard, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    if (!['owner', 'manager', 'storekeeper'].includes(req.staffUser!.role)) {
      res.status(403).json({ error: 'Only Owner, Manager, or Storekeeper can add product categories.' });
      return;
    }
    const parsed = storeCategorySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid category data.' });
      return;
    }

    const admin = req.supabaseAdmin!;
    const { data: dup } = await admin
      .from('item_categories')
      .select('id, is_active')
      .ilike('name', parsed.data.name)
      .maybeSingle();

    let categoryRow: Record<string, unknown>;
    if (dup && dup.is_active === false) {
      const { data: revived, error: revErr } = await admin
        .from('item_categories')
        .update({
          name: parsed.data.name,
          description: parsed.data.description ?? null,
          is_active: true,
        })
        .eq('id', dup.id)
        .select('*')
        .single();
      if (revErr) {
        res.status(400).json({ error: revErr.message });
        return;
      }
      categoryRow = revived as Record<string, unknown>;
    } else if (dup) {
      res.status(409).json({ error: `Category "${parsed.data.name}" already exists.` });
      return;
    } else {
      const { data: created, error: insErr } = await admin
        .from('item_categories')
        .insert({
          name: parsed.data.name,
          description: parsed.data.description ?? null,
          is_active: true,
          created_by: req.staffUser!.id,
        })
        .select('*')
        .single();
      if (insErr) {
        res.status(400).json({ error: insErr.message });
        return;
      }
      categoryRow = created as Record<string, unknown>;
    }

    if (parsed.data.image_file_id) {
      const { data: slot } = await admin
        .from('integration_settings')
        .select('enabled, status, config_public')
        .eq('integration_key', 'online_store')
        .maybeSingle();
      const prevPub = (slot?.config_public || {}) as Record<string, unknown>;
      const prevImgs =
        prevPub.category_images && typeof prevPub.category_images === 'object'
          ? { ...(prevPub.category_images as Record<string, string>) }
          : {};
      prevImgs[String(categoryRow.id)] = parsed.data.image_file_id;
      await admin.from('integration_settings').upsert(
        {
          integration_key: 'online_store',
          enabled: slot?.enabled ?? true,
          status: slot?.status || 'configured',
          config_public: { ...prevPub, category_images: prevImgs },
        },
        { onConflict: 'integration_key' }
      );
    }

    await writeAudit(req.staffUser!.id, req.staffUser!.email, 'store.category_created', 'item_category', String(categoryRow.id), {
      name: parsed.data.name,
    });
    res.status(201).json({ category: categoryRow });
  }));

  app.patch('/api/store-admin/categories/:id', ...guard, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    if (!['owner', 'manager', 'storekeeper'].includes(req.staffUser!.role)) {
      res.status(403).json({ error: 'Only Owner, Manager, or Storekeeper can edit product categories.' });
      return;
    }
    const parsedId = UUID_SCHEMA.safeParse(req.params.id);
    const parsed = storeCategorySchema.partial().safeParse(req.body);
    if (!parsedId.success || !parsed.success) {
      res.status(400).json({ error: 'Valid category ID and payload required.' });
      return;
    }

    const admin = req.supabaseAdmin!;
    const patch: Record<string, unknown> = {};
    if (parsed.data.name !== undefined) patch.name = parsed.data.name;
    if (parsed.data.description !== undefined) patch.description = parsed.data.description;

    let categoryRow: Record<string, unknown> | null = null;
    if (Object.keys(patch).length > 0) {
      const { data, error } = await admin
        .from('item_categories')
        .update(patch)
        .eq('id', parsedId.data)
        .select('*')
        .single();
      if (error) {
        res.status(400).json({ error: error.message });
        return;
      }
      categoryRow = data as Record<string, unknown>;
    } else {
      const { data } = await admin.from('item_categories').select('*').eq('id', parsedId.data).maybeSingle();
      categoryRow = data as Record<string, unknown> | null;
    }

    if (!categoryRow) {
      res.status(404).json({ error: 'Category not found.' });
      return;
    }

    if (parsed.data.image_file_id !== undefined) {
      const { data: slot } = await admin
        .from('integration_settings')
        .select('enabled, status, config_public')
        .eq('integration_key', 'online_store')
        .maybeSingle();
      const prevPub = (slot?.config_public || {}) as Record<string, unknown>;
      const prevImgs =
        prevPub.category_images && typeof prevPub.category_images === 'object'
          ? { ...(prevPub.category_images as Record<string, string>) }
          : {};
      if (parsed.data.image_file_id) {
        prevImgs[parsedId.data] = parsed.data.image_file_id;
      } else {
        delete prevImgs[parsedId.data];
      }
      await admin.from('integration_settings').upsert(
        {
          integration_key: 'online_store',
          enabled: slot?.enabled ?? true,
          status: slot?.status || 'configured',
          config_public: { ...prevPub, category_images: prevImgs },
        },
        { onConflict: 'integration_key' }
      );
    }

    res.json({ category: categoryRow });
  }));

  app.delete('/api/store-admin/categories/:id', ...guard, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    if (!['owner', 'manager', 'storekeeper'].includes(req.staffUser!.role)) {
      res.status(403).json({ error: 'Only Owner, Manager, or Storekeeper can delete product categories.' });
      return;
    }
    const parsedId = UUID_SCHEMA.safeParse(req.params.id);
    if (!parsedId.success) {
      res.status(400).json({ error: 'Valid category ID required.' });
      return;
    }

    const admin = req.supabaseAdmin!;
    const { data: inUse } = await admin
      .from('items')
      .select('id')
      .eq('category_id', parsedId.data)
      .limit(1);

    if (inUse && inUse.length > 0) {
      // Soft-deactivate so existing item historical references stay valid
      await admin.from('item_categories').update({ is_active: false }).eq('id', parsedId.data);
    } else {
      await admin.from('item_categories').delete().eq('id', parsedId.data);
    }

    const { data: slot } = await admin
      .from('integration_settings')
      .select('enabled, status, config_public')
      .eq('integration_key', 'online_store')
      .maybeSingle();
    if (slot?.config_public && typeof slot.config_public === 'object') {
      const prevPub = slot.config_public as Record<string, unknown>;
      if (prevPub.category_images && typeof prevPub.category_images === 'object') {
        const nextImgs = { ...(prevPub.category_images as Record<string, string>) };
        delete nextImgs[parsedId.data];
        await admin
          .from('integration_settings')
          .update({ config_public: { ...prevPub, category_images: nextImgs } })
          .eq('integration_key', 'online_store');
      }
    }

    await writeAudit(req.staffUser!.id, req.staffUser!.email, 'store.category_deleted', 'item_category', parsedId.data, {});
    res.json({ ok: true });
  }));

  // Dispatch Back-in-Stock email alerts for newly replenished published SKUs
  app.post('/api/store-admin/stock-alerts/dispatch', ...guard, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    if (!['owner', 'manager', 'storekeeper'].includes(req.staffUser!.role)) {
      res.status(403).json({ error: 'Insufficient permission to dispatch stock alerts.' });
      return;
    }
    const rawItemIds = Array.isArray(req.body?.itemIds)
      ? (req.body.itemIds as unknown[]).map((id) => String(id).trim()).filter((id) => UUID_SCHEMA.safeParse(id).success)
      : [];

    const admin = req.supabaseAdmin!;
    let alertsQuery = admin
      .from('store_stock_alerts')
      .select('id, customer_id, customer_email, item_id, variant_id')
      .eq('status', 'active')
      .limit(200);

    if (rawItemIds.length > 0) {
      alertsQuery = alertsQuery.in('item_id', rawItemIds);
    }

    const { data: activeAlerts, error: alertErr } = await alertsQuery;
    if (alertErr) {
      res.status(400).json({ error: alertErr.message });
      return;
    }
    if (!activeAlerts || activeAlerts.length === 0) {
      res.json({ checked: 0, notified: 0 });
      return;
    }

    const alertItemIds = Array.from(new Set(activeAlerts.map((a) => String(a.item_id))));
    const { data: pubItems } = await admin
      .from('published_store_items_view')
      .select('id, name, in_stock, available_qty, variants')
      .in('id', alertItemIds);

    const itemMap = new Map(
      (pubItems || []).map((p) => [
        String(p.id),
        p as {
          id: string;
          name: string;
          in_stock: boolean;
          available_qty: number;
          variants?: Array<{ id: string; variant_name: string; available_qty: number }>;
        },
      ])
    );

    const emailEnabled = await isModuleEnabledServer('email_notifications');
    let notifiedCount = 0;

    for (const alert of activeAlerts) {
      const pub = itemMap.get(String(alert.item_id));
      if (!pub || !pub.in_stock) continue;
      let matchedVariantName: string | null = null;
      if (alert.variant_id) {
        const foundVar = (pub.variants || []).find((v) => v.id === alert.variant_id);
        if (!foundVar || Number(foundVar.available_qty || 0) <= 0) continue;
        matchedVariantName = foundVar.variant_name;
      }

      if (emailEnabled && alert.customer_email) {
        const title = matchedVariantName
          ? `${pub.name} (${matchedVariantName}) is Back in Stock`
          : `${pub.name} is Back in Stock`;
        const text = `Good news! "${pub.name}"${matchedVariantName ? ` (${matchedVariantName})` : ''} has been replenished at our showroom and is ready to order online.`;
        const mailResult = await sendSmtpOrWebhookEmail(admin, {
          to: alert.customer_email,
          subject: title,
          text,
          entityType: 'store_stock_alert',
          entityId: String(alert.id),
        });
        await admin.from('message_logs').insert({
          channel: 'email',
          recipient: alert.customer_email,
          template_key: 'store_back_in_stock',
          rendered_body: text,
          status: mailResult.status,
          error_message: mailResult.errorMessage,
          entity_type: 'store_stock_alert',
          entity_id: String(alert.id),
          sent_by: req.staffUser!.id,
        });
      }

      await admin
        .from('store_stock_alerts')
        .update({ status: 'notified', notified_at: new Date().toISOString() })
        .eq('id', alert.id);
      notifiedCount += 1;
    }

    res.json({ checked: activeAlerts.length, notified: notifiedCount });
  }));
}

