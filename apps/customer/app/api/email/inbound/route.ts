import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { AuditService, EmailService, OmnichannelOrchestrator, WhatsAppService } from '@dissafyt/api';
import { getSupabaseAdminClient } from '@dissafyt/database';

export const dynamic = 'force-dynamic';

async function fetchResendReceivedEmail(emailId: string): Promise<{ text?: string; html?: string; headers?: Record<string, string>; error?: string }> {
  const apiKey = process.env.RESEND_API_KEY || process.env.RESEND_API;
  if (!apiKey) return { error: 'RESEND_API_KEY missing' };
  try {
    const res = await fetch(`https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!res.ok) {
      return { error: `Resend receiving fetch HTTP ${res.status}` };
    }
    const json = await res.json();
    return {
      text: typeof json?.text === 'string' ? json.text : undefined,
      html: typeof json?.html === 'string' ? json.html : undefined,
      headers: json?.headers && typeof json.headers === 'object' ? json.headers : undefined,
    };
  } catch (err: any) {
    return { error: err?.message || 'Resend receiving fetch failed' };
  }
}

function stripQuotedReply(text: string): string {
  const lines = (text || '').replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^On .+ wrote:$/i.test(trimmed)) break;
    if (/^From:\s+.+$/i.test(trimmed) && out.length > 0) break;
    if (/^-{3,}\s*Original Message\s*-{3,}$/i.test(trimmed)) break;
    if (trimmed.startsWith('>')) continue;
    out.push(line);
  }
  const cleaned = out.join('\n').trim();
  return cleaned || (text || '').trim();
}

function extractEmailAddress(raw: string): { email: string; name?: string } {
  const match = (raw || '').match(/^(?:"?([^"<]+)"?\s*)?<([^>]+)>$/);
  if (match) {
    return { name: match[1]?.trim() || undefined, email: match[2].trim().toLowerCase() };
  }
  return { email: (raw || '').trim().toLowerCase() };
}

function stripHtml(html: string): string {
  return (html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function verifyOptionalSignature(rawBody: string, request: NextRequest): boolean {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret) return true;
  const sig = request.headers.get('x-resend-signature') || request.headers.get('svix-signature') || '';
  if (!sig) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  try {
    return sig.includes(expected);
  } catch {
    return false;
  }
}

/**
 * POST /api/email/inbound
 * Resend Inbound Email webhook feeding the exact same OmnichannelOrchestrator as WhatsApp.
 * Replies with a clean threaded Dissafyt email via Resend.
 */
export async function POST(request: NextRequest) {
  try {
    const rawBody = await request.text();
    if (!verifyOptionalSignature(rawBody, request)) {
      return NextResponse.json({ error: 'Invalid webhook signature' }, { status: 401 });
    }

    let payload: any;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return NextResponse.json({ error: 'Invalid JSON payload' }, { status: 400 });
    }

    // Resend Inbound wraps events under `{ type: 'email.received', data: { ... } }`; also support flat payloads
    const data = payload?.data || payload;
    const rawFrom = Array.isArray(data.from) ? data.from[0] : data.from || '';
    const { email: senderEmail, name: senderName } = extractEmailAddress(String(rawFrom));
    const toList = Array.isArray(data.to)
      ? data.to.map((addr: any) => extractEmailAddress(String(addr)).email)
      : data.to
        ? [extractEmailAddress(String(data.to)).email]
        : [];
    const subject = String(data.subject || 'Dissafyt Inquiry').trim();
    const messageId = data.message_id || data.messageId || data.headers?.['message-id'] || null;
    const emailId = data.email_id || data.emailId || null;
    let rawText = String(data.text || '').trim();
    let rawHtml = String(data.html || '').trim();
    let fetchError: string | null = null;

    // Resend's email.received webhook omits bodies; fetch full content from /emails/receiving/:id
    let receivedHeaders: Record<string, string> = data.headers || {};
    if (!rawText && !rawHtml && emailId) {
      const fetched = await fetchResendReceivedEmail(String(emailId));
      if (fetched.text) rawText = fetched.text.trim();
      if (fetched.html) rawHtml = fetched.html.trim();
      if (fetched.headers) receivedHeaders = { ...receivedHeaders, ...fetched.headers };
      if (fetched.error) fetchError = fetched.error;
    }

    const rawBodyCombined = rawText || stripHtml(rawHtml);
    const textBody = stripQuotedReply(rawBodyCombined);
    const toListLower = toList.map((a: string) => a.toLowerCase());
    const ccList: string[] = Array.isArray(data.cc)
      ? data.cc.map((addr: any) => extractEmailAddress(String(addr)).email.toLowerCase())
      : [];
    const recipientList = [...toListLower, ...ccList];

    await AuditService.recordLog({
      actor_email: senderEmail || 'unknown@email.dissafyt.com',
      actor_role: 'customer',
      action: 'email.inbound_received',
      entity_type: 'email_conversation',
      entity_id: String(emailId || messageId || senderEmail || 'unknown'),
      entity_name: senderName || senderEmail,
      changes: {
        event_type: payload?.type || 'flat',
        to: toListLower,
        cc: ccList,
        message_id: messageId,
        subject: subject.slice(0, 140),
        has_body: Boolean(textBody),
        fetched_via_api: Boolean(!data.text && !data.html && emailId),
        fetch_error: fetchError,
      },
    }).catch(() => {});

    if (!senderEmail || !senderEmail.includes('@') || !textBody) {
      return NextResponse.json(
        { status: 'ignored', reason: 'missing_sender_or_body', fetchError },
        { status: 200 }
      );
    }

    // ONLY ingest emails addressed to letstalk@dissafyt.com (ignores concierge@ no-reply & personal staff mailboxes like curtislee@)
    if (recipientList.length > 0 && !recipientList.includes('letstalk@dissafyt.com')) {
      return NextResponse.json({ status: 'ignored', reason: 'not_inbox_mailbox' }, { status: 200 });
    }

    // Auto-reply / out-of-office loop guard
    const lowerHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(receivedHeaders || {})) {
      lowerHeaders[k.toLowerCase()] = String(v || '').toLowerCase();
    }
    const isAutoSubmitted =
      Boolean(lowerHeaders['auto-submitted'] && lowerHeaders['auto-submitted'] !== 'no') ||
      ['bulk', 'junk', 'auto_reply'].includes(lowerHeaders['precedence'] || '');

    if (
      isAutoSubmitted ||
      senderEmail === 'letstalk@dissafyt.com' ||
      senderEmail === 'concierge@dissafyt.com' ||
      senderEmail.includes('no-reply') ||
      senderEmail.includes('noreply') ||
      senderEmail.includes('mailer-daemon') ||
      senderEmail.includes('postmaster')
    ) {
      return NextResponse.json({ status: 'ignored', reason: 'loop_protection' }, { status: 200 });
    }

    // Deduplicate webhook retries / multi-recipient duplicates by RFC Message-ID or Resend email_id
    const admin = getSupabaseAdminClient();
    if (messageId) {
      const { data: dupMsg } = await admin
        .from('conversation_messages')
        .select('id')
        .eq('channel', 'email')
        .eq('metadata->>message_id', String(messageId))
        .limit(1)
        .maybeSingle();
      if (dupMsg) {
        return NextResponse.json({ status: 'ignored', reason: 'duplicate_message_id' }, { status: 200 });
      }
    }
    if (emailId) {
      const { data: dupEmail } = await admin
        .from('conversation_messages')
        .select('id')
        .eq('channel', 'email')
        .eq('metadata->>resend_email_id', String(emailId))
        .limit(1)
        .maybeSingle();
      if (dupEmail) {
        return NextResponse.json({ status: 'ignored', reason: 'duplicate_email_id' }, { status: 200 });
      }
    }

    const orchRes = await OmnichannelOrchestrator.handle({
      tenantId: 'dissafyt',
      channel: 'email',
      fromAddress: senderEmail,
      senderName,
      subject,
      threadRef: messageId,
      text: `Subject: ${subject}\n\n${textBody}`,
      metadata: {
        to: toListLower.length > 0 ? toListLower : ['letstalk@dissafyt.com'],
        subject,
        ...(messageId ? { message_id: String(messageId) } : {}),
        ...(emailId ? { resend_email_id: String(emailId) } : {}),
      },
    });

    if (orchRes.reason === 'human_handover') {
      const alertPhone = process.env.ADMIN_ALERT_PHONE || process.env.HUMAN_WHATSAPP_NUMBER || '27818082570';
      await WhatsAppService.sendTextMessage(
        alertPhone,
        `📧 *EMAIL HANDOVER MESSAGE*\n\n*From:* ${senderName || senderEmail} (${senderEmail})\n*Subject:* ${subject}\n*Message:* "${textBody.slice(0, 300)}"\n*Open Inbox:* https://admin.dissafyt.com/inbox?c=${orchRes.conversationId}`
      ).catch(() => {});
      return NextResponse.json(
        { status: 'human_handover_forwarded', conversationId: orchRes.conversationId },
        { status: 200 }
      );
    }

    if (!orchRes.handled || !orchRes.replyText) {
      return NextResponse.json(
        { status: 'logged', reason: orchRes.reason || 'not_replied', conversationId: orchRes.conversationId },
        { status: 200 }
      );
    }

    const replySubject = subject.toLowerCase().startsWith('re:') ? subject : `Re: ${subject}`;
    const safeHtmlBody = escapeHtml(orchRes.replyText)
      .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" style="color:#ff5500;text-decoration:underline;">$1</a>')
      .replace(/\n/g, '<br/>');

    await EmailService.send({
      from: EmailService.SUPPORT_FROM,
      replyTo: 'letstalk@dissafyt.com',
      to: senderEmail,
      subject: replySubject,
      text: orchRes.replyText,
      html: `
        <div style="background:#09090b;color:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;padding:28px;border-radius:12px;max-width:600px;margin:0 auto;">
          <p style="letter-spacing:0.18em;font-size:11px;color:#ff5500;font-weight:700;margin:0 0 16px;">DISSAFYT // CONCIERGE</p>
          <div style="font-size:14px;line-height:1.6;color:#e4e4e7;">${safeHtmlBody}</div>
          <hr style="border:none;border-top:1px solid #27272a;margin:24px 0 14px;" />
          <p style="font-size:11px;color:#71717a;margin:0;">Dissafyt &amp; Ace of Fyt • Cape Town • Reply directly to continue this thread.</p>
        </div>
      `,
    });

    return NextResponse.json({
      status: 'replied',
      conversationId: orchRes.conversationId,
      agent: orchRes.agent,
      escalated: Boolean(orchRes.escalated),
    });
  } catch (err: any) {
    console.error('[Inbound Email Webhook] Error:', err);
    return NextResponse.json({ error: err.message || 'Internal error' }, { status: 500 });
  }
}
