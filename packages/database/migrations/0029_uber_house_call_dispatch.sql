-- Migration 0029: Uber-Style Mobile House-Call Dispatch, Travel Pricing, 4-Digit Arrival PIN & Barber Wallet
-- Purely additive: zero DROP, DELETE, or TRUNCATE statements. Existing staff & bookings untouched.

-- 1. Barber online/offline presence, live GPS, travel pricing & two-way rating columns on public.staff
ALTER TABLE public.staff
  ADD COLUMN IF NOT EXISTS is_online boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS house_calls_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS current_lat numeric(10,7),
  ADD COLUMN IF NOT EXISTS current_lng numeric(10,7),
  ADD COLUMN IF NOT EXISTS service_radius_km numeric(6,2) NOT NULL DEFAULT 15.00,
  ADD COLUMN IF NOT EXISTS travel_base_fee numeric(10,2) NOT NULL DEFAULT 30.00,
  ADD COLUMN IF NOT EXISTS travel_rate_per_km numeric(10,2) NOT NULL DEFAULT 8.00,
  ADD COLUMN IF NOT EXISTS last_online_at timestamptz,
  ADD COLUMN IF NOT EXISTS rating_avg numeric(3,2) NOT NULL DEFAULT 5.00,
  ADD COLUMN IF NOT EXISTS rating_count integer NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_staff_online_house_calls
  ON public.staff (is_online, house_calls_enabled)
  WHERE is_active = true;

-- 2. Mobile house-call dispatch requests with 45s offer cascade, travel fee breakdown, 4-digit PIN & two-way ratings
CREATE TABLE IF NOT EXISTS public.house_call_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_number text UNIQUE NOT NULL,
  customer_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  customer_name text NOT NULL,
  customer_phone text NOT NULL,
  customer_email text,
  service_id uuid REFERENCES public.services(id) ON DELETE SET NULL,
  service_name text NOT NULL,
  service_price numeric(10,2) NOT NULL,
  client_lat numeric(10,7) NOT NULL,
  client_lng numeric(10,7) NOT NULL,
  client_address text NOT NULL,
  distance_km numeric(8,2) NOT NULL DEFAULT 0,
  travel_fee numeric(10,2) NOT NULL DEFAULT 0,
  platform_fee_pct numeric(5,2) NOT NULL DEFAULT 5.00,
  platform_fee numeric(10,2) NOT NULL DEFAULT 0,
  total_amount numeric(10,2) NOT NULL,
  barber_payout numeric(10,2) NOT NULL DEFAULT 0,
  payment_method text NOT NULL DEFAULT 'payfast'
    CHECK (payment_method IN ('payfast', 'annual_pass', 'cash_in_hand')),
  payment_status text NOT NULL DEFAULT 'pending'
    CHECK (payment_status IN ('pending', 'escrow_paid', 'released', 'refunded')),
  payfast_ref text,
  status text NOT NULL DEFAULT 'searching'
    CHECK (status IN (
      'searching',
      'offered',
      'accepted',
      'en_route',
      'arrived',
      'in_progress',
      'completed',
      'cancelled',
      'no_barber_available'
    )),
  assigned_staff_id uuid REFERENCES public.staff(id) ON DELETE SET NULL,
  candidate_queue jsonb NOT NULL DEFAULT '[]'::jsonb,
  current_candidate_index integer NOT NULL DEFAULT 0,
  offer_expires_at timestamptz,
  arrival_pin text NOT NULL,
  pin_verified_at timestamptz,
  client_rating integer CHECK (client_rating BETWEEN 1 AND 5),
  client_review text,
  barber_rating_of_client integer CHECK (barber_rating_of_client BETWEEN 1 AND 5),
  notes text,
  accepted_at timestamptz,
  en_route_at timestamptz,
  arrived_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_house_call_requests_status
  ON public.house_call_requests (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_house_call_requests_staff
  ON public.house_call_requests (assigned_staff_id, status)
  WHERE assigned_staff_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_house_call_requests_phone
  ON public.house_call_requests (customer_phone, created_at DESC);

ALTER TABLE public.house_call_requests ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'house_call_requests'
      AND policyname = 'service_role_all_house_call_requests'
  ) THEN
    CREATE POLICY "service_role_all_house_call_requests"
      ON public.house_call_requests
      FOR ALL
      TO service_role
      USING (true)
      WITH CHECK (true);
  END IF;
END $$;

-- 3. Barber earnings wallet ledger (unlocked strictly after 4-digit arrival PIN verification)
CREATE TABLE IF NOT EXISTS public.barber_wallet_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id uuid NOT NULL REFERENCES public.staff(id) ON DELETE CASCADE,
  house_call_id uuid REFERENCES public.house_call_requests(id) ON DELETE SET NULL,
  entry_type text NOT NULL CHECK (entry_type IN ('house_call_payout', 'payout_withdrawal', 'adjustment')),
  gross_amount numeric(10,2) NOT NULL,
  travel_fee_portion numeric(10,2) NOT NULL DEFAULT 0,
  platform_fee_portion numeric(10,2) NOT NULL DEFAULT 0,
  net_amount numeric(10,2) NOT NULL,
  status text NOT NULL DEFAULT 'available'
    CHECK (status IN ('escrow', 'available', 'paid_out')),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_barber_wallet_staff_created
  ON public.barber_wallet_entries (staff_id, created_at DESC);

ALTER TABLE public.barber_wallet_entries ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'barber_wallet_entries'
      AND policyname = 'service_role_all_barber_wallet_entries'
  ) THEN
    CREATE POLICY "service_role_all_barber_wallet_entries"
      ON public.barber_wallet_entries
      FOR ALL
      TO service_role
      USING (true)
      WITH CHECK (true);
  END IF;
END $$;
