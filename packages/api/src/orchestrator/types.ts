export type OrchestratorChannel = 'whatsapp' | 'email' | 'voice';
export type SpecialistAgent = 'booking' | 'commerce' | 'account' | 'support';

export interface OrchestratorTenant {
  id: string;
  brand_name: string;
  system_persona: string;
  escalation_phone: string | null;
  escalation_email: string | null;
  llm_provider: string;
  llm_model: string;
  active_channels: string[];
  is_active: boolean;
}

export interface InboundEntryContext {
  source_type?: string; // e.g. 'ad', 'story_reply', 'story_mention'
  source_id?: string;
  source_url?: string;
  headline?: string;
  body?: string;
  media_type?: string;
  image_url?: string;
  ctwa_clid?: string;
  captured_at?: string;
}

export interface InboundEnvelope {
  tenantId?: string;
  channel: OrchestratorChannel;
  fromAddress: string; // E.164 digits phone for whatsapp/voice, lowercase email for email
  senderName?: string;
  subject?: string;
  threadRef?: string | null; // Email Message-ID or Voice Call SID
  text: string;
  entryContext?: InboundEntryContext | null;
  skipInboundLog?: boolean;
  metadata?: Record<string, any>;
}

export interface OrchestratorResult {
  handled: boolean;
  conversationId?: string;
  agent?: SpecialistAgent;
  replyText?: string;
  escalated?: boolean;
  reason?: string;
  toolTrace?: Array<{ name: string; ok: boolean }>;
  error?: string;
}

export interface ChatToolSchema {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, any>;
  };
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
}

export interface LlmEndpointConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}
