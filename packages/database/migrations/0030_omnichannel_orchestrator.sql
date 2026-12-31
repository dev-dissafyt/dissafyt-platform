-- Migration 0030: Omnichannel Agent Orchestrator (WhatsApp, Email, Voice-ready, Multi-Tenant)
-- Purely additive: zero DROP, DELETE, or TRUNCATE statements.

CREATE TABLE IF NOT EXISTS public.orchestrator_tenants (
  id text PRIMARY KEY,
  brand_name text NOT NULL,
  system_persona text NOT NULL,
  escalation_phone text,
  escalation_email text,
  llm_provider text NOT NULL DEFAULT 'openai_compatible',
  llm_model text NOT NULL DEFAULT 'openai/gpt-oss-120b',
  active_channels text[] NOT NULL DEFAULT ARRAY['whatsapp', 'email']::text[],
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.orchestrator_tenants ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'orchestrator_tenants'
      AND policyname = 'service_role_all_orchestrator_tenants'
  ) THEN
    CREATE POLICY "service_role_all_orchestrator_tenants"
      ON public.orchestrator_tenants
      FOR ALL
      TO service_role
      USING (true)
      WITH CHECK (true);
  END IF;
END $$;

INSERT INTO public.orchestrator_tenants (
  id,
  brand_name,
  system_persona,
  escalation_phone,
  escalation_email,
  llm_provider,
  llm_model,
  active_channels,
  is_active
)
VALUES (
  'dissafyt',
  'Dissafyt & Ace of Fyt',
  'You are the sharp, warm, human-sounding Cape Town concierge for Dissafyt & Ace of Fyt (barbershop, mobile house-call barbers, Annual Cut Pass 12/24, and streetwear drops). Keep replies natural, concise, and helpful. Never invent prices, time slots, fees, or links — ALWAYS call tools first for real data.',
  '27818082570',
  'letstalk@dissafyt.com',
  'openai_compatible',
  'openai/gpt-oss-120b',
  ARRAY['whatsapp', 'email', 'voice']::text[],
  true
)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text NOT NULL REFERENCES public.orchestrator_tenants(id) ON DELETE RESTRICT,
  profile_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  channel text NOT NULL CHECK (channel IN ('whatsapp', 'email', 'voice')),
  external_address text NOT NULL,
  external_thread_ref text,
  status text NOT NULL DEFAULT 'ai_active'
    CHECK (status IN ('ai_active', 'human_handover', 'closed')),
  active_agent text NOT NULL DEFAULT 'support'
    CHECK (active_agent IN ('router', 'booking', 'commerce', 'account', 'support')),
  rolling_summary text,
  last_message_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_conversations_tenant_channel_addr
  ON public.conversations (tenant_id, channel, external_address, last_message_at DESC);

CREATE INDEX IF NOT EXISTS idx_conversations_profile
  ON public.conversations (profile_id, last_message_at DESC)
  WHERE profile_id IS NOT NULL;

ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'conversations'
      AND policyname = 'service_role_all_conversations'
  ) THEN
    CREATE POLICY "service_role_all_conversations"
      ON public.conversations
      FOR ALL
      TO service_role
      USING (true)
      WITH CHECK (true);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.conversation_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  direction text NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  channel text NOT NULL CHECK (channel IN ('whatsapp', 'email', 'voice')),
  role text NOT NULL CHECK (role IN ('user', 'assistant', 'tool', 'human')),
  body text,
  tool_calls jsonb,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_conversation_messages_conv_created
  ON public.conversation_messages (conversation_id, created_at DESC);

ALTER TABLE public.conversation_messages ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'conversation_messages'
      AND policyname = 'service_role_all_conversation_messages'
  ) THEN
    CREATE POLICY "service_role_all_conversation_messages"
      ON public.conversation_messages
      FOR ALL
      TO service_role
      USING (true)
      WITH CHECK (true);
  END IF;
END $$;
