import { ChatMessage, ChatToolSchema, LlmEndpointConfig } from './types';

export interface LlmCompletionResult {
  ok: boolean;
  message?: ChatMessage;
  providerModel?: string;
  error?: string;
  status?: number;
}

const DEFAULT_BASE_URL = 'https://api.groq.com/openai/v1';
const DEFAULT_MODEL = 'openai/gpt-oss-120b';
const REQUEST_TIMEOUT_MS = 12000;

export function getPrimaryLlmConfig(overrideModel?: string): LlmEndpointConfig | null {
  const apiKey =
    process.env.LLM_API_KEY ||
    process.env.GROQ_API_KEY ||
    process.env.OPENAI_API_KEY ||
    '';
  if (!apiKey) return null;

  const baseUrl = (process.env.LLM_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const model = process.env.LLM_MODEL || overrideModel || DEFAULT_MODEL;
  return { baseUrl, apiKey, model };
}

export function getFallbackLlmConfig(): LlmEndpointConfig | null {
  const apiKey = process.env.LLM_FALLBACK_API_KEY || '';
  const baseUrl = (process.env.LLM_FALLBACK_BASE_URL || '').replace(/\/+$/, '');
  const model = process.env.LLM_FALLBACK_MODEL || '';
  if (!apiKey || !baseUrl || !model) return null;
  return { baseUrl, apiKey, model };
}

async function callOpenAiCompatible(
  config: LlmEndpointConfig,
  messages: ChatMessage[],
  tools?: ChatToolSchema[]
): Promise<LlmCompletionResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const payload: Record<string, any> = {
      model: config.model,
      messages,
      temperature: 0.4,
      max_tokens: 550,
    };

    if (tools && tools.length > 0) {
      payload.tools = tools;
      payload.tool_choice = 'auto';
    }

    const res = await fetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: data?.error?.message || `LLM HTTP ${res.status}`,
      };
    }

    const choiceMsg = data?.choices?.[0]?.message;
    if (!choiceMsg) {
      return { ok: false, error: 'LLM returned empty choice' };
    }

    return {
      ok: true,
      providerModel: data?.model || config.model,
      message: {
        role: 'assistant',
        content: typeof choiceMsg.content === 'string' ? choiceMsg.content : null,
        ...(Array.isArray(choiceMsg.tool_calls) && choiceMsg.tool_calls.length > 0
          ? { tool_calls: choiceMsg.tool_calls }
          : {}),
      },
    };
  } catch (err: any) {
    return {
      ok: false,
      error: err?.name === 'AbortError' ? 'LLM request timed out' : err?.message || 'LLM request failed',
    };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Provider-agnostic OpenAI-compatible chat completion runner.
 * Works identically with Groq, OpenRouter, Cerebras, OpenAI, and future Cloud Run Ollama (/v1).
 */
export async function runLlmChat(params: {
  messages: ChatMessage[];
  tools?: ChatToolSchema[];
  overrideModel?: string;
}): Promise<LlmCompletionResult> {
  const primary = getPrimaryLlmConfig(params.overrideModel);
  if (!primary) {
    return { ok: false, error: 'LLM_API_KEY / GROQ_API_KEY is not configured' };
  }

  const first = await callOpenAiCompatible(primary, params.messages, params.tools);
  if (first.ok) return first;

  // Automatic failover on rate limit (429), server errors (5xx), or timeout
  const fallback = getFallbackLlmConfig();
  if (fallback && (first.status === 429 || (first.status && first.status >= 500) || first.error?.includes('timed out'))) {
    console.warn(`[Orchestrator LLM] Primary (${primary.model}) failed (${first.error}); trying fallback (${fallback.model})`);
    return callOpenAiCompatible(fallback, params.messages, params.tools);
  }

  return first;
}
