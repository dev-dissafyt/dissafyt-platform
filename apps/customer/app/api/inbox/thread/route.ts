import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdminClient } from '@dissafyt/database';
import { FounderPassService } from '@dissafyt/api';
import { requireAdminAuth, isAuthFailure } from '@/lib/auth-guard';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

/**
 * GET /api/inbox/thread?profileId=...&addr=...&convId=...
 * Returns ONE merged chronological timeline across ALL channels (WhatsApp, Email, Voice)
 * belonging to a single customer, plus per-channel reply targets and Customer 360° context.
 */
export async function GET(request: NextRequest) {
  const auth = await requireAdminAuth(request);
  if (isAuthFailure(auth)) return auth;

  if (auth.role !== 'admin') {
    return NextResponse.json({ error: 'Forbidden: Global admin access required.' }, { status: 403 });
  }

  const admin = getSupabaseAdminClient();
  const { searchParams } = new URL(request.url);
  let profileId = (searchParams.get('profileId') || '').trim() || null;
  let addr = (searchParams.get('addr') || '').trim() || null;
  const convId = (searchParams.get('convId') || '').trim() || null;

  try {
    // Allow deep linking from ?c=<convId> WhatsApp handover alert
    if (convId && !profileId && !addr) {
      const { data: seedConv } = await admin
        .from('conversations')
        .select('id, profile_id, external_address')
        .eq('id', convId)
        .maybeSingle();
      if (!seedConv) {
        return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });
      }
      profileId = seedConv.profile_id || null;
      addr = seedConv.external_address || null;
    }

    if (!profileId && !addr) {
      return NextResponse.json({ error: 'Provide profileId, addr, or convId.' }, { status: 400 });
    }

    const selectFields = `
      id,
      tenant_id,
      profile_id,
      channel,
      external_address,
      external_thread_ref,
      status,
      active_agent,
      handover_reason,
      assigned_to,
      last_admin_read_at,
      location_id,
      entry_context,
      last_message_at,
      created_at,
      updated_at,
      profile:profiles!conversations_profile_id_fkey(id, full_name, email, phone, email_verified_at, phone_verified_at)
    `;

    let convQuery = admin
      .from('conversations')
      .select(selectFields)
      .order('last_message_at', { ascending: false });

    if (profileId) {
      convQuery = convQuery.eq('profile_id', profileId);
    } else if (addr) {
      convQuery = convQuery.ilike('external_address', addr);
    }

    const { data: convRows, error } = await convQuery;
    if (error || !convRows || convRows.length === 0) {
      return NextResponse.json({ error: 'No conversations found for this customer.' }, { status: 404 });
    }

    const convIds = convRows.map((c: any) => c.id);
    const { data: allMessages } = await admin
      .from('conversation_messages')
      .select('id, conversation_id, direction, channel, role, body, tool_calls, metadata, created_at')
      .in('conversation_id', convIds)
      .order('created_at', { ascending: true })
      .limit(400);

    const messages = allMessages || [];

    // Compute reply target per channel (newest conversation for each channel)
    const replyTargets: Record<string, any> = {};
    for (const c of convRows as any[]) {
      if (replyTargets[c.channel]) continue;
      const lastInboundMsg = [...messages]
        .reverse()
        .find((m: any) => m.conversation_id === c.id && m.direction === 'inbound');
      const lastInboundAt = lastInboundMsg?.created_at || c.created_at;
      const hasCtwa = Boolean((c.entry_context as any)?.ctwa_clid);
      const windowHours = c.channel === 'whatsapp' ? (hasCtwa ? 72 : 24) : null;
      const windowExpiresAt =
        windowHours && lastInboundAt
          ? new Date(new Date(lastInboundAt).getTime() + windowHours * 3600000).toISOString()
          : null;
      const windowOpen = windowExpiresAt ? new Date(windowExpiresAt).getTime() > Date.now() : true;

      replyTargets[c.channel] = {
        conversation_id: c.id,
        channel: c.channel,
        external_address: c.external_address,
        status: c.status,
        wa_window_hours: windowHours,
        wa_window_expires_at: windowExpiresAt,
        wa_window_open: windowOpen,
      };
    }

    const primaryConv = convRows[0] as any;
    const rawProfile: any = (convRows as any[]).find((c: any) => c.profile)?.profile || null;
    const profileObj: any = Array.isArray(rawProfile) ? rawProfile[0] || null : rawProfile;
    const needsHuman = convRows.some((c: any) => c.status === 'human_handover');
    const handoverReason = convRows.find((c: any) => c.handover_reason)?.handover_reason || null;
    const entryContext = convRows.find((c: any) => c.entry_context)?.entry_context || null;

    // Customer 360 context
    let bookings: any[] = [];
    let orders: any[] = [];
    let annualPass: any = null;
    const phoneDigits =
      (profileObj?.phone || convRows.find((c: any) => c.channel === 'whatsapp')?.external_address || '')
        .replace(/[^0-9]/g, '');

    const bookingQuery = admin
      .from('bookings')
      .select('id, start_time, status, payment_status, total_amount, location_id, service:services(name), staff:staff(display_name)')
      .order('start_time', { ascending: false })
      .limit(5);

    if (profileObj?.id) {
      const orParts = [`customer_id.eq.${profileObj.id}`];
      if (phoneDigits) orParts.push(`notes.ilike.%${phoneDigits}%`);
      const [{ data: bRows }, { data: oRows }, perk] = await Promise.all([
        bookingQuery.or(orParts.join(',')),
        admin
          .from('orders')
          .select('id, order_number, status, total, balance_due, created_at')
          .eq('user_id', profileObj.id)
          .order('created_at', { ascending: false })
          .limit(5),
        FounderPassService.getActiveAnnualPassDiscountPerk({
          userId: profileObj.id,
          email: profileObj.email,
        }).catch(() => null),
      ]);
      bookings = bRows || [];
      orders = oRows || [];
      annualPass = perk;
    } else if (phoneDigits) {
      const { data: bRows } = await bookingQuery.ilike('notes', `%${phoneDigits}%`);
      bookings = bRows || [];
    }

    // Also resolve active staff operator display name for reply signature preview
    const { data: operatorProfile } = await admin
      .from('profiles')
      .select('full_name')
      .eq('id', auth.userId)
      .maybeSingle();

    const operatorDisplayName =
      operatorProfile?.full_name?.trim() || auth.email.split('@')[0];

    return NextResponse.json({
      customer: {
        customer_key: profileObj?.id ? `p:${profileObj.id}` : `a:${primaryConv.external_address}`,
        profile_id: profileObj?.id || null,
        profile: profileObj,
        display_name: profileObj?.full_name || primaryConv.external_address,
        primary_address: primaryConv.external_address,
        needs_human: needsHuman,
        handover_reason: handoverReason,
        entry_context: entryContext,
        channels: Object.keys(replyTargets),
        default_reply_channel:
          replyTargets[primaryConv.channel] && primaryConv.channel !== 'voice'
            ? primaryConv.channel
            : replyTargets.whatsapp
              ? 'whatsapp'
              : replyTargets.email
                ? 'email'
                : primaryConv.channel,
      },
      conversations: convRows,
      reply_targets: replyTargets,
      messages,
      operator_display_name: operatorDisplayName,
      customer_context: {
        bookings,
        orders,
        annual_pass: annualPass,
      },
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to load unified customer thread' }, { status: 500 });
  }
}
