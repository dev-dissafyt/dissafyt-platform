import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdminClient } from '@dissafyt/database';
import { AuditService, FounderPassService } from '@dissafyt/api';
import { requireAdminAuth, isAuthFailure } from '@/lib/auth-guard';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

/**
 * GET /api/inbox/[id]
 * Loads full message thread + linked customer 360° context (bookings, orders, Annual Cut Pass, WA window).
 */
export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  const auth = await requireAdminAuth(request);
  if (isAuthFailure(auth)) return auth;

  if (auth.role !== 'admin') {
    return NextResponse.json({ error: 'Forbidden: Global admin access required.' }, { status: 403 });
  }

  const { id } = params;
  const admin = getSupabaseAdminClient();

  try {
    const { data: conversation, error } = await admin
      .from('conversations')
      .select(`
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
        rolling_summary,
        last_message_at,
        created_at,
        updated_at,
        profile:profiles!conversations_profile_id_fkey(id, full_name, email, phone, email_verified_at, phone_verified_at)
      `)
      .eq('id', id)
      .maybeSingle();

    if (error || !conversation) {
      return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });
    }

    const { data: messages } = await admin
      .from('conversation_messages')
      .select('id, conversation_id, direction, channel, role, body, tool_calls, metadata, created_at')
      .eq('conversation_id', id)
      .order('created_at', { ascending: true })
      .limit(200);

    const msgList = messages || [];
    const lastInboundMsg = [...msgList].reverse().find((m: any) => m.direction === 'inbound');
    const lastInboundAt = lastInboundMsg?.created_at || conversation.created_at;

    // WhatsApp freeform reply window: 24h standard, 72h for Click-to-WhatsApp Ad referrals
    const hasCtwaReferral = Boolean((conversation.entry_context as any)?.ctwa_clid);
    const windowHours = hasCtwaReferral ? 72 : 24;
    const windowExpiresAt =
      conversation.channel === 'whatsapp' && lastInboundAt
        ? new Date(new Date(lastInboundAt).getTime() + windowHours * 60 * 60 * 1000).toISOString()
        : null;
    const windowOpen = windowExpiresAt ? new Date(windowExpiresAt).getTime() > Date.now() : true;

    // Customer 360 context
    const profileObj = (conversation as any).profile || null;
    let bookings: any[] = [];
    let orders: any[] = [];
    let annualPass: any = null;

    const bookingQuery = admin
      .from('bookings')
      .select('id, start_time, status, payment_status, total_amount, location_id, service:services(name), staff:staff(display_name)')
      .order('start_time', { ascending: false })
      .limit(5);

    if (profileObj?.id) {
      const [{ data: bRows }, { data: oRows }, perk] = await Promise.all([
        bookingQuery.or(`customer_id.eq.${profileObj.id},notes.ilike.%${conversation.external_address}%`),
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
    } else if (conversation.channel === 'whatsapp' || conversation.channel === 'voice') {
      const { data: bRows } = await bookingQuery.ilike('notes', `%${conversation.external_address}%`);
      bookings = bRows || [];
    }

    return NextResponse.json({
      conversation: {
        ...conversation,
        last_inbound_at: lastInboundAt,
        wa_window_hours: conversation.channel === 'whatsapp' ? windowHours : null,
        wa_window_expires_at: windowExpiresAt,
        wa_window_open: windowOpen,
      },
      messages: msgList,
      customer_context: {
        bookings,
        orders,
        annual_pass: annualPass,
      },
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to load conversation' }, { status: 500 });
  }
}

/**
 * PATCH /api/inbox/[id]
 * Updates conversation status ('ai_active' | 'human_handover' | 'closed'), handover_reason, or read state.
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  const auth = await requireAdminAuth(request);
  if (isAuthFailure(auth)) return auth;

  if (auth.role !== 'admin') {
    return NextResponse.json({ error: 'Forbidden: Global admin access required.' }, { status: 403 });
  }

  const { id } = params;
  const admin = getSupabaseAdminClient();

  try {
    const body = await request.json();
    const updates: Record<string, any> = {
      updated_at: new Date().toISOString(),
    };

    if (body.status && ['ai_active', 'human_handover', 'closed'].includes(body.status)) {
      updates.status = body.status;
      if (body.status === 'human_handover') {
        updates.assigned_to = auth.userId;
        if (typeof body.handover_reason === 'string') {
          updates.handover_reason = body.handover_reason.slice(0, 400);
        }
      } else if (body.status === 'ai_active') {
        updates.handover_reason = null;
      }
    }

    if (body.markRead) {
      updates.last_admin_read_at = new Date().toISOString();
    }

    const { data, error } = await admin
      .from('conversations')
      .update(updates)
      .eq('id', id)
      .select('id, status, handover_reason, assigned_to, last_admin_read_at, updated_at')
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    if (body.status) {
      await AuditService.recordLog({
        actor_id: auth.userId,
        actor_email: auth.email,
        actor_role: auth.role,
        action: `inbox.status_${body.status}`,
        entity_type: 'conversation',
        entity_id: id,
        changes: updates,
      }).catch(() => {});
    }

    return NextResponse.json({ conversation: data });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to update conversation' }, { status: 400 });
  }
}
