import { useEffect, useRef, useState } from 'react';
import {
  Bell,
  CheckCheck,
  Hand,
  PhoneCall,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  UserCheck,
  Volume2,
} from 'lucide-react';
import type { Conversation, ConversationStatus } from '../types';

interface Props {
  conversations: Conversation[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onUpdated: (conv: Conversation) => void;
  statusFilter: string;
  setStatusFilter: (s: string) => void;
  reasonFilter: string;
  setReasonFilter: (s: string) => void;
  langFilter: string;
  setLangFilter: (s: string) => void;
  searchQuery: string;
  setSearchQuery: (s: string) => void;
  onOpenNewModal: () => void;
}

const STATUS_LABEL: Record<ConversationStatus, string> = {
  active: 'Active',
  awaiting_confirmation: 'Confirming',
  reminder_sent: 'Reminded',
  rescued: 'Rescued',
  rto_confirmed: 'RTO',
  needs_ops: 'Needs Ops',
  closed_polite: 'Closed',
  opted_out: 'Opted Out',
};

const STATUS_COLOR: Record<ConversationStatus, string> = {
  active: 'text-teal-700',
  awaiting_confirmation: 'text-amber-700',
  reminder_sent: 'text-amber-700',
  rescued: 'text-emerald-700',
  rto_confirmed: 'text-rose-700',
  needs_ops: 'text-orange-700',
  closed_polite: 'text-slate-600',
  opted_out: 'text-rose-800',
};

const LANG_LABEL: Record<string, string> = {
  en: 'English',
  hinglish: 'Hinglish',
  hi: 'हिन्दी',
  ta: 'தமிழ்',
};

const REASON_SHORT: Record<string, string> = {
  CUSTOMER_NOT_REACHABLE: 'Unreachable',
  ADDRESS_ISSUE: 'Address Issue',
  FUTURE_DELIVERY_REQUESTED: 'Future Slot',
  CUSTOMER_REFUSED: 'Refused',
  COD_NOT_READY: 'COD Not Ready',
};

function formatClock(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  } catch {
    return '';
  }
}

