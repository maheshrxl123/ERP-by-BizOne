-- ============================================================================
-- DecorBiz: Sequential E-Commerce Order Workflow + Demo Function Cleanup
-- Workflow sequence:
--   pending (Order Placed) -> confirmed / cancelled
--   confirmed -> packing (Packed) / cancelled
--   packing -> out_for_delivery (delivery) | ready_for_pickup (pickup) / cancelled
--   out_for_delivery -> delivered (Completed) / cancelled
--   ready_for_pickup -> picked_up (Completed) / cancelled
-- ============================================================================

-- 1. Add stage timestamps to store_orders for sequential order tracking
ALTER TABLE public.store_orders
  ADD COLUMN IF NOT EXISTS packed_at timestamptz,
  ADD COLUMN IF NOT EXISTS dispatched_at timestamptz;

-- Backfill timestamps sensibly on existing historical orders
UPDATE public.store_orders
SET
  confirmed_at = COALESCE(confirmed_at, created_at)
WHERE status IN ('confirmed', 'packing', 'out_for_delivery', 'ready_for_pickup', 'delivered', 'picked_up')
  AND confirmed_at IS NULL;

UPDATE public.store_orders
SET
  packed_at = COALESCE(packed_at, confirmed_at, created_at)
WHERE status IN ('packing', 'out_for_delivery', 'ready_for_pickup', 'delivered', 'picked_up')
  AND packed_at IS NULL;

UPDATE public.store_orders
SET
  dispatched_at = COALESCE(dispatched_at, packed_at, confirmed_at, created_at)
WHERE status IN ('out_for_delivery', 'ready_for_pickup', 'delivered', 'picked_up')
  AND dispatched_at IS NULL;

-- 2. Enforce sequential order state transitions + stage timestamps inside store_transition_order_stock
CREATE OR REPLACE FUNCTION public.store_transition_order_stock(
  p_order_id uuid,
  p_target_status text
)
RETURNS public.store_orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.store_orders;
  v_line record;
  v_item public.items;
  v_sb public.stock_balances;
  v_var public.item_variants;
  v_available numeric(15,3);
  v_next_stock_state text;
  v_allowed boolean := false;
