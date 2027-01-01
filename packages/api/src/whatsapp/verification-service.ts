import crypto from 'crypto';
import { getSupabaseAdminClient } from '@dissafyt/database';
import { EmailService } from '../notifications/email-service';
import { WhatsAppService } from './whatsapp-service';

export type VerificationChannel = 'email' | 'whatsapp';

export interface VerificationProfileSummary {
  id: string;
  email: string | null;
  full_name: string | null;
  phone: string | null;
  email_verified_at?: string | null;
  phone_verified_at?: string | null;
  whatsapp_opt_in?: boolean | null;
  preferred_comms_channel?: 'email' | 'whatsapp' | 'both' | null;
}

const OTP_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const OTP_MAX_SENDS_PER_WINDOW = 3;
const OTP_MAX_VERIFY_ATTEMPTS = 5;

function getOtpSecret(): string {
  return (
    process.env.VERIFICATION_HMAC_SECRET ||
    process.env.WHATSAPP_ACCESS_TOKEN ||
    process.env.PAYFAST_PASSPHRASE ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    'dissafyt_secure_runtime_hmac_anchor'
  );
}

function normalizeTarget(channel: VerificationChannel, raw: string): string {
  if (channel === 'email') {
    return (raw || '').trim().toLowerCase();
  }
  return WhatsAppService.formatPhoneNumber(raw || '');
}

function hashOtp(channel: VerificationChannel, target: string, code: string): string {
  return crypto
    .createHmac('sha256', getOtpSecret())
    .update(`${channel}:${target}:${code.trim()}`)
    .digest('hex');
}

