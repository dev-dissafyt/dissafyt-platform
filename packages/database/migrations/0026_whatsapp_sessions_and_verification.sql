-- Migration 0026: Persistent WhatsApp Sessions, Message Log, and Comms Verification Foundation
-- Adds channel verification columns to profiles, persistent OTP storage, and stateful WhatsApp chat tables.

-- 1. Profile verification & communication preference columns
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS email_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS phone_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS whatsapp_opt_in boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS preferred_comms_channel text NOT NULL DEFAULT 'both'
    CHECK (preferred_comms_channel IN ('email', 'whatsapp', 'both'));

-- Backfill email_verified_at from Supabase auth.users where already confirmed
UPDATE public.profiles p
SET email_verified_at = u.email_confirmed_at
FROM auth.users u
WHERE p.id = u.id
  AND p.email_verified_at IS NULL
  AND u.email_confirmed_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_profiles_phone_lookup
  ON public.profiles (phone)
  WHERE phone IS NOT NULL;

-- 2. Persistent hashed OTP codes for Email & WhatsApp verification (survives serverless cold starts)
CREATE TABLE IF NOT EXISTS public.verification_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('email', 'whatsapp')),
  target text NOT NULL,
  code_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_verification_codes_target_created
  ON public.verification_codes (channel, target, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_verification_codes_user_channel
  ON public.verification_codes (user_id, channel)
  WHERE user_id IS NOT NULL;

ALTER TABLE public.verification_codes ENABLE ROW LEVEL SECURITY;

-- Service role bypasses RLS; no public/anon policies granted by default.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'verification_codes'
      AND policyname = 'service_role_all_verification_codes'
  ) THEN
    CREATE POLICY "service_role_all_verification_codes"
      ON public.verification_codes
      FOR ALL
      TO service_role
      USING (true)
      WITH CHECK (true);
  END IF;
END $$;

-- 3. Stateful WhatsApp chat sessions (multi-step native interactive flows + future LLM context)
CREATE TABLE IF NOT EXISTS public.whatsapp_sessions (
  phone text PRIMARY KEY,
  profile_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  state text NOT NULL DEFAULT 'idle',
  context jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_inbound_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_sessions_profile
  ON public.whatsapp_sessions (profile_id)
  WHERE profile_id IS NOT NULL;

ALTER TABLE public.whatsapp_sessions ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'whatsapp_sessions'
      AND policyname = 'service_role_all_whatsapp_sessions'
  ) THEN
    CREATE POLICY "service_role_all_whatsapp_sessions"
      ON public.whatsapp_sessions
      FOR ALL
      TO service_role
      USING (true)
      WITH CHECK (true);
  END IF;
END $$;

-- 4. WhatsApp inbound/outbound message & delivery status ledger
CREATE TABLE IF NOT EXISTS public.whatsapp_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone text NOT NULL,
  direction text NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  meta_message_id text,
  message_type text NOT NULL,
  body text,
  status text NOT NULL DEFAULT 'received'
    CHECK (status IN ('received', 'sent', 'delivered', 'read', 'failed')),
  error_code integer,
  error_message text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_phone_created
  ON public.whatsapp_messages (phone, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_meta_id
  ON public.whatsapp_messages (meta_message_id)
  WHERE meta_message_id IS NOT NULL;

ALTER TABLE public.whatsapp_messages ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'whatsapp_messages'
      AND policyname = 'service_role_all_whatsapp_messages'
  ) THEN
    CREATE POLICY "service_role_all_whatsapp_messages"
      ON public.whatsapp_messages
      FOR ALL
      TO service_role
      USING (true)
      WITH CHECK (true);
  END IF;
END $$;