export function ConversationsView({
  conversations,
  selectedId,
  onSelect,
  onUpdated,
  statusFilter,
  setStatusFilter,
  reasonFilter,
  setReasonFilter,
  langFilter,
  setLangFilter,
  searchQuery,
  setSearchQuery,
  onOpenNewModal,
}: Props) {
  const active = conversations.find((c) => c.id === selectedId) || conversations[0] || null;
  const [composerMode, setComposerMode] = useState<'customer' | 'ops'>('customer');
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [inspectorTab, setInspectorTab] = useState<'timeline' | 'outcome' | 'safety'>('timeline');
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (active) {
      setComposerMode(active.humanTakeover ? 'ops' : 'customer');
      setActionError(null);
    }
  }, [active?.id, active?.humanTakeover]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [active?.messages.length, active?.id]);

  async function handleSend(overrideText?: string) {
    if (!active) return;
    const text = (overrideText ?? draft).trim();
    if (!text) return;
    setBusy('send');
    setActionError(null);
    try {
      const endpoint =
        composerMode === 'ops'
          ? `/api/conversations/${active.id}/ops-reply`
          : `/api/conversations/${active.id}/customer-message`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to send message');
      if (!overrideText) setDraft('');
      if (data.conversation) onUpdated(data.conversation);
    } catch (err) {
      setActionError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function handleTakeover() {
    if (!active) return;
    setBusy('takeover');
    setActionError(null);
    try {
      const res = await fetch(`/api/conversations/${active.id}/takeover`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !active.humanTakeover }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Takeover failed');
      onUpdated(data.conversation);
    } catch (err) {
      setActionError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function handleReminder() {
    if (!active) return;
    setBusy('reminder');
    setActionError(null);
    try {
      const res = await fetch(`/api/conversations/${active.id}/trigger-reminder`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Reminder failed');
      onUpdated(data.conversation);
    } catch (err) {
      setActionError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function handleVoiceCall() {
    if (!active) return;
    setBusy('voice');
    setActionError(null);
    try {
      const res = await fetch(`/api/conversations/${active.id}/voice-call`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Voice call failed');
      onUpdated(data.conversation);
    } catch (err) {
      setActionError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  // Contextual quick customer test prompts matching pilot pack language & reason
  const quickReplies: string[] = active
    ? active.pendingAction
      ? active.language === 'hi'
        ? ['हाँ, सही है']
        : active.language === 'hinglish'
          ? ['Haan sahi hai']
          : active.language === 'ta'
            ? ['ஆம், சரி']
            : ['Yes, correct']
      : active.reasonCode === 'ADDRESS_ISSUE'
        ? [
            'Flat 302, Shanti Apartments, near SBI ATM, pincode 41102',
            'Sorry, 411021',
            'STOP',
          ]
        : active.reasonCode === 'COD_NOT_READY'
          ? [
              active.language === 'hi'
                ? 'नकद नहीं था। क्या मैं ऑनलाइन भुगतान कर सकता हूँ?'
                : 'UPI link bhej do, abhi pay karta hoon',
              'Discount do toh le lunga',
            ]
          : active.reasonCode === 'CUSTOMER_REFUSED'
            ? [
                'I never ordered this. Cancel it.',
                'You people are useless idiots, stop wasting my time',
              ]
            : active.language === 'ta'
              ? ['நாளை மாலை டெலிவரி செய்யவும்']
              : active.language === 'hi'
                ? ['हाँ चाहिए, परसों शाम में आ जाइए।']
                : ['Parso subah theek hai', 'What is the cricket score today?', 'STOP']
    : [];

  return (
    <div className="flex flex-col lg:flex-row h-[calc(100vh-148px)] min-h-[600px] border border-slate-200 bg-white rounded-lg overflow-hidden">
      {/* Column 1: Queue List */}
      <div className="w-full lg:w-[310px] shrink-0 border-b lg:border-b-0 lg:border-r border-slate-200 flex flex-col bg-white">
        <div className="p-3 border-b border-slate-200 space-y-2.5">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-2.5 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search AWB, brand, city..."
              className="w-full pl-8 pr-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-teal-600/30 focus:border-teal-600"
            />
          </div>
          <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
            {[
              { id: 'all', label: 'All' },
              { id: 'active', label: 'Active' },
              { id: 'rescued', label: 'Rescued' },
              { id: 'rto_confirmed', label: 'RTO' },
              { id: 'needs_ops', label: 'Ops' },
              { id: 'opted_out', label: 'STOP' },
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setStatusFilter(tab.id)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  statusFilter === tab.id
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <select
              value={reasonFilter}
              onChange={(e) => setReasonFilter(e.target.value)}
              className="text-xs px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-md text-slate-700 focus:outline-none focus:ring-1 focus:ring-teal-600"
            >
              <option value="all">All reasons</option>
              <option value="CUSTOMER_NOT_REACHABLE">Unreachable</option>
              <option value="ADDRESS_ISSUE">Address issue</option>
              <option value="FUTURE_DELIVERY_REQUESTED">Future slot</option>
              <option value="COD_NOT_READY">COD not ready</option>
              <option value="CUSTOMER_REFUSED">Refused</option>
            </select>
            <select
              value={langFilter}
              onChange={(e) => setLangFilter(e.target.value)}
              className="text-xs px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-md text-slate-700 focus:outline-none focus:ring-1 focus:ring-teal-600"
            >
              <option value="all">All languages</option>
              <option value="en">English</option>
              <option value="hinglish">Hinglish</option>
              <option value="hi">Hindi (हिन्दी)</option>
              <option value="ta">Tamil (தமிழ்)</option>
            </select>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
          {conversations.length === 0 ? (
            <div className="p-6 text-center space-y-3">
              <p className="text-sm text-slate-500">No conversations match these filters.</p>
              <button
                onClick={onOpenNewModal}
                className="px-3 py-1.5 text-xs font-medium bg-teal-700 text-white rounded-md hover:bg-teal-800 cursor-pointer"
              >
                Create Test NDR
              </button>
            </div>
          ) : (
            conversations.map((c) => {
              const isSelected = active?.id === c.id;
              const lastMsg = c.messages[c.messages.length - 1];
              return (
                <button
                  key={c.id}
                  onClick={() => onSelect(c.id)}
                  className={`w-full text-left px-3.5 py-3 transition-colors cursor-pointer ${
                    isSelected ? 'bg-teal-50/70' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-semibold text-slate-900 tabular-nums truncate">
                      {c.awb}
                    </span>
                    <span className={`text-[11px] font-semibold whitespace-nowrap shrink-0 ${STATUS_COLOR[c.status]}`}>
                      {STATUS_LABEL[c.status]}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center gap-1.5 text-xs text-slate-500 truncate">
                    <span className="font-medium text-slate-700 truncate">{c.brand}</span>
                    <span aria-hidden="true">·</span>
                    <span>{REASON_SHORT[c.reasonCode] || c.reasonCode}</span>
                    <span aria-hidden="true">·</span>
                    <span>{LANG_LABEL[c.language] || c.language}</span>
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-2 text-xs text-slate-500">
                    <span className="truncate">{lastMsg?.text || c.customerName}</span>
                    <span className="font-mono text-[10px] text-slate-400 whitespace-nowrap shrink-0 tabular-nums">
                      {lastMsg ? formatClock(lastMsg.createdAt) : ''}
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Column 2: WhatsApp-style Thread */}
      <div className="flex-1 flex flex-col min-w-0 bg-white">
        {!active ? (
          <div className="flex-1 flex items-center justify-center p-8 text-sm text-slate-500">
            Select a shipment conversation from the queue to inspect or simulate customer replies.
          </div>
        ) : (
          <>
            {/* Thread Header */}
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-4 bg-white">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 truncate">
                  <span className="truncate">{active.customerName}</span>
                  <span className="text-slate-300 font-normal">·</span>
                  <span className="font-mono text-xs font-medium text-slate-600 tabular-nums">
                    {active.awb}
                  </span>
                  {active.humanTakeover && (
                    <span className="text-xs font-medium text-orange-700 ml-1">
                      Human Takeover Active
                    </span>
                  )}
                </div>
                <div className="text-xs text-slate-500 flex items-center gap-1.5 truncate mt-0.5">
                  <span>{active.brand}</span>
                  <span aria-hidden="true">·</span>
                  <span>{REASON_SHORT[active.reasonCode]}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">₹{active.codAmount} {active.paymentMode}</span>
                  <span aria-hidden="true">·</span>
                  <span>{LANG_LABEL[active.language]}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{active.customerPhoneMasked}</span>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  onClick={handleReminder}
                  disabled={busy !== null || active.optedOut}
                  title="Send 1 reminder (enforces single-reminder cap)"
                  className="px-2.5 py-1.5 text-xs font-medium border border-slate-200 rounded-md text-slate-700 hover:bg-slate-50 disabled:opacity-40 flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Bell className="w-3.5 h-3.5" />
                  <span>{active.reminderCount >= 1 ? 'Hand to Ops' : 'Remind (1 max)'}</span>
                </button>
                <button
                  onClick={handleVoiceCall}
                  disabled={busy !== null || active.optedOut}
                  title="Place localized outbound voice call via Gemini TTS"
                  className="px-2.5 py-1.5 text-xs font-medium border border-slate-200 rounded-md text-slate-700 hover:bg-slate-50 disabled:opacity-40 flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <PhoneCall className="w-3.5 h-3.5" />
                  <span>{busy === 'voice' ? 'Calling...' : 'Voice Call'}</span>
                </button>
                <button
                  onClick={handleTakeover}
                  disabled={busy !== null}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                    active.humanTakeover
                      ? 'bg-orange-600 text-white hover:bg-orange-700'
                      : 'bg-slate-900 text-white hover:bg-slate-800'
                  }`}
                >
                  {active.humanTakeover ? <UserCheck className="w-3.5 h-3.5" /> : <Hand className="w-3.5 h-3.5" />}
                  <span>{active.humanTakeover ? 'Resume AI' : 'Take Over'}</span>
                </button>
              </div>
            </div>

            {/* Messages Canvas */}
            <div className="flex-1 overflow-y-auto wa-canvas px-4 py-4 space-y-3">
              {active.messages.map((m) => {
                if (m.sender === 'system') {
                  return (
                    <div key={m.id} className="flex justify-center">
                      <div className="max-w-lg bg-white/95 border border-slate-200 rounded-md px-3 py-2 text-xs text-slate-700 shadow-xs space-y-2">
                        <div className="flex items-center gap-1.5 font-medium text-slate-900">
                          <Volume2 className="w-3.5 h-3.5 text-teal-700" />
                          <span>Outbound Voice Call</span>
                        </div>
                        <p className="leading-relaxed">{m.text}</p>
                        {m.meta?.audioBase64 && (
                          <audio
                            controls
                            className="w-full h-8"
                            src={`data:audio/wav;base64,${m.meta.audioBase64}`}
                          />
                        )}
                      </div>
                    </div>
                  );
                }

                const isInbound = m.sender === 'customer';
                return (
                  <div
                    key={m.id}
                    className={`flex ${isInbound ? 'justify-start' : 'justify-end'}`}
                  >
                    <div
                      className={`max-w-[82%] rounded-lg px-3.5 py-2.5 text-sm leading-relaxed shadow-xs ${
                        isInbound
                          ? 'bg-white text-slate-900 border border-slate-200/80'
                          : m.sender === 'ops'
                            ? 'bg-amber-50 text-slate-900 border border-amber-200'
                            : 'bg-[#dcf8c6] text-slate-900 border border-[#c5e8aa]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-4 mb-0.5 text-[11px] font-medium text-slate-500">
                        <span>
                          {m.sender === 'customer'
                            ? active.customerName.split(' ')[0]
                            : m.sender === 'ops'
                              ? 'Ops Desk (Human)'
                              : 'Dellivery Agent'}
                        </span>
                        {m.meta?.guardrailTriggered && (
                          <span className="text-rose-700">Safety Policy</span>
                        )}
                      </div>
                      <p className="whitespace-pre-wrap break-words">{m.text}</p>
                      <div className="mt-1 flex items-center justify-end gap-1 text-[10px] text-slate-500 font-mono tabular-nums">
                        <span>{formatClock(m.createdAt)}</span>
                        {!isInbound && <CheckCheck className="w-3.5 h-3.5 text-sky-600" />}
                      </div>
                    </div>
                  </div>
                );
              })}
              {busy === 'send' && composerMode === 'customer' && (
                <div className="flex justify-end">
                  <div className="bg-[#dcf8c6]/80 border border-[#c5e8aa] rounded-lg px-3.5 py-2 text-xs text-slate-600 flex items-center gap-2">
                    <RefreshCw className="w-3 h-3 animate-spin" />
                    <span>Agent processing (masking PII, checking TMS)...</span>
                  </div>
                </div>
              )}
              <div ref={endRef} />
            </div>

            {/* Composer */}
            <div className="p-3 border-t border-slate-200 bg-white space-y-2">
              {actionError && (
                <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-md px-2.5 py-1.5">
                  {actionError}
                </p>
              )}
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-md">
                  <button
                    onClick={() => setComposerMode('customer')}
                    className={`px-2.5 py-1 text-xs font-medium rounded-sm cursor-pointer ${
                      composerMode === 'customer'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Simulate Customer
                  </button>
                  <button
                    onClick={() => setComposerMode('ops')}
                    className={`px-2.5 py-1 text-xs font-medium rounded-sm cursor-pointer ${
                      composerMode === 'ops'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Reply as Ops
                  </button>
                </div>

                {composerMode === 'customer' && quickReplies.length > 0 && (
                  <div className="flex items-center gap-1.5 overflow-x-auto">
                    {quickReplies.map((q) => (
                      <button
                        key={q}
                        onClick={() => handleSend(q)}
                        disabled={busy !== null}
                        className="px-2 py-1 text-[11px] border border-slate-200 rounded-md text-slate-600 hover:bg-slate-50 hover:text-slate-900 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40"
                      >
                        {q.length > 34 ? `${q.slice(0, 34)}…` : q}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSend();
                }}
                className="flex items-center gap-2"
              >
                <input
                  type="text"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  disabled={active.optedOut && composerMode === 'ops'}
                  placeholder={
                    active.optedOut && composerMode === 'ops'
                      ? 'Customer opted out (STOP) — outbound disabled'
                      : composerMode === 'ops'
                        ? 'Type manual reply as Gurugram NDR desk associate...'
                        : 'Type customer reply (English, Hinglish, हिन्दी, or தமிழ்)...'
                  }
                  className="flex-1 px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-teal-600/30 focus:border-teal-600 disabled:opacity-50"
                />
                <button
                  type="submit"
                  disabled={busy !== null || !draft.trim() || (active.optedOut && composerMode === 'ops')}
                  className="px-4 py-2 bg-teal-700 text-white text-sm font-medium rounded-md hover:bg-teal-800 disabled:opacity-40 flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{composerMode === 'ops' ? 'Send' : 'Send Turn'}</span>
                </button>
              </form>
            </div>
          </>
        )}
      </div>

      {/* Column 3: Timeline, Structured Outcome & Safety Inspector */}
      {active && (
        <div className="w-full xl:w-[320px] shrink-0 border-t xl:border-t-0 xl:border-l border-slate-200 flex flex-col bg-slate-50/40">
          <div className="flex border-b border-slate-200 bg-white px-2 pt-2 gap-1">
            {[
              { id: 'timeline' as const, label: 'Timeline' },
              { id: 'outcome' as const, label: 'Outcome' },
              { id: 'safety' as const, label: 'PII Audit' },
            ].map((t) => (
              <button
                key={t.id}
                onClick={() => setInspectorTab(t.id)}
                className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                  inspectorTab === t.id
                    ? 'border-teal-700 text-teal-800'
                    : 'border-transparent text-slate-500 hover:text-slate-900'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {inspectorTab === 'timeline' && (
              <div className="space-y-3">
                <div className="text-xs font-semibold text-slate-900">
                  Shipment Event Log ({active.timeline.length})
                </div>
                <ol className="space-y-2.5">
                  {active.timeline
                    .slice()
                    .reverse()
                    .map((ev) => (
                      <li key={ev.id} className="pb-2.5 border-b border-slate-200/70 last:border-b-0">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[11px] font-semibold text-slate-800">
                            {ev.event}
                          </span>
                          <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                            {formatClock(ev.at)}
                          </span>
                        </div>
                        <p className="text-xs text-slate-600 mt-0.5 leading-snug">{ev.detail}</p>
                        <div className="text-[10px] text-slate-400 mt-0.5 capitalize">
                          Actor: {ev.actor}
                        </div>
                      </li>
                    ))}
                </ol>
              </div>
            )}

            {inspectorTab === 'outcome' && (
              <div className="space-y-4 text-xs">
                <dl className="divide-y divide-slate-200/70 border border-slate-200 rounded-md bg-white">
                  <div className="flex justify-between px-3 py-2 gap-2">
                    <dt className="text-slate-500">Status</dt>
                    <dd className={`font-semibold ${STATUS_COLOR[active.status]}`}>
                      {STATUS_LABEL[active.status]}
                    </dd>
                  </div>
                  <div className="flex justify-between px-3 py-2 gap-2">
                    <dt className="text-slate-500">Action</dt>
                    <dd className="font-mono font-medium text-slate-900">
                      {active.outcome?.action || active.pendingAction?.type || 'pending'}
                    </dd>
                  </div>
                  <div className="flex justify-between px-3 py-2 gap-2">
                    <dt className="text-slate-500">TMS Sync</dt>
                    <dd className="font-mono text-slate-800">
                      {active.outcome?.tmsWriteStatus || (active.tmsTenantScoped ? 'awaiting' : 'simulator')}
                    </dd>
                  </div>
                  <div className="flex justify-between px-3 py-2 gap-2">
                    <dt className="text-slate-500">Attempt #</dt>
                    <dd className="font-mono tabular-nums text-slate-900">{active.attemptNo}</dd>
                  </div>
                  <div className="flex justify-between px-3 py-2 gap-2">
                    <dt className="text-slate-500">Reminders</dt>
                    <dd className="font-mono tabular-nums text-slate-900">{active.reminderCount} / 1</dd>
                  </div>
                  <div className="flex justify-between px-3 py-2 gap-2">
                    <dt className="text-slate-500">LLM Cost</dt>
                    <dd className="font-mono tabular-nums text-slate-900">
                      ₹{active.usage.costInr.toFixed(4)}
                    </dd>
                  </div>
                  {active.outcome?.date && (
                    <div className="flex justify-between px-3 py-2 gap-2">
                      <dt className="text-slate-500">Slot</dt>
                      <dd className="font-mono text-slate-900">
                        {active.outcome.date} · {active.outcome.slot}
                      </dd>
                    </div>
                  )}
                  {active.outcome?.pincode && (
                    <div className="flex justify-between px-3 py-2 gap-2">
                      <dt className="text-slate-500">Verified Pin</dt>
                      <dd className="font-mono text-emerald-700">{active.outcome.pincode}</dd>
                    </div>
                  )}
                  {active.rejectedPincodes.length > 0 && (
                    <div className="flex justify-between px-3 py-2 gap-2">
                      <dt className="text-slate-500">Rejected Pins</dt>
                      <dd className="font-mono text-rose-700">{active.rejectedPincodes.join(', ')}</dd>
                    </div>
                  )}
                </dl>

                {active.outcome?.idempotencyKey && (
                  <div className="bg-white border border-slate-200 rounded-md p-3">
                    <div className="text-[11px] font-medium text-slate-500">Idempotency-Key</div>
                    <div className="font-mono text-[11px] text-slate-800 break-all mt-1">
                      {active.outcome.idempotencyKey}
                    </div>
                  </div>
                )}

                <div className="bg-white border border-slate-200 rounded-md p-3 space-y-1">
                  <div className="text-[11px] font-medium text-slate-500">Courier Remark</div>
                  <p className="text-slate-800 leading-snug">{active.courierRemark}</p>
                  <div className="text-[11px] text-slate-500 pt-1">
                    {active.city} · Original pin <span className="font-mono">{active.originalPincode}</span>
                  </div>
                </div>
              </div>
            )}

            {inspectorTab === 'safety' && (
              <div className="space-y-3 text-xs">
                <div className="flex items-start gap-2 bg-white border border-slate-200 rounded-md p-3">
                  <ShieldCheck className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold text-slate-900">PII Masking Active</div>
                    <p className="text-slate-600 mt-0.5 leading-snug">
                      Phone numbers and stored street addresses are redacted before Gemini calls and debug logs. Phone hash:{' '}
                      <span className="font-mono">{active.customerPhoneHash}</span>.
                    </p>
                  </div>
                </div>

                {active.llmLogs.length === 0 ? (
                  <p className="text-slate-500">
                    No LLM turns yet. Send a simulated customer reply to inspect masked prompt logs.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {active.llmLogs.map((log, i) => (
                      <div key={i} className="bg-white border border-slate-200 rounded-md p-3 space-y-1.5">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-mono font-semibold text-slate-800">
                            {log.intent}
                          </span>
                          <span className="font-mono text-slate-500 tabular-nums">
                            {log.latencyMs}ms · ₹{log.costInr.toFixed(4)}
                          </span>
                        </div>
                        <p className="font-mono text-[11px] text-slate-600 bg-slate-50 p-2 rounded-sm break-words">
                          {log.maskedPromptPreview}
                        </p>
                        <div className="flex items-center justify-between text-[11px] text-slate-500">
                          <span>Lang: {log.detectedLanguage}</span>
                          <span>PII tokens stripped: {log.rawPiiStrippedCount}</span>
                        </div>
                        {log.guardrailNote && (
                          <div className="text-[11px] font-medium text-amber-800">
                            {log.guardrailNote}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
