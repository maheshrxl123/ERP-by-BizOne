-- DecorBiz - Step 6 Quotation Requests Migration:
--   1. Create store_quotation_requests table for B2B/showroom project quotation inquiries from storefront.
--   2. Enable RLS and staff/customer policies.

CREATE TABLE IF NOT EXISTS public.store_quotation_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quotation_number text UNIQUE NOT NULL,
  customer_id uuid REFERENCES public.customers(id) ON DELETE SET NULL,
  customer_name text NOT NULL,
  customer_email text NOT NULL,
  customer_phone text NOT NULL,
  site_address text,
  target_date date,
  notes text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'reviewed', 'converted', 'rejected')),
  lines jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_store_quotation_created ON public.store_quotation_requests (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_store_quotation_status ON public.store_quotation_requests (status, created_at DESC);

DROP TRIGGER IF EXISTS trg_store_quotation_requests_updated_at ON public.store_quotation_requests;
CREATE TRIGGER trg_store_quotation_requests_updated_at
  BEFORE UPDATE ON public.store_quotation_requests
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.store_quotation_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS store_quotation_customer_select ON public.store_quotation_requests;
CREATE POLICY store_quotation_customer_select ON public.store_quotation_requests
  FOR SELECT TO authenticated
  USING (
    customer_id = public.current_customer_id()
    OR public.has_any_role(ARRAY['owner', 'manager', 'storekeeper', 'cashier', 'accountant'])
  );

DROP POLICY IF EXISTS store_quotation_customer_insert ON public.store_quotation_requests;
CREATE POLICY store_quotation_customer_insert ON public.store_quotation_requests
  FOR INSERT TO authenticated, anon
  WITH CHECK (true);

DROP POLICY IF EXISTS store_quotation_staff_update ON public.store_quotation_requests;
CREATE POLICY store_quotation_staff_update ON public.store_quotation_requests
  FOR UPDATE TO authenticated
  USING (public.has_any_role(ARRAY['owner', 'manager', 'storekeeper', 'cashier']))
  WITH CHECK (public.has_any_role(ARRAY['owner', 'manager', 'storekeeper', 'cashier']));

GRANT SELECT, INSERT ON public.store_quotation_requests TO anon, authenticated;
GRANT UPDATE ON public.store_quotation_requests TO authenticated;
