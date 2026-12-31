import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdminClient } from '@dissafyt/database';
import { requireAdminAuth, isAuthFailure } from '@/lib/auth-guard';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

function normalizeDigits(raw?: string | null): string {
  return (raw || '').replace(/[^0-9]/g, '');
}

/**
 * GET /api/inbox
 * Lists omnichannel conversations (WhatsApp, Email, Voice transcripts) with status counts.
 * Global admin only for v1.
 */
export async function GET(request: NextRequest) {
  const auth = await requireAdminAuth(request);
  if (isAuthFailure(auth)) return auth;

  if (auth.role !== 'admin') {
    return NextResponse.json(
      { error: 'Forbidden: Unified Inbox is currently restricted to global administrators.' },
      { status: 403 }
    );
  }

  const admin = getSupabaseAdminClient();
  const { searchParams } = new URL(request.url);
  const summaryOnly = searchParams.get('summary') === '1';
  const statusFilter = searchParams.get('status') || 'all';
  const channelFilter = searchParams.get('channel') || 'all';
  const q = (searchParams.get('q') || '').trim().toLowerCase();
  const profileId = (searchParams.get('profileId') || '').trim();
  const phoneFilter = normalizeDigits(searchParams.get('phone'));
  const emailFilter = (searchParams.get('email') || '').trim().toLowerCase();

  try {
    // Counts for badges & tabs
    const { data: allStatusRows } = await admin
      .from('conversations')
      .select('id, status, last_message_at, last_admin_read_at');

    const counts = {
      all: 0,
      human_handover: 0,
      ai_active: 0,
      closed: 0,
      unread: 0,
    };

    for (const row of allStatusRows || []) {
      counts.all += 1;
      if (row.status === 'human_handover') counts.human_handover += 1;
      else if (row.status === 'ai_active') counts.ai_active += 1;
      else if (row.status === 'closed') counts.closed += 1;

      if (
        !row.last_admin_read_at ||
        new Date(row.last_message_at).getTime() > new Date(row.last_admin_read_at).getTime()
      ) {
        counts.unread += 1;
      }
    }

    if (summaryOnly) {
      return NextResponse.json({ counts });
    }

    let query = admin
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
      .order('last_message_at', { ascending: false })
      .limit(100);

    if (statusFilter !== 'all') {
      query = query.eq('status', statusFilter);
    }
    if (channelFilter !== 'all') {
      query = query.eq('channel', channelFilter);
    }

    // Customer 360 lookup matches linked profile_id OR matching phone/email address
    if (profileId || phoneFilter || emailFilter) {
      const orParts: string[] = [];
      if (profileId) orParts.push(`profile_id.eq.${profileId}`);
      if (emailFilter) orParts.push(`external_address.ilike.${emailFilter}`);
      if (phoneFilter) {
        orParts.push(`external_address.eq.${phoneFilter}`);
        if (phoneFilter.startsWith('0') && phoneFilter.length === 10) {
          orParts.push(`external_address.eq.27${phoneFilter.slice(1)}`);
        } else if (phoneFilter.startsWith('27') && phoneFilter.length === 11) {
          orParts.push(`external_address.eq.0${phoneFilter.slice(2)}`);
        }
      }
      if (orParts.length > 0) {
        query = query.or(orParts.join(','));
      }
    }

    const { data: conversations, error } = await query;
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    const convRows = conversations || [];
    const convIds = convRows.map((c: any) => c.id);

    // Fetch latest message preview & latest inbound timestamp per conversation
    const lastMessageByConv = new Map<string, any>();
    const lastInboundByConv = new Map<string, string>();

    if (convIds.length > 0) {
      const { data: msgRows } = await admin
        .from('conversation_messages')
        .select('conversation_id, direction, role, body, channel, metadata, created_at')
        .in('conversation_id', convIds)
        .order('created_at', { ascending: false })
        .limit(Math.min(convIds.length * 10, 600));

      for (const m of msgRows || []) {
        if (!lastMessageByConv.has(m.conversation_id)) {
          lastMessageByConv.set(m.conversation_id, m);
        }
        if (m.direction === 'inbound' && !lastInboundByConv.has(m.conversation_id)) {
          lastInboundByConv.set(m.conversation_id, m.created_at);
        }
      }
    }

    let items = convRows.map((c: any) => {
      const lastMsg = lastMessageByConv.get(c.id) || null;
      const lastInboundAt = lastInboundByConv.get(c.id) || c.last_message_at;
      const isUnread =
        !c.last_admin_read_at ||
        new Date(c.last_message_at).getTime() > new Date(c.last_admin_read_at).getTime();

      return {
        ...c,
        last_message: lastMsg,
        last_inbound_at: lastInboundAt,
        is_unread: isUnread,
      };
    });

    if (q) {
      items = items.filter((item: any) => {
        const hay = [
          item.external_address,
          item.profile?.full_name,
          item.profile?.email,
          item.profile?.phone,
          item.handover_reason,
          item.last_message?.body,
          item.entry_context?.headline,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        return hay.includes(q);
      });
    }

    // Sort human_handover threads first when viewing 'all'
    if (statusFilter === 'all' && !profileId && !phoneFilter && !emailFilter) {
      items.sort((a: any, b: any) => {
        const aHand = a.status === 'human_handover' ? 0 : 1;
        const bHand = b.status === 'human_handover' ? 0 : 1;
        if (aHand !== bHand) return aHand - bHand;
        return new Date(b.last_message_at).getTime() - new Date(a.last_message_at).getTime();
      });
    }

    return NextResponse.json({ counts, conversations: items });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to load inbox' }, { status: 500 });
  }
}
