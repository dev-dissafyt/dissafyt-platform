import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdminClient } from '@dissafyt/database';
import { AuditService, EmailService, WhatsAppService } from '@dissafyt/api';
import { requireAdminAuth, isAuthFailure } from '@/lib/auth-guard';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * POST /api/inbox/[id]/reply
 * Sends a human reply on WhatsApp or Email, persists it as role='human',
 * and switches status to 'human_handover' so AI doesn't talk over the admin.
 */
export async function POST(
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
    const rawReplyText = String(body.text || '').trim();
    const signWithName = body.signWithName !== false;
    if (!rawReplyText) {
      return NextResponse.json({ error: 'Reply text cannot be empty.' }, { status: 400 });
    }

    // Resolve human operator's real display name (falls back to email handle)
    const { data: opProfile } = await admin
      .from('profiles')
      .select('full_name')
      .eq('id', auth.userId)
      .maybeSingle();
    const senderDisplayName =
      opProfile?.full_name?.trim() || auth.email.split('@')[0];

    const { data: conversation, error: convErr } = await admin
      .from('conversations')
      .select('id, channel, external_address, external_thread_ref, status, entry_context, created_at')
      .eq('id', id)
      .maybeSingle();

    if (convErr || !conversation) {
      return NextResponse.json({ error: 'Conversation not found.' }, { status: 404 });
    }

    if (conversation.channel === 'voice') {
      return NextResponse.json(
        { error: 'Voice threads are read-only transcripts. Follow up via WhatsApp or Email instead.' },
        { status: 400 }
      );
    }

    let externalMessageId: string | null = null;

    const formattedReply =
      signWithName
        ? conversation.channel === 'whatsapp'
          ? `*${senderDisplayName}:*\n${rawReplyText}`
          : `${rawReplyText}\n\n— ${senderDisplayName}, Dissafyt Team`
        : rawReplyText;

    if (conversation.channel === 'whatsapp') {
      // Check Meta freeform session window (24h standard, 72h for Click-to-WhatsApp Ad referrals)
      const { data: lastInbound } = await admin
        .from('conversation_messages')
        .select('created_at')
        .eq('conversation_id', id)
        .eq('direction', 'inbound')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      const windowHours = (conversation.entry_context as any)?.ctwa_clid ? 72 : 24;
      const lastInboundMs = new Date(lastInbound?.created_at || conversation.created_at).getTime();
      if (Date.now() - lastInboundMs > windowHours * 60 * 60 * 1000) {
        return NextResponse.json(
          {
            error: `WhatsApp ${windowHours}h freeform reply window has expired. Send an approved template message or wait for the customer to message again.`,
          },
          { status: 409 }
        );
      }

      const sendRes = await WhatsAppService.sendTextMessage(conversation.external_address, formattedReply);
      if (!sendRes.success) {
        return NextResponse.json(
          { error: sendRes.error || 'WhatsApp failed to deliver reply.' },
          { status: 502 }
        );
      }
      externalMessageId = (sendRes as any).messageId || null;
    } else if (conversation.channel === 'email') {
      const { data: lastInboundEmail } = await admin
        .from('conversation_messages')
        .select('metadata')
        .eq('conversation_id', id)
        .eq('direction', 'inbound')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      const origSubject = String((lastInboundEmail?.metadata as any)?.subject || 'Dissafyt Concierge');
      const replySubject = origSubject.toLowerCase().startsWith('re:') ? origSubject : `Re: ${origSubject}`;
      const safeHtml = escapeHtml(formattedReply)
        .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" style="color:#ff5500;text-decoration:underline;">$1</a>')
        .replace(/\n/g, '<br/>');

      const emailRes = await EmailService.send({
        from: `${senderDisplayName} — Dissafyt <letstalk@dissafyt.com>`,
        replyTo: 'letstalk@dissafyt.com',
        to: conversation.external_address,
        subject: replySubject,
        text: formattedReply,
        html: `
          <div style="background:#09090b;color:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;padding:28px;border-radius:12px;max-width:600px;margin:0 auto;">
            <p style="letter-spacing:0.18em;font-size:11px;color:#ff5500;font-weight:700;margin:0 0 16px;">DISSAFYT // TEAM REPLY</p>
            <div style="font-size:14px;line-height:1.6;color:#e4e4e7;">${safeHtml}</div>
            <hr style="border:none;border-top:1px solid #27272a;margin:24px 0 14px;" />
            <p style="font-size:11px;color:#71717a;margin:0;">Dissafyt &amp; Ace of Fyt • Cape Town • Reply directly to continue this thread.</p>
          </div>
        `,
      });
      if (!emailRes.success) {
        return NextResponse.json(
          { error: emailRes.error || 'Resend failed to send email reply.' },
          { status: 502 }
        );
      }
      externalMessageId = (emailRes as any).id || null;
    }

    const nowIso = new Date().toISOString();

    const { data: savedMsg, error: msgErr } = await admin
      .from('conversation_messages')
      .insert({
        conversation_id: id,
        direction: 'outbound',
        channel: conversation.channel,
        role: 'human',
        body: formattedReply,
        metadata: {
          sent_by_email: auth.email,
          sent_by_name: senderDisplayName,
          sent_by_user_id: auth.userId,
          ...(externalMessageId ? { external_message_id: externalMessageId } : {}),
        },
      })
      .select('id, conversation_id, direction, channel, role, body, tool_calls, metadata, created_at')
      .single();

    if (msgErr) {
      return NextResponse.json({ error: msgErr.message }, { status: 500 });
    }

    // Pause AI automatically whenever a human steps in
    await admin
      .from('conversations')
      .update({
        status: 'human_handover',
        assigned_to: auth.userId,
        last_message_at: nowIso,
        last_admin_read_at: nowIso,
        updated_at: nowIso,
      })
      .eq('id', id);

    await AuditService.recordLog({
      actor_id: auth.userId,
      actor_email: auth.email,
      actor_role: auth.role,
      action: 'inbox.human_reply',
      entity_type: 'conversation',
      entity_id: id,
      changes: {
        channel: conversation.channel,
        to: conversation.external_address,
        length: formattedReply.length,
        sent_by_name: senderDisplayName,
      },
    }).catch(() => {});

    return NextResponse.json({ message: savedMsg });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to send reply' }, { status: 500 });
  }
}
