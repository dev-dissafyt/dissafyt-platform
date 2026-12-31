import { getSupabaseAdminClient } from '@dissafyt/database';
import { VerificationService, VerificationProfileSummary } from '../whatsapp/verification-service';
import { runLlmChat } from './llm-adapter';
import { executeTool, getToolsForAgent } from './tools';
import {
  ChatMessage,
  InboundEnvelope,
  OrchestratorChannel,
  OrchestratorResult,
  OrchestratorTenant,
  SpecialistAgent,
} from './types';

const DEFAULT_TENANT: OrchestratorTenant = {
  id: 'dissafyt',
  brand_name: 'Dissafyt & Ace of Fyt',
  system_persona:
    'You are the sharp, warm, human-sounding Cape Town concierge for Dissafyt & Ace of Fyt (barbershop, mobile house-call barbers, Annual Cut Pass 12/24, and streetwear drops). Keep replies natural, concise, and helpful. Never invent prices, time slots, fees, or links — ALWAYS call tools first for real data.',
  escalation_phone: '27818082570',
  escalation_email: 'letstalk@dissafyt.com',
  llm_provider: 'openai_compatible',
  llm_model: 'openai/gpt-oss-120b',
  active_channels: ['whatsapp', 'email', 'voice'],
  is_active: true,
};

function routeIntent(text: string): SpecialistAgent {
  const lower = (text || '').toLowerCase();
  if (/(verify|otp|code|sign ?up|sign ?in|log ?in|register|link my email|account)/.test(lower)) {
    return 'account';
  }
  if (/(pay|payfast|order|hoodie|shirt|garment|pre-?order|batch|pass|1000|2000|discount|drop)/.test(lower)) {
    return 'commerce';
  }
  if (/(book|haircut|cut|fade|beard|slot|time|tomorrow|today|friday|saturday|house ?call|come to me|mobile barber|travel)/.test(lower)) {
    return 'booking';
  }
  return 'support';
}

function channelFormattingRules(channel: OrchestratorChannel): string {
  if (channel === 'voice') {
    return 'CHANNEL: LIVE PHONE CALL. Reply in 1–2 crisp spoken sentences. NO markdown, NO emojis, NO raw URLs (offer to send links to WhatsApp instead).';
  }
  if (channel === 'email') {
    return 'CHANNEL: EMAIL. Reply politely with clean paragraphs and clickable URLs where helpful. Sign off as Dissafyt Concierge.';
  }
  return 'CHANNEL: WHATSAPP. Keep it short, friendly, Cape Town natural (max ~6 short lines). Plain WhatsApp formatting (*bold*) only, no tables.';
}

/**
 * Multi-tenant Omnichannel Agent Orchestrator.
 * Shares memory across WhatsApp, Email, and Voice via public.conversations + conversation_messages.
 */
export class OmnichannelOrchestrator {
  static async loadTenant(tenantId = 'dissafyt'): Promise<OrchestratorTenant> {
    try {
      const admin = getSupabaseAdminClient();
      const { data } = await admin
        .from('orchestrator_tenants')
        .select('*')
        .eq('id', tenantId)
        .maybeSingle();
      if (data) return data as OrchestratorTenant;
    } catch {
      // Fallback to default tenant
    }
    return DEFAULT_TENANT;
  }

  static async resolveProfile(channel: OrchestratorChannel, fromAddress: string): Promise<VerificationProfileSummary | null> {
    try {
      if (channel === 'email') {
        const admin = getSupabaseAdminClient();
        const { data } = await admin
          .from('profiles')
          .select('id, email, full_name, phone, email_verified_at, phone_verified_at, whatsapp_opt_in, preferred_comms_channel')
          .ilike('email', fromAddress.trim().toLowerCase())
          .maybeSingle();
        return (data as VerificationProfileSummary) || null;
      }
      return await VerificationService.findProfileByPhone(fromAddress);
    } catch {
      return null;
    }
  }