BEGIN
  IF COALESCE(current_setting('role', true), '') <> 'service_role'
     AND NOT public.has_any_role(ARRAY['owner', 'manager', 'storekeeper', 'cashier']) THEN
    RAISE EXCEPTION 'Only Storefront server or authorized staff can transition store order stock.';
  END IF;

  IF p_target_status NOT IN (
    'pending', 'confirmed', 'packing', 'out_for_delivery',
    'ready_for_pickup', 'delivered', 'picked_up', 'cancelled'
  ) THEN
    RAISE EXCEPTION 'Invalid target store order status: %.', p_target_status;
  END IF;

  SELECT * INTO v_order
  FROM public.store_orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Store order not found.';
  END IF;

  -- Idempotent no-op if already in target status
  IF v_order.status = p_target_status THEN
    RETURN v_order;
  END IF;

  -- Enforce sequential order workflow aligned with fulfillment_type
  IF v_order.status IN ('delivered', 'picked_up', 'cancelled') THEN
    RAISE EXCEPTION 'Order % is already % and cannot change status.', v_order.order_number, v_order.status;
  ELSIF v_order.status = 'pending' AND p_target_status IN ('confirmed', 'cancelled') THEN
    v_allowed := true;
  ELSIF v_order.status = 'confirmed' AND p_target_status IN ('packing', 'cancelled') THEN
    v_allowed := true;
  ELSIF v_order.status = 'packing' AND (
    p_target_status = 'cancelled'
    OR (v_order.fulfillment_type = 'pickup' AND p_target_status = 'ready_for_pickup')
    OR (v_order.fulfillment_type <> 'pickup' AND p_target_status = 'out_for_delivery')
  ) THEN
    v_allowed := true;
  ELSIF v_order.status = 'out_for_delivery' AND p_target_status IN ('delivered', 'cancelled') THEN
    v_allowed := true;
  ELSIF v_order.status = 'ready_for_pickup' AND p_target_status IN ('picked_up', 'cancelled') THEN
    v_allowed := true;
  END IF;

  IF NOT v_allowed THEN
    RAISE EXCEPTION 'Invalid sequential order transition from "%" to "%" for % order %.',
      v_order.status, p_target_status, v_order.fulfillment_type, v_order.order_number;
  END IF;

  v_next_stock_state := v_order.stock_state;

  -- A. Moving to active reservation state (confirmed / packing / dispatch / ready)
  IF p_target_status IN ('confirmed', 'packing', 'out_for_delivery', 'ready_for_pickup') THEN
    IF v_order.stock_state IN ('none', 'released') THEN
      FOR v_line IN SELECT * FROM public.store_order_lines WHERE order_id = v_order.id
      LOOP
        SELECT * INTO v_item FROM public.items WHERE id = v_line.item_id FOR UPDATE;
        IF COALESCE(v_item.item_type, 'goods') <> 'goods' THEN
          CONTINUE;
        END IF;

        INSERT INTO public.stock_balances (item_id, qty_on_hand, reserved_qty)
        VALUES (v_line.item_id, 0, 0)
        ON CONFLICT (item_id) DO NOTHING;

        SELECT * INTO v_sb FROM public.stock_balances WHERE item_id = v_line.item_id FOR UPDATE;
        v_available := round(COALESCE(v_sb.qty_on_hand, 0) - COALESCE(v_sb.reserved_qty, 0), 3);
        IF NOT COALESCE(v_item.allow_negative_stock, false) AND v_available < v_line.base_qty THEN
          RAISE EXCEPTION 'Insufficient available stock to reserve "%". Available: %, Needed: %.',
            v_item.name, v_available, v_line.base_qty;
        END IF;

        UPDATE public.stock_balances
        SET reserved_qty = round(COALESCE(reserved_qty, 0) + v_line.base_qty, 3), updated_at = now()
        WHERE item_id = v_line.item_id;

        IF v_line.variant_id IS NOT NULL THEN
          SELECT * INTO v_var FROM public.item_variants WHERE id = v_line.variant_id FOR UPDATE;
          IF FOUND THEN
            v_available := round(COALESCE(v_var.qty_on_hand, 0) - COALESCE(v_var.reserved_qty, 0), 3);
            IF NOT COALESCE(v_item.allow_negative_stock, false) AND v_available < v_line.base_qty THEN
              RAISE EXCEPTION 'Insufficient available variant stock to reserve "%". Available: %, Needed: %.',
                v_var.variant_name, v_available, v_line.base_qty;
            END IF;
            UPDATE public.item_variants
            SET reserved_qty = round(COALESCE(reserved_qty, 0) + v_line.base_qty, 3), updated_at = now()
            WHERE id = v_line.variant_id;
          END IF;
        END IF;
      END LOOP;
      v_next_stock_state := 'reserved';
    END IF;

  -- B. Moving to final delivery / pickup -> release reservation & deduct physical stock via ledger
  ELSIF p_target_status IN ('delivered', 'picked_up') THEN
    IF v_order.stock_state <> 'deducted' THEN
      FOR v_line IN SELECT * FROM public.store_order_lines WHERE order_id = v_order.id
      LOOP
        SELECT * INTO v_item FROM public.items WHERE id = v_line.item_id FOR UPDATE;
        IF COALESCE(v_item.item_type, 'goods') <> 'goods' THEN
          CONTINUE;
        END IF;

        INSERT INTO public.stock_balances (item_id, qty_on_hand, reserved_qty)
        VALUES (v_line.item_id, 0, 0)
        ON CONFLICT (item_id) DO NOTHING;

        SELECT * INTO v_sb FROM public.stock_balances WHERE item_id = v_line.item_id FOR UPDATE;
        IF v_order.stock_state IN ('none', 'released') THEN
          v_available := round(COALESCE(v_sb.qty_on_hand, 0) - COALESCE(v_sb.reserved_qty, 0), 3);
          IF NOT COALESCE(v_item.allow_negative_stock, false) AND v_available < v_line.base_qty THEN
            RAISE EXCEPTION 'Insufficient unreserved stock to fulfill "%". Available: %, Needed: %.',
              v_item.name, v_available, v_line.base_qty;
          END IF;
        ELSE
          UPDATE public.stock_balances
          SET reserved_qty = GREATEST(0, round(COALESCE(reserved_qty, 0) - v_line.base_qty, 3)), updated_at = now()
          WHERE item_id = v_line.item_id;

          IF v_line.variant_id IS NOT NULL THEN
            UPDATE public.item_variants
            SET reserved_qty = GREATEST(0, round(COALESCE(reserved_qty, 0) - v_line.base_qty, 3)), updated_at = now()
            WHERE id = v_line.variant_id;
          END IF;
        END IF;

        INSERT INTO public.stock_ledger (
          item_id, variant_id, movement_type, movement_date,
          entered_qty, entered_unit_id, conversion_factor, signed_base_qty,
          unit_cost, reason, reference_no, source_table, source_id, created_by
        )
        VALUES (
          v_line.item_id, v_line.variant_id, 'sale', CURRENT_DATE,
          v_line.base_qty, v_item.base_unit_id, 1, -v_line.base_qty,
          v_item.purchase_price,
          'Online Store Order ' || v_order.order_number,
          v_order.order_number,
          'store_orders',
          v_order.id,
          auth.uid()
        );
      END LOOP;
      v_next_stock_state := 'deducted';
    END IF;

  -- C. Cancelled -> release reservation (or reverse physical deduction if already deducted)
  ELSIF p_target_status = 'cancelled' THEN
    IF v_order.stock_state = 'reserved' THEN
      FOR v_line IN SELECT * FROM public.store_order_lines WHERE order_id = v_order.id
      LOOP
        UPDATE public.stock_balances
        SET reserved_qty = GREATEST(0, round(COALESCE(reserved_qty, 0) - v_line.base_qty, 3)), updated_at = now()
        WHERE item_id = v_line.item_id;

        IF v_line.variant_id IS NOT NULL THEN
          UPDATE public.item_variants
          SET reserved_qty = GREATEST(0, round(COALESCE(reserved_qty, 0) - v_line.base_qty, 3)), updated_at = now()
          WHERE id = v_line.variant_id;
        END IF;
      END LOOP;
      v_next_stock_state := 'released';
    ELSIF v_order.stock_state = 'deducted' THEN
      FOR v_line IN SELECT * FROM public.store_order_lines WHERE order_id = v_order.id
      LOOP
        SELECT * INTO v_item FROM public.items WHERE id = v_line.item_id FOR UPDATE;
        IF COALESCE(v_item.item_type, 'goods') <> 'goods' THEN
          CONTINUE;
        END IF;
        INSERT INTO public.stock_ledger (
          item_id, variant_id, movement_type, movement_date,
          entered_qty, entered_unit_id, conversion_factor, signed_base_qty,
          unit_cost, reason, reference_no, source_table, source_id, created_by
        )
        VALUES (
          v_line.item_id, v_line.variant_id, 'sale_return', CURRENT_DATE,
          v_line.base_qty, v_item.base_unit_id, 1, v_line.base_qty,
          v_item.purchase_price,
          'Cancelled Store Order ' || v_order.order_number,
          v_order.order_number,
          'store_orders',
          v_order.id,
          auth.uid()
        );
      END LOOP;
      v_next_stock_state := 'released';
    END IF;
  END IF;

  UPDATE public.store_orders
  SET
    status = p_target_status,
    stock_state = v_next_stock_state,
    confirmed_at = CASE WHEN p_target_status = 'confirmed' AND confirmed_at IS NULL THEN now() ELSE confirmed_at END,
    packed_at = CASE WHEN p_target_status = 'packing' AND packed_at IS NULL THEN now() ELSE packed_at END,
    dispatched_at = CASE WHEN p_target_status IN ('out_for_delivery', 'ready_for_pickup') AND dispatched_at IS NULL THEN now() ELSE dispatched_at END,
    delivered_at = CASE WHEN p_target_status IN ('delivered', 'picked_up') AND delivered_at IS NULL THEN now() ELSE delivered_at END,
    cancelled_at = CASE WHEN p_target_status = 'cancelled' AND cancelled_at IS NULL THEN now() ELSE cancelled_at END,
    updated_at = now()
  WHERE id = v_order.id
  RETURNING * INTO v_order;

  RETURN v_order;
END;
$$;

REVOKE ALL ON FUNCTION public.store_transition_order_stock(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.store_transition_order_stock(uuid, text) TO service_role;

-- 3. Remove any residual legacy demo seed/cleanup functions from public schema
DROP FUNCTION IF EXISTS public.seed_pack_demo_data(text);
DROP FUNCTION IF EXISTS public.seed_demo_data();
DROP FUNCTION IF EXISTS public.remove_demo_data();

NOTIFY pgrst, 'reload schema';
