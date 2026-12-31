'use client';

import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams, useRouter, usePathname } from 'next/navigation';
import { Button, Input } from '@dissafyt/ui';
import {
  MessageSquare,
  Mail,
  Phone,
  Search,
  Send,
  Bot,
  UserCheck,
  CheckCircle2,
  AlertTriangle,
  Clock,
  RefreshCw,
  ExternalLink,
  Megaphone,
  Award,
  Scissors,
  ShoppingBag,
  Sparkles,
} from 'lucide-react';
import { adminFetch, getActiveOperator, AdminOperator, DEFAULT_OPERATOR } from '@/lib/operator';

interface ConversationSummary {
  id: string;
  channel: 'whatsapp' | 'email' | 'voice';
  external_address: string;
  status: 'ai_active' | 'human_handover' | 'closed';
  active_agent: string;
  handover_reason?: string | null;
  entry_context?: any;
  last_message_at: string;
  last_inbound_at?: string;
  wa_window_hours?: number | null;
  wa_window_expires_at?: string | null;
  wa_window_open?: boolean;
  is_unread?: boolean;
  profile?: {
    id: string;
    full_name?: string | null;
    email?: string | null;
    phone?: string | null;
    email_verified_at?: string | null;
    phone_verified_at?: string | null;
  } | null;
  last_message?: {
    direction: string;
    role: string;
    body?: string | null;
    created_at: string;
  } | null;
}

interface MessageItem {
  id: string;
  direction: 'inbound' | 'outbound';
  channel: 'whatsapp' | 'email' | 'voice';
  role: 'user' | 'assistant' | 'tool' | 'human';
  body?: string | null;
  tool_calls?: Array<{ name: string; ok: boolean }> | null;
  metadata?: any;
  created_at: string;
}

interface ThreadDetail {
  conversation: ConversationSummary;
  messages: MessageItem[];
  customer_context: {
    bookings: any[];
    orders: any[];
    annual_pass: any;
  };
}

interface Counts {
  all: number;
  human_handover: number;
  ai_active: number;
  closed: number;
  unread: number;
}

function timeAgo(iso?: string | null): string {
  if (!iso) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return 'now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`;
  return `${Math.floor(diffSec / 86400)}d`;
}

