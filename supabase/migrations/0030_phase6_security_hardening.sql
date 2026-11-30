-- ============================================================================
-- DecorBiz Phase 6: Security Hardening (RPC RBAC + Least-Privilege Execute Grants)
-- ============================================================================

-- 1. Harden store_transition_order_stock with explicit caller role guard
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
    delivered_at = CASE WHEN p_target_status IN ('delivered', 'picked_up') AND delivered_at IS NULL THEN now() ELSE delivered_at END,
    cancelled_at = CASE WHEN p_target_status = 'cancelled' AND cancelled_at IS NULL THEN now() ELSE cancelled_at END,
    updated_at = now()
  WHERE id = v_order.id
  RETURNING * INTO v_order;

  RETURN v_order;
END;
$$;

-- 2. Add explicit role & module guards to get_financial_statements & convert_estimate_to_quotation
CREATE OR REPLACE FUNCTION public.get_financial_statements(
  p_from_date date DEFAULT date_trunc('month', CURRENT_DATE)::date,
  p_to_date date DEFAULT CURRENT_DATE
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tb jsonb;
  v_income numeric(15,2) := 0;
  v_expense numeric(15,2) := 0;
  v_assets numeric(15,2) := 0;
  v_liabilities numeric(15,2) := 0;
  v_equity numeric(15,2) := 0;
BEGIN
  PERFORM public.require_module('accounting');
  IF NOT public.has_any_role(ARRAY['owner', 'manager', 'accountant']) THEN
    RAISE EXCEPTION 'Accounting permissions required.';
  END IF;

  v_tb := public.get_trial_balance(p_from_date, p_to_date);

  SELECT
    COALESCE(SUM(CASE WHEN r->>'nature' = 'income' THEN (r->>'closing_cr')::numeric - (r->>'closing_dr')::numeric ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN r->>'nature' = 'expense' THEN (r->>'closing_dr')::numeric - (r->>'closing_cr')::numeric ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN r->>'nature' = 'asset' THEN (r->>'closing_dr')::numeric - (r->>'closing_cr')::numeric ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN r->>'nature' = 'liability' THEN (r->>'closing_cr')::numeric - (r->>'closing_dr')::numeric ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN r->>'nature' = 'equity' THEN (r->>'closing_cr')::numeric - (r->>'closing_dr')::numeric ELSE 0 END), 0)
  INTO v_income, v_expense, v_assets, v_liabilities, v_equity
  FROM jsonb_array_elements(v_tb->'rows') r;

  RETURN jsonb_build_object(
    'from_date', p_from_date,
    'to_date', p_to_date,
    'trial_balance', v_tb,
    'profit_and_loss', jsonb_build_object(
      'total_income', round(v_income, 2),
      'total_expense', round(v_expense, 2),
      'net_profit', round(v_income - v_expense, 2)
    ),
    'balance_sheet', jsonb_build_object(
      'total_assets', round(v_assets, 2),
      'total_liabilities', round(v_liabilities, 2),
      'total_equity_with_profit', round(v_equity + (v_income - v_expense), 2),
      'difference', round(v_assets - (v_liabilities + v_equity + (v_income - v_expense)), 2)
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.convert_estimate_to_quotation(p_estimate_id uuid)
RETURNS public.bills
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_est public.hardware_estimates;
  v_bill public.bills;
BEGIN
  PERFORM public.require_module('billing');
  IF NOT public.has_any_role(ARRAY['owner', 'manager', 'cashier', 'accountant']) THEN
    RAISE EXCEPTION 'Billing permission required to convert estimates.';
  END IF;

  SELECT * INTO v_est FROM public.hardware_estimates WHERE id = p_estimate_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Estimate not found.'; END IF;
  IF v_est.status = 'converted' AND v_est.converted_bill_id IS NOT NULL THEN
    SELECT * INTO v_bill FROM public.bills WHERE id = v_est.converted_bill_id;
    RETURN v_bill;
  END IF;

  v_bill := public.issue_bill(
    NULL, 'quotation', v_est.party_id, CURRENT_DATE, NULL, (CURRENT_DATE + 15),
    NULL, 0, true, COALESCE(v_est.notes, 'Estimate ' || v_est.estimate_number || ': ' || v_est.title),
    NULL, v_est.lines, 0, 'cash', NULL, 'est_conv:' || v_est.id::text, v_est.site_id
  );

  UPDATE public.hardware_estimates
  SET status = 'converted', converted_bill_id = v_bill.id
  WHERE id = p_estimate_id;

  RETURN v_bill;
END;
$$;

-- 3. Revoke default PUBLIC / anon EXECUTE from SECURITY DEFINER functions;
--    restrict internal helpers & triggers strictly to service_role.
DO $$
DECLARE
  r record;
  v_sig text;
  v_rls_helpers text[] := ARRAY[
    'is_module_enabled',
    'current_customer_id',
    'current_user_role',
    'is_active_staff',
    'is_owner',
    'has_any_role',
    'compute_fy_code',
    'require_module'
  ];
  v_service_only text[] := ARRAY[
    '_prepare_bill_payload',
    '_prepare_purchase_payload',
    '_upsert_item_typed_specs',
    'next_series_number',
    'next_document_number',
    'store_transition_order_stock',
    'rls_auto_enable'
  ];
BEGIN
  FOR r IN
    SELECT
      p.oid,
      p.proname,
      p.prorettype = 'trigger'::regtype AS is_trigger,
      pg_get_function_identity_arguments(p.oid) AS args
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prosecdef = true
  LOOP
    v_sig := format('public.%I(%s)', r.proname, r.args);

    IF r.proname = ANY(v_rls_helpers) THEN
      CONTINUE;
    ELSIF r.is_trigger OR r.proname = ANY(v_service_only) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated;', v_sig);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role;', v_sig);
    ELSE
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon;', v_sig);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role;', v_sig);
    END IF;
  END LOOP;
END;
$$;

NOTIFY pgrst, 'reload schema';
