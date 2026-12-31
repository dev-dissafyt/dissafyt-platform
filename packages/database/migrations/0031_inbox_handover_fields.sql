-- Migration 0031: Unified Inbox handover fields & Click-to-WhatsApp / Story entry context
-- Purely additive: zero DROP, DELETE, or TRUNCATE statements.

ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS handover_reason text,
  ADD COLUMN IF NOT EXISTS assigned_to uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS last_admin_read_at timestamptz,
  ADD COLUMN IF NOT EXISTS location_id text REFERENCES public.locations(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS entry_context jsonb;

CREATE INDEX IF NOT EXISTS idx_conversations_status_last_msg
  ON public.conversations (status, last_message_at DESC);

CREATE INDEX IF NOT EXISTS idx_conversations_location_last_msg
  ON public.conversations (location_id, last_message_at DESC)
  WHERE location_id IS NOT NULL;