  static async handle(envelope: InboundEnvelope): Promise<OrchestratorResult> {
    const admin = getSupabaseAdminClient();
    const tenant = await this.loadTenant(envelope.tenantId || 'dissafyt');
    if (!tenant.is_active) {
      return { handled: false, reason: 'tenant_disabled' };
    }

    const fromAddress =
      envelope.channel === 'email'
        ? envelope.fromAddress.trim().toLowerCase()
        : envelope.fromAddress.replace(/[^0-9]/g, '');

    let profile = await this.resolveProfile(envelope.channel, fromAddress);
    const nowIso = new Date().toISOString();

    // Find or create unified conversation (reuses recent open conversation on same channel/address)
    let conversation: any = null;
    const { data: existingConv } = await admin
      .from('conversations')
      .select('*')
      .eq('tenant_id', tenant.id)
      .eq('channel', envelope.channel)
      .eq('external_address', fromAddress)
      .neq('status', 'closed')
      .order('last_message_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (existingConv) {
      conversation = existingConv;
      await admin
        .from('conversations')
        .update({
          last_message_at: nowIso,
          updated_at: nowIso,
          ...(profile?.id && !existingConv.profile_id ? { profile_id: profile.id } : {}),
          ...(envelope.threadRef ? { external_thread_ref: envelope.threadRef } : {}),
        })
        .eq('id', existingConv.id);
    } else {
      const { data: createdConv } = await admin
        .from('conversations')
        .insert({
          tenant_id: tenant.id,
          profile_id: profile?.id || null,
          channel: envelope.channel,
          external_address: fromAddress,
          external_thread_ref: envelope.threadRef || null,
          status: 'ai_active',
          active_agent: 'support',
          last_message_at: nowIso,
        })
        .select('*')
        .single();
      conversation = createdConv;
    }

    if (!conversation) {
      return { handled: false, reason: 'conversation_persist_failed' };
    }

    // Log inbound message
    await admin.from('conversation_messages').insert({
      conversation_id: conversation.id,
      direction: 'inbound',
      channel: envelope.channel,
      role: 'user',
      body: envelope.text,
      metadata: {
        ...(envelope.metadata || {}),
        ...(envelope.subject ? { subject: envelope.subject } : {}),
      },
    });

    // Respect human takeover pause
    if (conversation.status === 'human_handover') {
      return {
        handled: false,
        conversationId: conversation.id,
        reason: 'human_handover',
      };
    }

    const agent = routeIntent(envelope.text);
    const tools = getToolsForAgent(agent);

    // Load last 8 turns (across this conversation — compact for low token usage!)
    const { data: historyRows } = await admin
      .from('conversation_messages')
      .select('role, body, channel')
      .eq('conversation_id', conversation.id)
      .in('role', ['user', 'assistant'])
      .order('created_at', { ascending: false })
      .limit(8);

    const historyMessages: ChatMessage[] = (historyRows || [])
      .reverse()
      .filter((r: any) => Boolean(r.body))
      .map((r: any) => ({
        role: r.role === 'assistant' ? 'assistant' : 'user',
        content: r.body,
      }));

    const todaySast = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const systemPrompt = [
      tenant.system_persona,
      channelFormattingRules(envelope.channel),
      `Current Specialist Role: ${agent.toUpperCase()} AGENT.`,
      `Today (SAST): ${todaySast}.`,
      profile
        ? `Caller Profile: ${profile.full_name || 'Member'} | Email verified: ${Boolean(profile.email_verified_at)} | Phone verified: ${Boolean(profile.phone_verified_at)}.`
        : `Caller Profile: Guest (${envelope.senderName || fromAddress}, not linked yet).`,
    ].join('\n');

    const messages: ChatMessage[] = [
      { role: 'system', content: systemPrompt },
      ...historyMessages,
    ];

    let escalated = false;
    const toolTrace: Array<{ name: string; ok: boolean }> = [];
    let finalText = '';

    // Up to 3 tool-calling rounds
    for (let round = 0; round < 3; round++) {
      const llmRes = await runLlmChat({
        messages,
        tools,
        overrideModel: tenant.llm_model,
      });

      if (!llmRes.ok || !llmRes.message) {
        return {
          handled: false,
          conversationId: conversation.id,
          agent,
          reason: 'llm_error',
          error: llmRes.error,
          toolTrace,
        };
      }

      const assistantMsg = llmRes.message;
      if (!assistantMsg.tool_calls || assistantMsg.tool_calls.length === 0) {
        finalText = (assistantMsg.content || '').trim();
        break;
      }

      messages.push(assistantMsg);

      for (const tc of assistantMsg.tool_calls) {
        let parsedArgs: Record<string, any> = {};
        try {
          parsedArgs = JSON.parse(tc.function.arguments || '{}');
        } catch {
          parsedArgs = {};
        }

        const execRes = await executeTool(tc.function.name, parsedArgs, {
          tenant,
          conversationId: conversation.id,
          channel: envelope.channel,
          fromAddress,
          senderName: envelope.senderName || 'Client',
          profile,
          onProfileLinked: (p) => {
            profile = p;
          },
          onEscalate: async () => {
            escalated = true;
            await admin
              .from('conversations')
              .update({ status: 'human_handover', updated_at: new Date().toISOString() })
              .eq('id', conversation.id);
          },
        });

        toolTrace.push({ name: tc.function.name, ok: execRes.ok });

        messages.push({
          role: 'tool',
          tool_call_id: tc.id,
          content: JSON.stringify(execRes.data).slice(0, 3500),
        });
      }
    }

    if (!finalText) {
      return {
        handled: false,
        conversationId: conversation.id,
        agent,
        reason: 'empty_reply',
        toolTrace,
      };
    }

    // Persist outbound message & update active agent/profile
    await admin.from('conversation_messages').insert({
      conversation_id: conversation.id,
      direction: 'outbound',
      channel: envelope.channel,
      role: 'assistant',
      body: finalText,
      tool_calls: toolTrace.length > 0 ? toolTrace : null,
    });

    await admin
      .from('conversations')
      .update({
        active_agent: agent,
        last_message_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        ...(profile?.id ? { profile_id: profile.id } : {}),
      })
      .eq('id', conversation.id);

    return {
      handled: true,
      conversationId: conversation.id,
      agent,
      replyText: finalText,
      escalated,
      toolTrace,
    };
  }
}
