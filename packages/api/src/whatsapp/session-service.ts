import { getSupabaseAdminClient } from '@dissafyt/database';

export type WhatsAppSessionState =
  | 'idle'
  | 'booking_select_location'
  | 'booking_select_service'
  | 'booking_select_date'
  | 'booking_select_slot'
  | 'booking_confirm'
  | 'auth_awaiting_email'
  | 'auth_awaiting_email_code';

export interface WhatsAppSession {
  phone: string;
  profile_id: string | null;
  state: WhatsAppSessionState;
  context: Record<string, any>;
  last_inbound_at: string;
  updated_at: string;
}

export interface WhatsAppMessageLogInput {
  phone: string;
  direction: 'inbound' | 'outbound';
  meta_message_id?: string | null;
  message_type: string;
  body?: string | null;
  status: 'received' | 'sent' | 'delivered' | 'read' | 'failed';
  error_code?: number | null;
  error_message?: string | null;
  metadata?: Record<string, any>;
}

function normalizePhoneDigits(phone: string): string {
  const digits = (phone || '').replace(/[^0-9]/g, '');
  if (digits.startsWith('0') && digits.length === 10) {
    return `27${digits.slice(1)}`;
  }
  return digits;
}

/**
 * Persistent WhatsApp conversation state & message delivery ledger backed by Supabase.
 * Powers multi-step native interactive flows (and future LLM conversation memory).
 */
export class WhatsAppSessionService {
  static async getSession(phone: string): Promise<WhatsAppSession> {
    const cleanPhone = normalizePhoneDigits(phone);
    const admin = getSupabaseAdminClient();

    try {
      const { data } = await admin
        .from('whatsapp_sessions')
        .select('*')
        .eq('phone', cleanPhone)
        .maybeSingle();

      if (data) {
        return {
          phone: data.phone,
          profile_id: data.profile_id || null,
          state: (data.state as WhatsAppSessionState) || 'idle',
          context: (data.context as Record<string, any>) || {},
          last_inbound_at: data.last_inbound_at,
          updated_at: data.updated_at,
        };
      }
    } catch (err) {
      console.warn('[WhatsAppSessionService] Failed reading session:', err);
    }

    const now = new Date().toISOString();
    return {
      phone: cleanPhone,
      profile_id: null,
      state: 'idle',
      context: {},
      last_inbound_at: now,
      updated_at: now,
    };
  }

  static async updateSession(
    phone: string,
    patch: {
      state?: WhatsAppSessionState;
      context?: Record<string, any>;
      profile_id?: string | null;
      touchInbound?: boolean;
    }
  ): Promise<void> {
    const cleanPhone = normalizePhoneDigits(phone);
    const admin = getSupabaseAdminClient();
    const now = new Date().toISOString();

    const payload: Record<string, any> = {
      phone: cleanPhone,
      updated_at: now,
    };
    if (patch.state !== undefined) payload.state = patch.state;
    if (patch.context !== undefined) payload.context = patch.context;
    if (patch.profile_id !== undefined) payload.profile_id = patch.profile_id;
    if (patch.touchInbound) payload.last_inbound_at = now;

    try {
      await admin.from('whatsapp_sessions').upsert(payload, { onConflict: 'phone' });
    } catch (err) {
      console.warn('[WhatsAppSessionService] Failed updating session:', err);
    }
  }

  static async resetSession(phone: string, profileId?: string | null): Promise<void> {
    await this.updateSession(phone, {
      state: 'idle',
      context: {},
      ...(profileId !== undefined ? { profile_id: profileId } : {}),
    });
  }

  static async logMessage(entry: WhatsAppMessageLogInput): Promise<void> {
    const cleanPhone = normalizePhoneDigits(entry.phone);
    if (!cleanPhone) return;

    try {
      const admin = getSupabaseAdminClient();
      await admin.from('whatsapp_messages').insert({
        phone: cleanPhone,
        direction: entry.direction,
        meta_message_id: entry.meta_message_id || null,
        message_type: entry.message_type,
        body: entry.body ? entry.body.slice(0, 2000) : null,
        status: entry.status,
        error_code: entry.error_code ?? null,
        error_message: entry.error_message ? entry.error_message.slice(0, 500) : null,
        metadata: entry.metadata || {},
      });
    } catch (err) {
      console.warn('[WhatsAppSessionService] Message log warning:', err);
    }
  }

  static async updateDeliveryStatus(
    metaMessageId: string,
    status: 'sent' | 'delivered' | 'read' | 'failed',
    errorCode?: number | null,
    errorMessage?: string | null
  ): Promise<void> {
    if (!metaMessageId) return;

    try {
      const admin = getSupabaseAdminClient();
      const update: Record<string, any> = { status };
      if (errorCode !== undefined) update.error_code = errorCode;
      if (errorMessage !== undefined) update.error_message = errorMessage ? errorMessage.slice(0, 500) : null;

      await admin
        .from('whatsapp_messages')
        .update(update)
        .eq('meta_message_id', metaMessageId);
    } catch (err) {
      console.warn('[WhatsAppSessionService] Status update warning:', err);
    }
  }
}
