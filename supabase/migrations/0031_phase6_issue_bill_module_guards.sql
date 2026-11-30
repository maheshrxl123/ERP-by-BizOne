-- ============================================================================
-- DecorBiz Phase 6: Restore module enablement guards inside issue_bill()
-- (Ensure party credit balances require 'parties' module and immediate party
-- payments > 0 require 'payments' module, matching 0007_audit_fixes_p4.sql)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.issue_bill(
  p_draft_id uuid DEFAULT NULL,
  p_doc_type text DEFAULT 'tax_invoice',
  p_party_id uuid DEFAULT NULL,
  p_bill_date date DEFAULT CURRENT_DATE,
  p_due_date date DEFAULT NULL,
  p_valid_until date DEFAULT NULL,
  p_place_of_supply text DEFAULT NULL,
  p_extra_charges numeric DEFAULT 0,
  p_auto_round_off boolean DEFAULT true,
  p_notes text DEFAULT NULL,
  p_terms text DEFAULT NULL,
  p_lines jsonb DEFAULT '[]'::jsonb,
  p_paid_amount numeric DEFAULT 0,
  p_payment_mode text DEFAULT 'cash',
  p_payment_reference text DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL,
  p_site_id uuid DEFAULT NULL
)
RETURNS public.bills
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role text := public.current_user_role();
  v_biz public.business;
  v_idemp text := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');
  v_existing public.bills;
  v_prep jsonb;
  v_calc jsonb;
  v_bill_date date := COALESCE(p_bill_date, CURRENT_DATE);
  v_due_date date;
  v_grand numeric(15,2);
  v_paid numeric(15,2);
  v_balance numeric(15,2);
  v_mode text := COALESCE(NULLIF(lower(trim(COALESCE(p_payment_mode, ''))), ''), 'cash');
  v_pay_ref text := NULLIF(trim(COALESCE(p_payment_reference, '')), '');
  v_bill_number text;
  v_bill public.bills;
  v_actor_email text;
  v_i integer;
  v_pl jsonb;
  v_cl jsonb;
  v_bill_ledger public.party_ledger_entries;
  v_party_credit_days integer := 0;
  v_site_name text := NULL;
