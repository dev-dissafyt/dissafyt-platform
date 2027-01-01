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
 * Returns both thread-level `conversations` (used by Customer 360 drawer)
 * and customer-grouped `customers` (used by Customer-first Unified Inbox).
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
    const { data: allStatusRows } = await admin
      .from('conversations')
      .select('id, profile_id, external_address, status, last_message_at, last_admin_read_at');

    const counts = {
      all: 0,
      human_handover: 0,
      ai_active: 0,
      closed: 0,
      unread: 0,
    };

    // Count unique customers needing human attention for sidebar badge
    const handoverCustomers = new Set<string>();
    const allCustomersSet = new Set<string>();

    for (const row of allStatusRows || []) {
      const custKey = row.profile_id ? `p:${row.profile_id}` : `a:${row.external_address}`;
      allCustomersSet.add(custKey);
      counts.all += 1;
      if (row.status === 'human_handover') {
        counts.human_handover += 1;
        handoverCustomers.add(custKey);
      } else if (row.status === 'ai_active') {
        counts.ai_active += 1;
      } else if (row.status === 'closed') {
        counts.closed += 1;
      }

      if (
        !row.last_admin_read_at ||
        new Date(row.last_message_at).getTime() > new Date(row.last_admin_read_at).getTime()
      ) {
        counts.unread += 1;
      }
    }

    if (summaryOnly) {
      return NextResponse.json({
        counts: {
          ...counts,
          unique_customers: allCustomersSet.size,
          customers_needing_human: handoverCustomers.size,
        },
      });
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
      .limit(200);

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

    const lastMessageByConv = new Map<string, any>();
    const lastInboundByConv = new Map<string, string>();

    if (convIds.length > 0) {
      const { data: msgRows } = await admin
        .from('conversation_messages')
        .select('conversation_id, direction, role, body, channel, metadata, created_at')
        .in('conversation_id', convIds)
        .order('created_at', { ascending: false })
        .limit(Math.min(convIds.length * 10, 800));

      for (const m of msgRows || []) {
        if (!lastMessageByConv.has(m.conversation_id)) {
          lastMessageByConv.set(m.conversation_id, m);
        }
        if (m.direction === 'inbound' && !lastInboundByConv.has(m.conversation_id)) {
          lastInboundByConv.set(m.conversation_id, m.created_at);
        }
      }
    }

    const enrichedConvs = convRows.map((c: any) => {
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

    // Build Customer-first consolidated list (ONE row per customer across WhatsApp, Email, Voice)
    const customerMap = new Map<string, any>();
    for (const c of enrichedConvs) {
      const key = c.profile_id ? `p:${c.profile_id}` : `a:${c.external_address}`;
      const existing = customerMap.get(key);
      if (!existing) {
        customerMap.set(key, {
          customer_key: key,
          profile_id: c.profile_id || null,
          profile: c.profile || null,
          display_name: c.profile?.full_name || c.external_address,
          primary_address: c.external_address,
          channels: [c.channel],
          conversation_ids: [c.id],
          primary_conversation_id: c.id,
          statuses: [c.status],
          needs_human: c.status === 'human_handover',
          has_ai_active: c.status === 'ai_active',
          is_unread: c.is_unread,
          active_agent: c.active_agent,
          handover_reason: c.handover_reason || null,
          entry_context: c.entry_context || null,
          last_message_at: c.last_message_at,
          last_message: c.last_message,
          conversation_count: 1,
        });
      } else {
        existing.conversation_count += 1;
        existing.conversation_ids.push(c.id);
        if (!existing.channels.includes(c.channel)) existing.channels.push(c.channel);
        if (!existing.statuses.includes(c.status)) existing.statuses.push(c.status);
        if (c.status === 'human_handover') {
          existing.needs_human = true;
          if (!existing.handover_reason && c.handover_reason) existing.handover_reason = c.handover_reason;
        }
        if (c.status === 'ai_active') existing.has_ai_active = true;
        if (c.is_unread) existing.is_unread = true;
        if (!existing.entry_context && c.entry_context) existing.entry_context = c.entry_context;
        if (new Date(c.last_message_at).getTime() > new Date(existing.last_message_at).getTime()) {
          existing.last_message_at = c.last_message_at;
          existing.last_message = c.last_message;
          existing.primary_conversation_id = c.id;
          existing.active_agent = c.active_agent;
        }
      }
    }

    let customers = Array.from(customerMap.values());

    if (statusFilter === 'human_handover') {
      customers = customers.filter((cu) => cu.needs_human);
    } else if (statusFilter === 'ai_active') {
      customers = customers.filter((cu) => cu.has_ai_active && !cu.needs_human);
    } else if (statusFilter === 'closed') {
      customers = customers.filter((cu) => !cu.needs_human && !cu.has_ai_active);
    }

    if (channelFilter !== 'all') {
      customers = customers.filter((cu) => cu.channels.includes(channelFilter));
    }

    if (q) {
      customers = customers.filter((cu) => {
        const hay = [
          cu.display_name,
          cu.primary_address,
          cu.profile?.email,
          cu.profile?.phone,
          cu.handover_reason,
          cu.last_message?.body,
          cu.entry_context?.headline,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        return hay.includes(q);
      });
    }

    customers.sort((a, b) => {
      if (a.needs_human !== b.needs_human) return a.needs_human ? -1 : 1;
      return new Date(b.last_message_at).getTime() - new Date(a.last_message_at).getTime();
    });

    // Also filter flat conversations for backwards compatibility
    let filteredConvs = enrichedConvs;
    if (statusFilter !== 'all') {
      filteredConvs = filteredConvs.filter((c: any) => c.status === statusFilter);
    }
    if (channelFilter !== 'all') {
      filteredConvs = filteredConvs.filter((c: any) => c.channel === channelFilter);
    }

    return NextResponse.json({
      counts: {
        ...counts,
        unique_customers: customerMap.size,
        customers_needing_human: Array.from(customerMap.values()).filter((cu) => cu.needs_human).length,
      },
      customers,
      conversations: filteredConvs,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to load inbox' }, { status: 500 });
  }
}