function timingSafeHexMatch(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

/**
 * Persistent DB-backed Email & WhatsApp OTP verification service.
 * Stores HMAC-hashed codes in public.verification_codes so rate limits survive serverless cold starts.
 */
export class VerificationService {
  static isChannelVerified(
    profile: VerificationProfileSummary | null | undefined,
    channel: VerificationChannel
  ): boolean {
    if (!profile) return false;
    if (channel === 'email') return Boolean(profile.email_verified_at);
    return Boolean(profile.phone_verified_at) && profile.whatsapp_opt_in !== false;
  }

  static async findProfileByPhone(phone: string): Promise<VerificationProfileSummary | null> {
    const cleanPhone = WhatsAppService.formatPhoneNumber(phone);
    if (!cleanPhone) return null;

    const localPhone = cleanPhone.startsWith('27') ? `0${cleanPhone.slice(2)}` : cleanPhone;
    const admin = getSupabaseAdminClient();

    const { data } = await admin
      .from('profiles')
      .select('id, email, full_name, phone, email_verified_at, phone_verified_at, whatsapp_opt_in, preferred_comms_channel')
      .or(`phone.eq.${cleanPhone},phone.eq.+${cleanPhone},phone.eq.${localPhone}`)
      .limit(1)
      .maybeSingle();

    return (data as VerificationProfileSummary) || null;
  }

  static async createOtp(
    channel: VerificationChannel,
    rawTarget: string,
    userId?: string | null
  ): Promise<{ success: boolean; code?: string; expiresAt?: string; error?: string; rateLimited?: boolean }> {
    const target = normalizeTarget(channel, rawTarget);
    if (!target) {
      return { success: false, error: `Valid ${channel} target is required.` };
    }

    const admin = getSupabaseAdminClient();
    const windowStartIso = new Date(Date.now() - OTP_WINDOW_MS).toISOString();

    const { count, error: countErr } = await admin
      .from('verification_codes')
      .select('id', { count: 'exact', head: true })
      .eq('channel', channel)
      .eq('target', target)
      .gte('created_at', windowStartIso);

    if (!countErr && (count || 0) >= OTP_MAX_SENDS_PER_WINDOW) {
      return {
        success: false,
        rateLimited: true,
        error: 'Too many verification requests. Please wait a few minutes and try again.',
      };
    }

    const code = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = new Date(Date.now() + OTP_WINDOW_MS).toISOString();
    const codeHash = hashOtp(channel, target, code);

    const { error: insertErr } = await admin.from('verification_codes').insert({
      user_id: userId || null,
      channel,
      target,
      code_hash: codeHash,
      expires_at: expiresAt,
      attempts: 0,
    });

    if (insertErr) {
      console.error('[VerificationService] Failed storing OTP:', insertErr);
      return { success: false, error: 'Could not generate verification code. Please try again.' };
    }

    return { success: true, code, expiresAt };
  }

  static async sendWhatsAppOtp(
    phone: string,
    userId?: string | null
  ): Promise<{ success: boolean; expiresAt?: string; error?: string; rateLimited?: boolean }> {
    const created = await this.createOtp('whatsapp', phone, userId);
    if (!created.success || !created.code) return created;

    const sendRes = await WhatsAppService.sendVerificationCode(phone, created.code);
    if (!sendRes.success) {
      return { success: false, error: sendRes.error || 'Failed to dispatch WhatsApp OTP.' };
    }

    return { success: true, expiresAt: created.expiresAt };
  }

  static async sendEmailOtp(
    email: string,
    userId?: string | null
  ): Promise<{ success: boolean; expiresAt?: string; error?: string; rateLimited?: boolean }> {
    const normalizedEmail = normalizeTarget('email', email);
    const created = await this.createOtp('email', normalizedEmail, userId);
    if (!created.success || !created.code) return created;

    const mailRes = await EmailService.send({
      to: normalizedEmail,
      subject: `Your Dissafyt Verification Code: ${created.code}`,
      text: `Your Dissafyt verification code is ${created.code}. It expires in 10 minutes. Never share this code with anyone.`,
      html: `
        <div style="background:#09090b;color:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;padding:32px;border-radius:12px;max-width:520px;margin:0 auto;">
          <p style="letter-spacing:0.18em;font-size:11px;color:#ff5500;font-weight:700;margin:0 0 12px;">DISSAFYT // VERIFICATION</p>
          <h1 style="font-size:22px;margin:0 0 12px;color:#ffffff;">Confirm your email address</h1>
          <p style="font-size:14px;color:#a1a1aa;line-height:1.5;margin:0 0 24px;">
            Reply in WhatsApp (or enter on Dissafyt) with this 6-digit code to verify your email and link your notifications:
          </p>
          <div style="background:#18181b;border:1px solid #27272a;border-radius:8px;padding:20px;text-align:center;font-size:32px;font-weight:800;letter-spacing:0.35em;color:#ffffff;margin-bottom:24px;">
            ${created.code}
          </div>
          <p style="font-size:12px;color:#71717a;margin:0;">This code expires in 10 minutes. Never share it with anyone.</p>
        </div>
      `,
    });

    if (!mailRes.success) {
      return { success: false, error: mailRes.error || 'Failed to send verification email.' };
    }

    return { success: true, expiresAt: created.expiresAt };
  }

  static async verifyOtp(
    channel: VerificationChannel,
    rawTarget: string,
    rawCode: string,
    options?: { updateProfileUserId?: string | null }
  ): Promise<{ valid: boolean; error?: string }> {
    const target = normalizeTarget(channel, rawTarget);
    const code = (rawCode || '').trim();

    if (!target || !/^\d{6}$/.test(code)) {
      return { valid: false, error: 'Please enter the 6-digit verification code.' };
    }

    const admin = getSupabaseAdminClient();
    const { data: row } = await admin
      .from('verification_codes')
      .select('*')
      .eq('channel', channel)
      .eq('target', target)
      .is('consumed_at', null)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!row) {
      return { valid: false, error: 'No active verification code found. Please request a new one.' };
    }

    if (new Date(row.expires_at).getTime() < Date.now()) {
      return { valid: false, error: 'Verification code has expired. Please request a new one.' };
    }

    if ((row.attempts || 0) >= OTP_MAX_VERIFY_ATTEMPTS) {
      return { valid: false, error: 'Too many invalid attempts. Please request a new verification code.' };
    }

    const expectedHash = hashOtp(channel, target, code);
    const matches = timingSafeHexMatch(expectedHash, row.code_hash);

    if (!matches) {
      await admin
        .from('verification_codes')
        .update({ attempts: (row.attempts || 0) + 1 })
        .eq('id', row.id);
      return { valid: false, error: 'Invalid verification code.' };
    }

    const nowIso = new Date().toISOString();
    await admin
      .from('verification_codes')
      .update({ consumed_at: nowIso, attempts: (row.attempts || 0) + 1 })
      .eq('id', row.id);

    const targetUserId = options?.updateProfileUserId || row.user_id;
    if (targetUserId) {
      const profileUpdate =
        channel === 'whatsapp'
          ? { phone: target, phone_verified_at: nowIso, updated_at: nowIso }
          : { email_verified_at: nowIso, updated_at: nowIso };
      await admin.from('profiles').update(profileUpdate).eq('id', targetUserId);
      await this.backfillConversationLinks(
        targetUserId,
        channel === 'email' ? target : null,
        channel === 'whatsapp' ? target : null
      );
    }

    return { valid: true };
  }

  /**
   * Stitches orphaned guest conversations (WhatsApp/Email/Voice) to a verified profile_id
   * so pre-signup chats immediately unify under one customer identity.
   */
  static async backfillConversationLinks(
    profileId: string,
    email?: string | null,
    phone?: string | null
  ): Promise<void> {
    if (!profileId) return;
    try {
      const admin = getSupabaseAdminClient();
      const orParts: string[] = [];
      const cleanEmail = (email || '').trim().toLowerCase();
      if (cleanEmail && cleanEmail.includes('@')) {
        orParts.push(`external_address.ilike.${cleanEmail}`);
      }
      const digits = (phone || '').replace(/[^0-9]/g, '');
      if (digits) {
        orParts.push(`external_address.eq.${digits}`);
        if (digits.startsWith('0') && digits.length === 10) {
          orParts.push(`external_address.eq.27${digits.slice(1)}`);
        } else if (digits.startsWith('27') && digits.length === 11) {
          orParts.push(`external_address.eq.0${digits.slice(2)}`);
        }
      }
      if (orParts.length === 0) return;

      await admin
        .from('conversations')
        .update({ profile_id: profileId, updated_at: new Date().toISOString() })
        .is('profile_id', null)
        .or(orParts.join(','));
    } catch (err) {
      console.warn('[VerificationService] backfillConversationLinks warning:', err);
    }
  }

  /**
   * Called inside WhatsApp chat after the user proves email ownership via 6-digit email OTP.
   * Because Meta already authenticates message.from (the sender's WhatsApp number),
   * both email_verified_at AND phone_verified_at can be stamped atomically.
   */
  static async linkVerifiedWhatsAppToEmail(
    phone: string,
    email: string,
    displayName?: string
  ): Promise<{ success: boolean; profile?: VerificationProfileSummary; isNewUser?: boolean; error?: string }> {
    const cleanPhone = WhatsAppService.formatPhoneNumber(phone);
    const normalizedEmail = normalizeTarget('email', email);
    const admin = getSupabaseAdminClient();
    const nowIso = new Date().toISOString();

    try {
      // 1. Look up existing profile by email
      const { data: existingProfile } = await admin
        .from('profiles')
        .select('id, email, full_name, phone, email_verified_at, phone_verified_at, whatsapp_opt_in, preferred_comms_channel')
        .ilike('email', normalizedEmail)
        .maybeSingle();

      if (existingProfile) {
        const { data: updated, error: updErr } = await admin
          .from('profiles')
          .update({
            phone: cleanPhone,
            phone_verified_at: nowIso,
            email_verified_at: existingProfile.email_verified_at || nowIso,
            whatsapp_opt_in: true,
            updated_at: nowIso,
          })
          .eq('id', existingProfile.id)
          .select('id, email, full_name, phone, email_verified_at, phone_verified_at, whatsapp_opt_in, preferred_comms_channel')
          .single();

        if (updErr) {
          return { success: false, error: updErr.message };
        }
        await this.backfillConversationLinks(updated.id, normalizedEmail, cleanPhone);
        return { success: true, profile: updated as VerificationProfileSummary, isNewUser: false };
      }

      // 2. Otherwise create a fresh Auth user (email already OTP-verified right now!)
      const randomPassword = `${crypto.randomBytes(18).toString('base64url')}!A1`;
      const { data: created, error: createErr } = await admin.auth.admin.createUser({
        email: normalizedEmail,
        password: randomPassword,
        email_confirm: true,
        user_metadata: { full_name: displayName || 'Dissafyt Member', phone: cleanPhone },
      });

      if (createErr || !created?.user) {
        return { success: false, error: createErr?.message || 'Could not create Dissafyt account.' };
      }

      const { data: profile, error: profErr } = await admin
        .from('profiles')
        .upsert(
          {
            id: created.user.id,
            email: normalizedEmail,
            full_name: displayName || 'Dissafyt Member',
            phone: cleanPhone,
            email_verified_at: nowIso,
            phone_verified_at: nowIso,
            whatsapp_opt_in: true,
            preferred_comms_channel: 'both',
            updated_at: nowIso,
          },
          { onConflict: 'id' }
        )
        .select('id, email, full_name, phone, email_verified_at, phone_verified_at, whatsapp_opt_in, preferred_comms_channel')
        .single();

      if (profErr) {
        return { success: false, error: profErr.message };
      }

      await this.backfillConversationLinks(profile.id, normalizedEmail, cleanPhone);
      return { success: true, profile: profile as VerificationProfileSummary, isNewUser: true };
    } catch (err: any) {
      console.error('[VerificationService] linkVerifiedWhatsAppToEmail error:', err);
      return { success: false, error: err.message || 'Account linking error.' };
    }
  }
}