BEGIN
  PERFORM public.require_module('billing');
  PERFORM public.require_module('inventory');
  IF v_role NOT IN ('owner', 'manager', 'cashier', 'accountant') THEN
    RAISE EXCEPTION 'You do not have permission to issue bills.';
  END IF;
  IF v_mode NOT IN ('cash', 'upi', 'card', 'bank_transfer', 'cheque', 'other') THEN
    RAISE EXCEPTION 'Invalid payment mode: %.', v_mode;
  END IF;

  IF v_idemp IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('bill_issue:' || v_idemp));
    SELECT * INTO v_existing FROM public.bills WHERE idempotency_key = v_idemp;
    IF FOUND THEN RETURN v_existing; END IF;
  END IF;

  SELECT * INTO v_biz FROM public.business WHERE id = 1;
  IF p_site_id IS NOT NULL THEN
    SELECT site_name INTO v_site_name FROM public.party_sites WHERE id = p_site_id;
  END IF;

  IF p_party_id IS NOT NULL THEN
    SELECT credit_days INTO v_party_credit_days FROM public.parties WHERE id = p_party_id;
    v_due_date := COALESCE(p_due_date, CASE WHEN COALESCE(v_party_credit_days, 0) > 0 THEN v_bill_date + v_party_credit_days ELSE NULL END);
  ELSE
    v_due_date := p_due_date;
  END IF;

  v_prep := public._prepare_bill_payload(
    p_doc_type, p_party_id, p_place_of_supply, p_extra_charges, p_auto_round_off, p_lines, v_role, v_bill_date
  );
  v_calc := v_prep->'calc';
  v_grand := (v_calc->>'grand_total')::numeric(15,2);

  IF p_doc_type = 'quotation' THEN
    v_paid := 0;
    v_balance := 0;
  ELSE
    v_paid := round(COALESCE(p_paid_amount, 0)::numeric, 2);
    IF v_paid < 0 THEN RAISE EXCEPTION 'Paid amount cannot be negative.'; END IF;
    IF v_paid > v_grand THEN RAISE EXCEPTION 'Paid amount exceeds bill grand total.'; END IF;
    IF p_party_id IS NULL AND v_paid < v_grand THEN RAISE EXCEPTION 'Walk-in cash bills must be paid in full.'; END IF;
    IF p_party_id IS NOT NULL AND v_paid < v_grand AND NOT public.is_module_enabled('parties') THEN
      RAISE EXCEPTION 'Parties & Khata module must be enabled to leave a credit balance.';
    END IF;
    IF p_party_id IS NOT NULL AND v_paid > 0 AND NOT public.is_module_enabled('payments') THEN
      RAISE EXCEPTION 'Payments module must be enabled to record an immediate payment on a party bill. Set paid amount to ₹0 or enable Payments.';
    END IF;
    v_balance := round((v_grand - v_paid)::numeric, 2);
  END IF;

  v_bill_number := public.next_document_number(p_doc_type, v_bill_date);

  PERFORM set_config('app.bill_rpc_context', txid_current()::text, true);
  PERFORM set_config('app.bill_line_init', txid_current()::text, true);

  IF p_draft_id IS NOT NULL THEN
    SELECT * INTO v_existing FROM public.bills WHERE id = p_draft_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Draft bill not found.'; END IF;
    IF v_existing.status <> 'draft' THEN RAISE EXCEPTION 'Document already issued.'; END IF;
    DELETE FROM public.bill_lines WHERE bill_id = p_draft_id;

    UPDATE public.bills
    SET bill_number = v_bill_number, doc_type = p_doc_type, status = 'issued',
        party_id = p_party_id, party_name = v_prep->>'party_name', party_phone = v_prep->>'party_phone',
        party_gstin = v_prep->>'party_gstin', party_address = v_prep->>'party_address',
        place_of_supply_state_code = v_prep->>'place_of_supply_state_code',
        is_interstate = (v_calc->>'is_interstate')::boolean,
        bill_date = v_bill_date, due_date = v_due_date, valid_until = p_valid_until,
        gst_applied = (v_calc->>'gst_applied')::boolean,
        subtotal_taxable = (v_calc->>'subtotal_taxable')::numeric,
        discount_total = (v_calc->>'discount_total')::numeric,
        cgst_total = (v_calc->>'cgst_total')::numeric, sgst_total = (v_calc->>'sgst_total')::numeric,
        igst_total = (v_calc->>'igst_total')::numeric, tax_total = (v_calc->>'tax_total')::numeric,
        extra_charges = (v_calc->>'extra_charges')::numeric,
        auto_round_off = COALESCE(p_auto_round_off, true), round_off = (v_calc->>'round_off')::numeric,
        grand_total = v_grand, paid_amount = v_paid, credited_amount = 0, balance_due = v_balance,
        payment_mode = v_mode, payment_reference = v_pay_ref,
        notes = NULLIF(trim(COALESCE(p_notes, '')), ''), terms = COALESCE(p_terms, v_biz.invoice_terms),
        business_snapshot = v_prep->'biz_snapshot', idempotency_key = v_idemp,
        site_id = p_site_id, site_name = v_site_name, issued_at = now(), issued_by = auth.uid()
    WHERE id = p_draft_id RETURNING * INTO v_bill;
  ELSE
    INSERT INTO public.bills (
      bill_number, doc_type, status, party_id, party_name, party_phone, party_gstin, party_address,
      place_of_supply_state_code, is_interstate, bill_date, due_date, valid_until, gst_applied,
      subtotal_taxable, discount_total, cgst_total, sgst_total, igst_total, tax_total,
      extra_charges, auto_round_off, round_off, grand_total, paid_amount, credited_amount, balance_due,
      payment_mode, payment_reference, notes, terms, business_snapshot, idempotency_key,
      site_id, site_name, issued_at, issued_by, created_by
    )
    VALUES (
      v_bill_number, p_doc_type, 'issued', p_party_id, v_prep->>'party_name', v_prep->>'party_phone',
      v_prep->>'party_gstin', v_prep->>'party_address', v_prep->>'place_of_supply_state_code',
      (v_calc->>'is_interstate')::boolean, v_bill_date, v_due_date, p_valid_until,
      (v_calc->>'gst_applied')::boolean, (v_calc->>'subtotal_taxable')::numeric,
      (v_calc->>'discount_total')::numeric, (v_calc->>'cgst_total')::numeric,
      (v_calc->>'sgst_total')::numeric, (v_calc->>'igst_total')::numeric,
      (v_calc->>'tax_total')::numeric, (v_calc->>'extra_charges')::numeric,
      COALESCE(p_auto_round_off, true), (v_calc->>'round_off')::numeric, v_grand,
      v_paid, 0, v_balance, v_mode, v_pay_ref,
      NULLIF(trim(COALESCE(p_notes, '')), ''), COALESCE(p_terms, v_biz.invoice_terms),
      v_prep->'biz_snapshot', v_idemp, p_site_id, v_site_name, now(), auth.uid(), auth.uid()
    )
    RETURNING * INTO v_bill;
  END IF;

  FOR v_i IN 0..(jsonb_array_length(v_prep->'prepared_lines') - 1)
  LOOP
    v_pl := (v_prep->'prepared_lines')->v_i;
    v_cl := (v_calc->'lines')->v_i;

    INSERT INTO public.bill_lines (
      bill_id, line_no, item_id, variant_id, shade, batch_lot, item_name, sku, hsn_code,
      entered_qty, entered_unit_id, entered_unit_code, conversion_factor, base_qty,
      catalog_unit_price, unit_price, discount_pct, tax_inclusive, gst_rate,
      gross_amount, discount_amount, taxable_amount, cgst_amount, sgst_amount,
      igst_amount, tax_amount, line_total, mrp, line_meta
    )
    VALUES (
      v_bill.id, v_i + 1, (v_pl->>'item_id')::uuid, NULLIF(v_pl->>'variant_id', '')::uuid,
      NULLIF(v_pl->>'shade', ''), NULLIF(v_pl->>'batch_lot', ''), v_pl->>'item_name',
      NULLIF(v_pl->>'sku', ''), NULLIF(v_pl->>'hsn_code', ''),
      (v_pl->>'entered_qty')::numeric, (v_pl->>'entered_unit_id')::uuid,
      v_pl->>'entered_unit_code', (v_pl->>'conversion_factor')::numeric,
      (v_pl->>'base_qty')::numeric, (v_pl->>'catalog_unit_price')::numeric,
      (v_pl->>'unit_price')::numeric, (v_pl->>'discount_pct')::numeric,
      (v_pl->>'tax_inclusive')::boolean, (v_cl->>'effective_gst_rate')::numeric,
      (v_cl->>'gross_amount')::numeric, (v_cl->>'discount_amount')::numeric,
      (v_cl->>'taxable_amount')::numeric, (v_cl->>'cgst_amount')::numeric,
      (v_cl->>'sgst_amount')::numeric, (v_cl->>'igst_amount')::numeric,
      (v_cl->>'tax_amount')::numeric, (v_cl->>'line_total')::numeric,
      NULLIF(v_pl->>'mrp', '')::numeric, COALESCE(v_pl->'line_meta', '{}'::jsonb)
    );

    IF p_doc_type IN ('tax_invoice', 'bill_of_supply') AND COALESCE(v_pl->>'item_type', 'goods') = 'goods' THEN
      INSERT INTO public.stock_ledger (
        item_id, variant_id, shade, batch_lot, movement_type, movement_date,
        entered_qty, entered_unit_id, conversion_factor, signed_base_qty,
        unit_cost, reason, reference_no, source_table, source_id, created_by
      )
      VALUES (
        (v_pl->>'item_id')::uuid, NULLIF(v_pl->>'variant_id', '')::uuid,
        NULLIF(v_pl->>'shade', ''), NULLIF(v_pl->>'batch_lot', ''),
        'sale', v_bill_date, (v_pl->>'entered_qty')::numeric,
        (v_pl->>'entered_unit_id')::uuid, (v_pl->>'conversion_factor')::numeric,
        -((v_pl->>'base_qty')::numeric),
        COALESCE((SELECT purchase_price FROM public.item_variants WHERE id = NULLIF(v_pl->>'variant_id', '')::uuid), (SELECT purchase_price FROM public.items WHERE id = (v_pl->>'item_id')::uuid)),
        'Sales Bill ' || v_bill.bill_number, v_bill.bill_number, 'bills', v_bill.id, auth.uid()
      );
    END IF;
  END LOOP;

  PERFORM set_config('app.bill_line_init', '', true);

  IF p_doc_type IN ('tax_invoice', 'bill_of_supply') AND p_party_id IS NOT NULL AND public.is_module_enabled('parties') AND v_grand > 0 THEN
    INSERT INTO public.party_ledger_entries (
      party_id, entry_type, entry_date, due_date, reference_no,
      source_table, source_id, signed_amount, note, created_by
    )
    VALUES (
      p_party_id, 'bill', v_bill_date, v_due_date, v_bill.bill_number,
      'bills', v_bill.id, v_grand,
      CASE WHEN p_doc_type = 'bill_of_supply' THEN 'Bill of Supply ' ELSE 'Tax Invoice ' END || v_bill.bill_number,
      auth.uid()
    )
    RETURNING * INTO v_bill_ledger;

    IF v_paid > 0 AND public.is_module_enabled('payments') THEN
      PERFORM public.post_payment(
        p_party_id, 'receive', v_paid, v_mode, v_bill_date,
        COALESCE(v_pay_ref, v_bill.bill_number), 'Payment on Bill ' || v_bill.bill_number,
        jsonb_build_array(jsonb_build_object('ledger_entry_id', v_bill_ledger.id, 'amount', v_paid)),
        false, CASE WHEN v_idemp IS NOT NULL THEN 'bill_pay:' || v_idemp ELSE NULL END
      );
    END IF;
  END IF;

  PERFORM set_config('app.bill_rpc_context', '', true);

  SELECT email INTO v_actor_email FROM public.profiles WHERE id = auth.uid();
  INSERT INTO public.audit_logs (actor_id, actor_email, action, entity_type, entity_id, details)
  VALUES (
    auth.uid(), v_actor_email, 'bill.issued', 'bill', v_bill.id::text,
    jsonb_build_object('bill_number', v_bill.bill_number, 'doc_type', v_bill.doc_type, 'grand_total', v_bill.grand_total)
  );

  SELECT * INTO v_bill FROM public.bills WHERE id = v_bill.id;
  RETURN v_bill;
END;
$$;

REVOKE ALL ON FUNCTION public.issue_bill(uuid, text, uuid, date, date, date, text, numeric, boolean, text, text, jsonb, numeric, text, text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_bill(uuid, text, uuid, date, date, date, text, numeric, boolean, text, text, jsonb, numeric, text, text, text, uuid) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