function formatClock(iso: string): string {
  return new Date(iso).toLocaleString('en-ZA', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function remainingHoursLabel(expiresAt?: string | null): string {
  if (!expiresAt) return '';
  const diffMs = new Date(expiresAt).getTime() - Date.now();
  if (diffMs <= 0) return 'Window expired';
  const hrs = Math.floor(diffMs / 3600000);
  const mins = Math.floor((diffMs % 3600000) / 60000);
  return `${hrs}h ${mins}m left`;
}

function ChannelIcon({ channel, className = 'h-3.5 w-3.5' }: { channel: string; className?: string }) {
  if (channel === 'email') return <Mail className={`${className} text-sky-400`} />;
  if (channel === 'voice') return <Phone className={`${className} text-violet-400`} />;
  return <MessageSquare className={`${className} text-emerald-400`} />;
}

function InboxContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const inboxBasePath = pathname.startsWith('/admin') ? '/admin/inbox' : '/inbox';
  const initialConvId = searchParams.get('c');

  const [operator, setOperator] = useState<AdminOperator>(DEFAULT_OPERATOR);
  const [mounted, setMounted] = useState(false);

  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [channelFilter, setChannelFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [counts, setCounts] = useState<Counts>({ all: 0, human_handover: 0, ai_active: 0, closed: 0, unread: 0 });
  const [items, setItems] = useState<ConversationSummary[]>([]);
  const [loadingList, setLoadingList] = useState(true);

  const [selectedId, setSelectedId] = useState<string | null>(initialConvId);
  const [detail, setDetail] = useState<ThreadDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const [replyText, setReplyText] = useState('');
  const [sending, setSending] = useState(false);
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setOperator(getActiveOperator());
    setMounted(true);
  }, []);

  const loadList = useCallback(async (silent = false) => {
    if (!silent) setLoadingList(true);
    try {
      const qs = new URLSearchParams();
      if (statusFilter !== 'all') qs.set('status', statusFilter);
      if (channelFilter !== 'all') qs.set('channel', channelFilter);
      if (search.trim()) qs.set('q', search.trim());
      const res = await adminFetch(`/api/inbox?${qs.toString()}`);
      if (!res.ok) return;
      const data = await res.json();
      setCounts(data.counts || { all: 0, human_handover: 0, ai_active: 0, closed: 0, unread: 0 });
      setItems(data.conversations || []);
    } catch {
      // ignore transient network errors on poll
    } finally {
      if (!silent) setLoadingList(false);
    }
  }, [statusFilter, channelFilter, search]);

  const loadDetail = useCallback(async (convId: string, markRead = false, silent = false) => {
    if (!silent) setLoadingDetail(true);
    try {
      const res = await adminFetch(`/api/inbox/${convId}`);
      if (!res.ok) return;
      const data = (await res.json()) as ThreadDetail;
      setDetail(data);
      if (markRead) {
        adminFetch(`/api/inbox/${convId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ markRead: true }),
        }).catch(() => {});
      }
    } catch {
      // ignore
    } finally {
      if (!silent) setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    if (!mounted || operator.role !== 'admin') return;
    loadList();
  }, [mounted, operator.role, loadList]);

  useEffect(() => {
    if (!mounted || operator.role !== 'admin' || !selectedId) return;
    loadDetail(selectedId, true);
  }, [mounted, operator.role, selectedId, loadDetail]);

  // Lightweight 6s polling for near-realtime updates (zero extra infra)
  useEffect(() => {
    if (!mounted || operator.role !== 'admin') return;
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      loadList(true);
      if (selectedId) loadDetail(selectedId, false, true);
    }, 6000);
    return () => clearInterval(timer);
  }, [mounted, operator.role, selectedId, loadList, loadDetail]);

  useEffect(() => {
    if (bottomRef.current) {
      bottomRef.current.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [detail?.messages?.length]);

  const selectConversation = (id: string) => {
    setSelectedId(id);
    setBanner(null);
    router.replace(`${inboxBasePath}?c=${id}`, { scroll: false });
  };

  const handleStatusChange = async (nextStatus: 'ai_active' | 'human_handover' | 'closed') => {
    if (!selectedId) return;
    setUpdatingStatus(true);
    setBanner(null);
    try {
      const res = await adminFetch(`/api/inbox/${selectedId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: nextStatus,
          ...(nextStatus === 'human_handover' ? { handover_reason: 'Admin took over conversation' } : {}),
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setBanner({ type: 'err', text: err.error || 'Could not update status.' });
      } else {
        setBanner({
          type: 'ok',
          text:
            nextStatus === 'human_handover'
              ? 'AI paused — you now own this thread.'
              : nextStatus === 'ai_active'
              ? 'Handed back to AI Concierge.'
              : 'Conversation closed.',
        });
        await Promise.all([loadList(true), loadDetail(selectedId, false, true)]);
      }
    } finally {
      setUpdatingStatus(false);
    }
  };

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId || !replyText.trim()) return;
    setSending(true);
    setBanner(null);
    try {
      const res = await adminFetch(`/api/inbox/${selectedId}/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: replyText.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBanner({ type: 'err', text: data.error || 'Failed to send reply.' });
      } else {
        setReplyText('');
        setBanner({ type: 'ok', text: 'Reply sent — AI paused for this thread.' });
        await Promise.all([loadList(true), loadDetail(selectedId, false, true)]);
      }
    } finally {
      setSending(false);
    }
  };

  if (mounted && operator.role !== 'admin') {
    return (
      <div className="rounded-lg border border-stone-800 bg-stone-900/50 p-10 text-center">
        <AlertTriangle className="mx-auto h-8 w-8 text-amber-500 mb-3" />
        <h2 className="text-lg font-bold text-white">Global Admin Only</h2>
        <p className="text-sm text-stone-400 mt-1">
          The Unified Inbox is currently available to platform administrators only.
        </p>
      </div>
    );
  }

  const activeConv = detail?.conversation || null;
  const waExpired = activeConv?.channel === 'whatsapp' && activeConv.wa_window_open === false;
  const isVoice = activeConv?.channel === 'voice';

  return (
    <div className="h-[calc(100dvh-4rem)] flex flex-col gap-3">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2">
            <MessageSquare className="h-6 w-6 text-amber-500" />
            Unified Inbox
            {counts.human_handover > 0 && (
              <span className="rounded-full bg-red-500/20 border border-red-500/40 px-2 py-0.5 text-xs font-mono font-bold text-red-300">
                {counts.human_handover} needs human
              </span>
            )}
          </h1>
          <p className="text-xs text-stone-400">
            WhatsApp, Email (<span className="font-mono text-stone-300">letstalk@dissafyt.com</span> — <span className="font-mono">concierge@</span> is no-reply), and Voice transcripts in one queue. Replying pauses AI automatically.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            loadList();
            if (selectedId) loadDetail(selectedId, false);
          }}
          className="border-stone-700 text-stone-300 hover:bg-stone-800"
        >
          <RefreshCw className="mr-1.5 h-3.5 w-3.5" /> Refresh
        </Button>
      </div>

      {/* Main 3-Pane Workspace */}
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 gap-3">
        {/* Left Queue */}
        <div className="lg:col-span-4 xl:col-span-3 flex flex-col min-h-0 rounded-lg border border-stone-800 bg-stone-900/50 overflow-hidden">
          <div className="p-2.5 border-b border-stone-800 space-y-2 shrink-0">
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-stone-500" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search name, phone, email..."
                className="pl-8 h-8 text-xs bg-stone-950 border-stone-800"
              />
            </div>

            {/* Status Tabs */}
            <div className="flex flex-wrap gap-1">
              {[
                { key: 'all', label: `All (${counts.all})` },
                { key: 'human_handover', label: `Human (${counts.human_handover})` },
                { key: 'ai_active', label: `AI (${counts.ai_active})` },
                { key: 'closed', label: `Closed (${counts.closed})` },
              ].map((tab) => (
                <button
                  key={tab.key}
                  onClick={() => setStatusFilter(tab.key)}
                  className={`rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                    statusFilter === tab.key
                      ? tab.key === 'human_handover'
                        ? 'bg-red-500/20 text-red-300 border border-red-500/40'
                        : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                      : 'bg-stone-950 text-stone-400 border border-stone-800 hover:text-stone-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* Channel Tabs */}
            <div className="flex items-center gap-1 text-[11px]">
              {[
                { key: 'all', label: 'All' },
                { key: 'whatsapp', label: 'WA' },
                { key: 'email', label: 'Email' },
                { key: 'voice', label: 'Calls' },
              ].map((ch) => (
                <button
                  key={ch.key}
                  onClick={() => setChannelFilter(ch.key)}
                  className={`rounded px-2 py-0.5 transition-colors ${
                    channelFilter === ch.key
                      ? 'bg-stone-800 text-white font-semibold'
                      : 'text-stone-500 hover:text-stone-300'
                  }`}
                >
                  {ch.label}
                </button>
              ))}
              <span className="ml-auto text-[10px] text-stone-600" title="IG & FB require Meta App Review">
                IG/FB soon
              </span>
            </div>
          </div>

          {/* Queue List */}
          <div className="flex-1 overflow-y-auto divide-y divide-stone-800/70">
            {loadingList ? (
              <div className="p-6 text-center text-xs text-stone-500">Loading threads...</div>
            ) : items.length === 0 ? (
              <div className="p-6 text-center text-xs text-stone-500">No conversations match this filter.</div>
            ) : (
              items.map((item) => {
                const displayName = item.profile?.full_name || item.external_address;
                const active = item.id === selectedId;
                return (
                  <button
                    key={item.id}
                    onClick={() => selectConversation(item.id)}
                    className={`w-full text-left p-3 transition-colors hover:bg-stone-800/50 ${
                      active ? 'bg-stone-800/80 border-l-2 border-amber-500' : ''
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <ChannelIcon channel={item.channel} />
                        <span className="text-xs font-semibold text-white truncate">{displayName}</span>
                        {item.is_unread && <span className="h-2 w-2 rounded-full bg-amber-400 shrink-0" />}
                      </div>
                      <span className="text-[10px] text-stone-500 shrink-0">{timeAgo(item.last_message_at)}</span>
                    </div>

                    <div className="mt-1 flex items-center gap-1.5">
                      <span
                        className={`rounded px-1.5 py-0.2 text-[9px] font-mono uppercase font-bold ${
                          item.status === 'human_handover'
                            ? 'bg-red-500/20 text-red-300 border border-red-500/30'
                            : item.status === 'ai_active'
                            ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                            : 'bg-stone-800 text-stone-400'
                        }`}
                      >
                        {item.status === 'human_handover' ? 'Needs Human' : item.status === 'ai_active' ? `AI · ${item.active_agent}` : 'Closed'}
                      </span>
                      {item.entry_context?.source_type && (
                        <span className="rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 px-1.5 py-0.2 text-[9px] font-mono uppercase">
                          {item.entry_context.source_type}
                        </span>
                      )}
                    </div>

                    <p className="mt-1 text-[11px] text-stone-400 line-clamp-2">
                      {item.last_message?.body || item.handover_reason || 'No messages yet'}
                    </p>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Center Thread */}
        <div className="lg:col-span-5 xl:col-span-6 flex flex-col min-h-0 rounded-lg border border-stone-800 bg-stone-900/50 overflow-hidden">
          {!selectedId || !activeConv ? (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-stone-500">
              <MessageSquare className="h-10 w-10 text-stone-700 mb-3" />
              <p className="text-sm font-medium text-stone-400">Select a conversation to view &amp; reply</p>
              <p className="text-xs text-stone-600 mt-1">Threads needing human help appear at the top.</p>
            </div>
          ) : (
            <>
              {/* Thread Header */}
              <div className="p-3 border-b border-stone-800 flex flex-wrap items-center justify-between gap-2 shrink-0 bg-stone-950/40">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <ChannelIcon channel={activeConv.channel} className="h-4 w-4" />
                    <span className="font-semibold text-sm text-white truncate">
                      {activeConv.profile?.full_name || activeConv.external_address}
                    </span>
                    <span className="text-[11px] text-stone-500 font-mono truncate">
                      {activeConv.external_address}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px]">
                    <span
                      className={`rounded px-1.5 py-0.5 font-mono uppercase font-bold ${
                        activeConv.status === 'human_handover'
                          ? 'bg-red-500/20 text-red-300'
                          : activeConv.status === 'ai_active'
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-stone-800 text-stone-400'
                      }`}
                    >
                      {activeConv.status === 'human_handover'
                        ? 'Human Handover (AI Paused)'
                        : activeConv.status === 'ai_active'
                        ? `AI Active (${activeConv.active_agent})`
                        : 'Closed'}
                    </span>

                    {activeConv.channel === 'whatsapp' && (
                      <span
                        className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono ${
                          waExpired
                            ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                            : 'bg-stone-800 text-stone-300'
                        }`}
                      >
                        <Clock className="h-3 w-3" />
                        {activeConv.wa_window_hours === 72 ? '72h Ad Window: ' : '24h Window: '}
                        {remainingHoursLabel(activeConv.wa_window_expires_at)}
                      </span>
                    )}
                  </div>
                </div>

                {/* Take Over / Hand Back / Close Controls */}
                <div className="flex items-center gap-1.5">
                  {activeConv.status !== 'human_handover' && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={updatingStatus}
                      onClick={() => handleStatusChange('human_handover')}
                      className="h-7 text-[11px] border-red-500/40 text-red-300 hover:bg-red-500/10"
                    >
                      <UserCheck className="mr-1 h-3 w-3" /> Take Over
                    </Button>
                  )}
                  {activeConv.status !== 'ai_active' && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={updatingStatus}
                      onClick={() => handleStatusChange('ai_active')}
                      className="h-7 text-[11px] border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10"
                    >
                      <Bot className="mr-1 h-3 w-3" /> Hand to AI
                    </Button>
                  )}
                  {activeConv.status !== 'closed' && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={updatingStatus}
                      onClick={() => handleStatusChange('closed')}
                      className="h-7 text-[11px] border-stone-700 text-stone-300 hover:bg-stone-800"
                    >
                      <CheckCircle2 className="mr-1 h-3 w-3" /> Close
                    </Button>
                  )}
                </div>
              </div>

              {banner && (
                <div
                  className={`px-3 py-1.5 text-xs border-b border-stone-800 shrink-0 ${
                    banner.type === 'err' ? 'bg-red-500/10 text-red-300' : 'bg-emerald-500/10 text-emerald-300'
                  }`}
                >
                  {banner.text}
                </div>
              )}

              {/* Handover / Ad Context Banners */}
              <div className="flex-1 overflow-y-auto p-3 space-y-3">
                {activeConv.handover_reason && (
                  <div className="rounded-md border border-red-500/30 bg-red-500/10 p-2.5 text-xs text-red-200 flex items-start gap-2">
                    <AlertTriangle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
                    <div>
                      <div className="font-semibold text-red-300">Handover Reason</div>
                      <div>{activeConv.handover_reason}</div>
                    </div>
                  </div>
                )}

                {activeConv.entry_context && (activeConv.entry_context.headline || activeConv.entry_context.source_id) && (
                  <div className="rounded-md border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-100 flex items-start gap-2">
                    <Megaphone className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <div className="font-semibold text-amber-300">
                        Entry Context · {activeConv.entry_context.source_type || 'ad'}
                        {activeConv.entry_context.source_id ? ` (#${activeConv.entry_context.source_id})` : ''}
                      </div>
                      {activeConv.entry_context.headline && (
                        <div className="font-medium">{activeConv.entry_context.headline}</div>
                      )}
                      {activeConv.entry_context.body && (
                        <div className="text-amber-200/80">{activeConv.entry_context.body}</div>
                      )}
                    </div>
                  </div>
                )}

                {loadingDetail ? (
                  <div className="text-center text-xs text-stone-500 py-8">Loading thread...</div>
                ) : (
                  detail?.messages.map((m) => {
                    const isInbound = m.direction === 'inbound';
                    const isHuman = m.role === 'human';
                    return (
                      <div
                        key={m.id}
                        className={`flex flex-col ${isInbound ? 'items-start' : 'items-end'}`}
                      >
                        <div className="flex items-center gap-1.5 mb-0.5 text-[10px] text-stone-500">
                          {isInbound ? (
                            <span>Customer</span>
                          ) : isHuman ? (
                            <span className="text-amber-400 font-semibold">
                              Human{m.metadata?.sent_by_email ? ` · ${m.metadata.sent_by_email.split('@')[0]}` : ''}
                            </span>
                          ) : (
                            <span className="text-emerald-400 font-semibold flex items-center gap-0.5">
                              <Sparkles className="h-2.5 w-2.5" /> AI Concierge
                            </span>
                          )}
                          <span>· {formatClock(m.created_at)}</span>
                        </div>

                        <div
                          className={`max-w-[85%] rounded-lg px-3 py-2 text-xs whitespace-pre-wrap break-words leading-relaxed ${
                            isInbound
                              ? 'bg-stone-800 text-stone-100'
                              : isHuman
                              ? 'bg-amber-500/20 border border-amber-500/40 text-amber-50'
                              : 'bg-emerald-500/10 border border-emerald-500/30 text-emerald-50'
                          }`}
                        >
                          {m.body || ''}
                        </div>

                        {Array.isArray(m.tool_calls) && m.tool_calls.length > 0 && (
                          <div className="mt-1 flex flex-wrap gap-1 justify-end">
                            {m.tool_calls.map((tc, i) => (
                              <span
                                key={`${m.id}-tc-${i}`}
                                className={`rounded px-1.5 py-0.5 text-[9px] font-mono ${
                                  tc.ok
                                    ? 'bg-stone-800/80 text-stone-300 border border-stone-700'
                                    : 'bg-red-500/15 text-red-300 border border-red-500/30'
                                }`}
                              >
                                {tc.name} {tc.ok ? '✓' : '✗'}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
                <div ref={bottomRef} />
              </div>

              {/* Composer */}
              <form onSubmit={handleSendReply} className="p-2.5 border-t border-stone-800 bg-stone-950/50 shrink-0">
                {isVoice ? (
                  <div className="text-xs text-stone-400 flex items-center justify-between gap-2">
                    <span>Voice call transcripts are read-only.</span>
                    <a
                      href={`https://wa.me/${activeConv.external_address.replace(/[^0-9]/g, '')}`}
                      target="_blank"
                      rel="noreferrer"
                      className="text-amber-400 hover:underline inline-flex items-center gap-1"
                    >
                      Follow up on WhatsApp <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                ) : waExpired ? (
                  <div className="text-xs text-amber-300 flex items-center justify-between gap-2">
                    <span>WhatsApp freeform window expired. Use an approved template or wait for a new inbound message.</span>
                    <a
                      href={`https://wa.me/${activeConv.external_address.replace(/[^0-9]/g, '')}`}
                      target="_blank"
                      rel="noreferrer"
                      className="text-amber-400 underline shrink-0"
                    >
                      Open wa.me
                    </a>
                  </div>
                ) : (
                  <div className="flex items-end gap-2">
                    <textarea
                      value={replyText}
                      onChange={(e) => setReplyText(e.target.value)}
                      onKeyDown={(e) => {
                        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                          handleSendReply(e as any);
                        }
                      }}
                      rows={2}
                      placeholder={
                        activeConv.channel === 'email'
                          ? 'Type email reply (pauses AI)...'
                          : 'Type WhatsApp reply (pauses AI)...'
                      }
                      className="flex-1 resize-none rounded-md border border-stone-800 bg-stone-900 px-3 py-2 text-xs text-stone-100 placeholder:text-stone-500 focus:outline-none focus:ring-1 focus:ring-amber-500"
                    />
                    <Button
                      type="submit"
                      size="sm"
                      disabled={sending || !replyText.trim()}
                      className="bg-amber-500 text-stone-950 hover:bg-amber-400 font-semibold h-9"
                    >
                      <Send className="mr-1 h-3.5 w-3.5" /> {sending ? 'Sending...' : 'Send'}
                    </Button>
                  </div>
                )}
              </form>
            </>
          )}
        </div>

        {/* Right Context Panel (Customer 360) */}
        <div className="hidden lg:flex lg:col-span-3 flex-col min-h-0 rounded-lg border border-stone-800 bg-stone-900/50 overflow-y-auto p-3 space-y-4">
          {!activeConv ? (
            <div className="text-xs text-stone-500 py-8 text-center">Customer context appears here.</div>
          ) : (
            <>
              <div>
                <h3 className="text-[11px] font-mono uppercase tracking-wider text-stone-500 mb-2">Customer</h3>
                <div className="text-sm font-bold text-white">
                  {activeConv.profile?.full_name || 'Guest / Unlinked'}
                </div>
                <div className="text-xs text-stone-400 font-mono break-all mt-0.5">
                  {activeConv.profile?.email || activeConv.external_address}
                </div>
                {activeConv.profile?.phone && (
                  <div className="text-xs text-stone-400 font-mono">{activeConv.profile.phone}</div>
                )}

                <div className="mt-2 flex flex-wrap gap-1.5 text-[10px]">
                  <span
                    className={`rounded px-1.5 py-0.5 border ${
                      activeConv.profile?.email_verified_at
                        ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                        : 'bg-stone-800 text-stone-500 border-stone-700'
                    }`}
                  >
                    Email {activeConv.profile?.email_verified_at ? '✓' : 'unverified'}
                  </span>
                  <span
                    className={`rounded px-1.5 py-0.5 border ${
                      activeConv.profile?.phone_verified_at
                        ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                        : 'bg-stone-800 text-stone-500 border-stone-700'
                    }`}
                  >
                    WhatsApp {activeConv.profile?.phone_verified_at ? '✓' : 'unverified'}
                  </span>
                </div>

                {(activeConv.channel === 'whatsapp' || activeConv.profile?.phone) && (
                  <a
                    href={`https://wa.me/${(activeConv.profile?.phone || activeConv.external_address).replace(/[^0-9]/g, '')}`}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-2 inline-flex items-center gap-1 text-[11px] text-amber-400 hover:underline"
                  >
                    Open in WhatsApp <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>

              {/* Annual Cut Pass */}
              <div className="border-t border-stone-800 pt-3">
                <h3 className="text-[11px] font-mono uppercase tracking-wider text-stone-500 mb-1.5 flex items-center gap-1">
                  <Award className="h-3 w-3 text-amber-500" /> Annual Cut Pass
                </h3>
                {detail?.customer_context?.annual_pass?.hasActivePass ? (
                  <div className="rounded border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-200">
                    Active · {detail.customer_context.annual_pass.remainingDiscountedItems ?? 0} discounted apparel piece(s) left
                  </div>
                ) : (
                  <div className="text-xs text-stone-500">No active pass linked.</div>
                )}
              </div>

              {/* Recent Bookings */}
              <div className="border-t border-stone-800 pt-3">
                <h3 className="text-[11px] font-mono uppercase tracking-wider text-stone-500 mb-1.5 flex items-center gap-1">
                  <Scissors className="h-3 w-3 text-amber-500" /> Bookings ({detail?.customer_context?.bookings?.length || 0})
                </h3>
                <div className="space-y-1.5">
                  {(detail?.customer_context?.bookings || []).length === 0 ? (
                    <div className="text-xs text-stone-500">None yet.</div>
                  ) : (
                    detail?.customer_context.bookings.map((b: any) => (
                      <div key={b.id} className="rounded border border-stone-800 bg-stone-950/60 p-2 text-[11px]">
                        <div className="font-medium text-stone-200">{b.service?.name || 'Appointment'}</div>
                        <div className="text-stone-500">{formatClock(b.start_time)}</div>
                        <div className="flex justify-between mt-0.5 text-[10px]">
                          <span className="uppercase font-mono text-stone-400">{b.status} · {b.payment_status}</span>
                          <span className="text-amber-400 font-mono">R {Number(b.total_amount || 0).toFixed(0)}</span>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* Recent Orders */}
              <div className="border-t border-stone-800 pt-3">
                <h3 className="text-[11px] font-mono uppercase tracking-wider text-stone-500 mb-1.5 flex items-center gap-1">
                  <ShoppingBag className="h-3 w-3 text-amber-500" /> Streetwear Orders ({detail?.customer_context?.orders?.length || 0})
                </h3>
                <div className="space-y-1.5">
                  {(detail?.customer_context?.orders || []).length === 0 ? (
                    <div className="text-xs text-stone-500">None yet.</div>
                  ) : (
                    detail?.customer_context.orders.map((o: any) => (
                      <div key={o.id} className="rounded border border-stone-800 bg-stone-950/60 p-2 text-[11px]">
                        <div className="flex justify-between">
                          <span className="font-mono text-stone-200">#{o.order_number || o.id.slice(0, 6)}</span>
                          <span className="text-amber-400 font-mono">R {Number(o.total || 0).toFixed(0)}</span>
                        </div>
                        <div className="text-[10px] uppercase font-mono text-stone-500">{o.status}</div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default function AdminInboxPage() {
  return (
    <Suspense fallback={<div className="p-8 text-sm text-stone-400">Loading Unified Inbox...</div>}>
      <InboxContent />
    </Suspense>
  );
}
