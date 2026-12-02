-- ============================================================================
-- DecorBiz: Storefront Back-in-Stock Alerts & Customer GST Invoice Support
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.store_stock_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  customer_email text NOT NULL,
  item_id uuid NOT NULL REFERENCES public.items(id) ON DELETE CASCADE,
  variant_id uuid REFERENCES public.item_variants(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'notified', 'cancelled')),
  notified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_store_stock_alerts_active_unique
  ON public.store_stock_alerts (
    customer_id,
    item_id,
    COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid)
  )
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_store_stock_alerts_item_active
  ON public.store_stock_alerts (item_id, status);

DROP TRIGGER IF EXISTS trg_store_stock_alerts_updated_at ON public.store_stock_alerts;
CREATE TRIGGER trg_store_stock_alerts_updated_at
  BEFORE UPDATE ON public.store_stock_alerts
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.store_stock_alerts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS store_stock_alerts_customer_all ON public.store_stock_alerts;
CREATE POLICY store_stock_alerts_customer_all ON public.store_stock_alerts
  FOR ALL TO authenticated
  USING (customer_id = public.current_customer_id())
  WITH CHECK (customer_id = public.current_customer_id());

DROP POLICY IF EXISTS store_stock_alerts_staff_read ON public.store_stock_alerts;
CREATE POLICY store_stock_alerts_staff_read ON public.store_stock_alerts
  FOR SELECT TO authenticated
  USING (public.has_any_role(ARRAY['owner', 'manager', 'storekeeper', 'cashier', 'accountant']));

DROP POLICY IF EXISTS store_stock_alerts_staff_update ON public.store_stock_alerts;
CREATE POLICY store_stock_alerts_staff_update ON public.store_stock_alerts
  FOR UPDATE TO authenticated
  USING (public.has_any_role(ARRAY['owner', 'manager', 'storekeeper']))
  WITH CHECK (public.has_any_role(ARRAY['owner', 'manager', 'storekeeper']));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.store_stock_alerts TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.store_stock_alerts TO authenticated;

NOTIFY pgrst, 'reload schema';
