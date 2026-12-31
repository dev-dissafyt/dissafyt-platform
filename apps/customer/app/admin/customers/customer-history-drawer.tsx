'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { X, MessageSquare, Mail, Phone, ExternalLink, Sparkles, Megaphone } from 'lucide-react';
import { adminFetch } from '@/lib/operator';

interface CustomerProfile {
  id: string;
  email?: string;
  full_name?: string | null;
  phone?: string | null;
  roles: string[];
}

interface ConvRow {
  id: string;
  channel: 'whatsapp' | 'email' | 'voice';
  external_address: string;
  status: string;
  active_agent: string;
  handover_reason?: string | null;
  entry_context?: any;
  last_message_at: string;
  last_message?: { body?: string | null; created_at: string } | null;
}

interface MsgRow {
  id: string;
  direction: 'inbound' | 'outbound';
  role: 'user' | 'assistant' | 'tool' | 'human';
  body?: string | null;
  created_at: string;
}

function fmt(iso: string) {
  return new Date(iso).toLocaleString('en-ZA', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function CustomerHistoryDrawer({
  customer,
  onClose,
}: {
  customer: CustomerProfile | null;
  onClose: () => void;
}) {
  const pathname = usePathname();
  const inboxBasePath = pathname.startsWith('/admin') ? '/admin/inbox' : '/inbox';
  const [channelTab, setChannelTab] = useState<'all' | 'whatsapp' | 'email' | 'voice'>('all');
  const [conversations, setConversations] = useState<ConvRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [messagesByConv, setMessagesByConv] = useState<Record<string, MsgRow[]>>({});
  const [loadingMsgs, setLoadingMsgs] = useState<string | null>(null);

  useEffect(() => {
    if (!customer) return;
    setChannelTab('all');
    setExpandedId(null);
    setMessagesByConv({});
    setLoading(true);

    const qs = new URLSearchParams();
    qs.set('profileId', customer.id);
    if (customer.phone) qs.set('phone', customer.phone);
    if (customer.email) qs.set('email', customer.email);

    adminFetch(`/api/inbox?${qs.toString()}`)
      .then((res) => (res.ok ? res.json() : { conversations: [] }))
      .then((data) => {
        const list = (data.conversations || []) as ConvRow[];
        setConversations(list);
        if (list.length > 0) {
          setExpandedId(list[0].id);
          loadThread(list[0].id);
        }
      })
      .catch(() => setConversations([]))
      .finally(() => setLoading(false));
  }, [customer]);

  async function loadThread(convId: string) {
    if (messagesByConv[convId]) return;
    setLoadingMsgs(convId);
    try {
      const res = await adminFetch(`/api/inbox/${convId}`);
      if (!res.ok) return;
      const data = await res.json();
      setMessagesByConv((prev) => ({ ...prev, [convId]: data.messages || [] }));
    } finally {
      setLoadingMsgs(null);
    }
  }

  if (!customer) return null;

  const filtered =
    channelTab === 'all' ? conversations : conversations.filter((c) => c.channel === channelTab);

  const countBy = (ch: 'whatsapp' | 'email' | 'voice') =>
    conversations.filter((c) => c.channel === ch).length;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-sm">
      <div className="fixed inset-0" onClick={onClose} />
      <aside className="relative z-10 w-full max-w-lg h-full bg-stone-950 border-l border-stone-800 flex flex-col shadow-2xl">
        {/* Header */}
        <div className="p-4 border-b border-stone-800 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-lg font-bold text-white truncate">
              {customer.full_name || 'Anonymous User'}
            </h2>
            <p className="text-xs text-stone-400 font-mono truncate">{customer.email || 'No email'}</p>
            {customer.phone && (
              <p className="text-xs text-stone-400 font-mono">{customer.phone}</p>
            )}
          </div>
          <button
            onClick={onClose}
            className="rounded-md p-1.5 text-stone-400 hover:bg-stone-800 hover:text-white"
            aria-label="Close customer chat history"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Channel Tabs */}
        <div className="px-4 py-2.5 border-b border-stone-800 flex flex-wrap items-center gap-1.5 bg-stone-900/40">
          {[
            { key: 'all' as const, label: `All (${conversations.length})` },
            { key: 'whatsapp' as const, label: `WhatsApp (${countBy('whatsapp')})` },
            { key: 'email' as const, label: `Email (${countBy('email')})` },
            { key: 'voice' as const, label: `Calls (${countBy('voice')})` },
          ].map((tab) => (
            <button
              key={tab.key}
              onClick={() => setChannelTab(tab.key)}
              className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                channelTab === tab.key
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                  : 'bg-stone-900 text-stone-400 border border-stone-800 hover:text-stone-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Touchpoint History */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {loading ? (
            <div className="py-12 text-center text-xs text-stone-500">Loading touchpoint history...</div>
          ) : filtered.length === 0 ? (
            <div className="py-12 text-center text-xs text-stone-500">
              No {channelTab === 'all' ? '' : `${channelTab} `}conversations found for this customer yet.
            </div>
          ) : (
            filtered.map((conv) => {
              const isOpen = expandedId === conv.id;
              const msgs = messagesByConv[conv.id] || [];
              return (
                <div
                  key={conv.id}
                  className="rounded-lg border border-stone-800 bg-stone-900/50 overflow-hidden"
                >
                  <button
                    onClick={() => {
                      const next = isOpen ? null : conv.id;
                      setExpandedId(next);
                      if (next) loadThread(next);
                    }}
                    className="w-full p-3 text-left flex items-center justify-between gap-2 hover:bg-stone-800/40"
                  >
                    <div className="min-w-0 flex items-center gap-2">
                      {conv.channel === 'email' ? (
                        <Mail className="h-4 w-4 text-sky-400 shrink-0" />
                      ) : conv.channel === 'voice' ? (
                        <Phone className="h-4 w-4 text-violet-400 shrink-0" />
                      ) : (
                        <MessageSquare className="h-4 w-4 text-emerald-400 shrink-0" />
                      )}
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-semibold text-white uppercase">{conv.channel}</span>
                          <span
                            className={`rounded px-1.5 py-0.2 text-[9px] font-mono uppercase ${
                              conv.status === 'human_handover'
                                ? 'bg-red-500/20 text-red-300'
                                : conv.status === 'ai_active'
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : 'bg-stone-800 text-stone-400'
                            }`}
                          >
                            {conv.status === 'human_handover' ? 'Needs Human' : conv.status}
                          </span>
                        </div>
                        <div className="text-[11px] text-stone-400 truncate">
                          {conv.last_message?.body || conv.external_address}
                        </div>
                      </div>
                    </div>
                    <span className="text-[10px] text-stone-500 shrink-0">{fmt(conv.last_message_at)}</span>
                  </button>

                  {isOpen && (
                    <div className="border-t border-stone-800 p-3 space-y-2 bg-stone-950/60">
                      {conv.entry_context?.headline && (
                        <div className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1.5 text-[11px] text-amber-200 flex items-center gap-1.5">
                          <Megaphone className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                          <span>Ad/Story: {conv.entry_context.headline}</span>
                        </div>
                      )}

                      {loadingMsgs === conv.id ? (
                        <div className="text-[11px] text-stone-500 py-3 text-center">Loading messages...</div>
                      ) : msgs.length === 0 ? (
                        <div className="text-[11px] text-stone-500 py-3 text-center">No messages recorded.</div>
                      ) : (
                        <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                          {msgs.map((m) => (
                            <div
                              key={m.id}
                              className={`flex flex-col ${m.direction === 'inbound' ? 'items-start' : 'items-end'}`}
                            >
                              <span className="text-[9px] text-stone-500 mb-0.5 flex items-center gap-1">
                                {m.direction === 'inbound' ? (
                                  'Customer'
                                ) : m.role === 'human' ? (
                                  <span className="text-amber-400">Human</span>
                                ) : (
                                  <span className="text-emerald-400 inline-flex items-center gap-0.5">
                                    <Sparkles className="h-2.5 w-2.5" /> AI
                                  </span>
                                )}
                                · {fmt(m.created_at)}
                              </span>
                              <div
                                className={`max-w-[90%] rounded px-2.5 py-1.5 text-[11px] whitespace-pre-wrap break-words ${
                                  m.direction === 'inbound'
                                    ? 'bg-stone-800 text-stone-100'
                                    : m.role === 'human'
                                    ? 'bg-amber-500/20 border border-amber-500/30 text-amber-50'
                                    : 'bg-emerald-500/10 border border-emerald-500/20 text-emerald-50'
                                }`}
                              >
                                {m.body || ''}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      <div className="pt-2 border-t border-stone-800 flex justify-end">
                        <Link
                          href={`${inboxBasePath}?c=${conv.id}`}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-400 hover:underline"
                        >
                          Open &amp; Reply in Unified Inbox <ExternalLink className="h-3 w-3" />
                        </Link>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </aside>
    </div>
  );
}
