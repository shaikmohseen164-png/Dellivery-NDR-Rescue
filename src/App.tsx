import { useCallback, useEffect, useState } from 'react';
import {
  FileText,
  FlaskConical,
  MessageSquare,
  Plus,
  RefreshCw,
  Server,
  Sliders,
  X,
} from 'lucide-react';
import { BrandConfigView } from './components/BrandConfigView';
import { ConversationsView } from './components/ConversationsView';
import { DiscoveryView } from './components/DiscoveryView';
import { EvalHarnessView } from './components/EvalHarnessView';
import { TmsSyncView } from './components/TmsSyncView';
import type { Conversation, LanguageCode, OpsMetrics, ReasonCode } from './types';

type ViewId = 'conversations' | 'tms' | 'eval' | 'brands' | 'discovery';

const NAV_ITEMS: Array<{ id: ViewId; label: string; icon: typeof MessageSquare }> = [
  { id: 'conversations', label: 'Conversations', icon: MessageSquare },
  { id: 'tms', label: 'TMS Sync', icon: Server },
  { id: 'eval', label: 'Eval Harness', icon: FlaskConical },
  { id: 'brands', label: 'Brand Config', icon: Sliders },
  { id: 'discovery', label: 'Discovery', icon: FileText },
];

export default function App() {
  const [view, setView] = useState<ViewId>('conversations');
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [metrics, setMetrics] = useState<OpsMetrics | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState('all');
  const [reasonFilter, setReasonFilter] = useState('all');
  const [langFilter, setLangFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(true);

  // New Test NDR modal state
  const [showNewModal, setShowNewModal] = useState(false);
  const [newReason, setNewReason] = useState<ReasonCode>('ADDRESS_ISSUE');
  const [newLang, setNewLang] = useState<LanguageCode>('hinglish');
  const [newBrand, setNewBrand] = useState('Bewakoof');
  const [newCustomer, setNewCustomer] = useState('Rohan Verma');
  const [creating, setCreating] = useState(false);

  const loadConversations = useCallback(async () => {
    const qs = new URLSearchParams({
      status: statusFilter,
      reason: reasonFilter,
      language: langFilter,
      q: searchQuery,
    });
    const res = await fetch(`/api/conversations?${qs.toString()}`);
    if (!res.ok) return;
    const data = await res.json();
    const list = (data.conversations || []) as Conversation[];
    setConversations(list);
    setMetrics(data.metrics || null);
    setSelectedId((prev) => {
      if (prev && list.some((c) => c.id === prev)) return prev;
      return list[0]?.id || null;
    });
    setLoading(false);
  }, [statusFilter, reasonFilter, langFilter, searchQuery]);

  useEffect(() => {
    void loadConversations();
  }, [loadConversations]);

  function handleConversationUpdated(updated: Conversation) {
    setConversations((prev) => {
      const exists = prev.some((c) => c.id === updated.id);
      if (!exists) return [updated, ...prev];
      return prev.map((c) => (c.id === updated.id ? updated : c));
    });
    void loadConversations();
  }

  async function handleCreateTestNdr(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    try {
      const res = await fetch('/api/conversations/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reasonCode: newReason,
          language: newLang,
          brand: newBrand,
          customerName: newCustomer.trim() || 'Rohan Verma',
        }),
      });
      const data = await res.json();
      if (res.ok && data.conversation) {
        setShowNewModal(false);
        setView('conversations');
        setStatusFilter('all');
        setReasonFilter('all');
        setLangFilter('all');
        setSelectedId(data.conversation.id);
        await loadConversations();
      }
    } finally {
      setCreating(false);
    }
  }

  const activeNavLabel = NAV_ITEMS.find((n) => n.id === view)?.label || 'Conversations';

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      {/* Left Navigation Sidebar */}
      <aside className="w-[216px] shrink-0 bg-white border-r border-slate-200 hidden md:flex flex-col">
        <div className="h-14 px-5 flex items-center border-b border-slate-200">
          <span className="text-[15px] font-bold tracking-tight text-slate-900 whitespace-nowrap">
            Dellivery Rescue
          </span>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = view === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setView(item.id)}
                className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-teal-50 text-teal-800'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-100 text-[11px] text-slate-500 space-y-1">
          <div>Gurugram NDR Desk</div>
          <div className="font-mono text-slate-400">RTO target &lt; 24%</div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Header */}
        <header className="h-14 bg-white border-b border-slate-200 px-5 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-2 text-sm min-w-0">
            <span className="text-slate-400 hidden sm:inline">NDR Operations</span>
            <span className="text-slate-300 hidden sm:inline">/</span>
            <span className="font-semibold text-slate-900 whitespace-nowrap">{activeNavLabel}</span>
          </div>

          {/* Mobile nav switcher */}
          <select
            value={view}
            onChange={(e) => setView(e.target.value as ViewId)}
            className="md:hidden text-xs px-2 py-1.5 border border-slate-200 rounded-md bg-slate-50"
          >
            {NAV_ITEMS.map((n) => (
              <option key={n.id} value={n.id}>
                {n.label}
              </option>
            ))}
          </select>

          <button
            onClick={() => setShowNewModal(true)}
            className="px-3.5 py-1.5 bg-teal-700 text-white text-xs font-medium rounded-md hover:bg-teal-800 flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Test NDR</span>
          </button>
        </header>

        {/* Workspace Viewport */}
        <main className="flex-1 p-5 space-y-4 overflow-y-auto">
          {/* Compact KPI Strip on primary Conversations view */}
          {view === 'conversations' && metrics && (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
              <div className="bg-white border border-slate-200 rounded-lg px-3.5 py-2.5">
                <div className="text-[11px] text-slate-500">Contacted</div>
                <div className="font-mono text-lg font-semibold text-slate-900 tabular-nums">
                  {metrics.contacted}
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg px-3.5 py-2.5">
                <div className="text-[11px] text-slate-500">Resolved</div>
                <div className="font-mono text-lg font-semibold text-slate-900 tabular-nums">
                  {metrics.resolved}
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg px-3.5 py-2.5">
                <div className="text-[11px] text-slate-500">Rescued Rate</div>
                <div className="font-mono text-lg font-semibold text-emerald-700 tabular-nums">
                  {metrics.rescuedRatePct}%
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg px-3.5 py-2.5">
                <div className="text-[11px] text-slate-500">Median TTR</div>
                <div className="font-mono text-lg font-semibold text-slate-900 tabular-nums">
                  {metrics.medianTimeToResolveMin !== null ? `${metrics.medianTimeToResolveMin}m` : '—'}
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg px-3.5 py-2.5">
                <div className="text-[11px] text-slate-500">RTO Freight Saved</div>
                <div className="font-mono text-lg font-semibold text-slate-900 tabular-nums">
                  ₹{metrics.rtoSavingsInrLow}
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg px-3.5 py-2.5">
                <div className="text-[11px] text-slate-500">Dupes Prevented</div>
                <div className="font-mono text-lg font-semibold text-teal-800 tabular-nums">
                  {metrics.duplicateWritesPrevented}
                </div>
              </div>
            </div>
          )}

          {loading && view === 'conversations' ? (
            <div className="flex items-center gap-2 p-8 text-sm text-slate-500">
              <RefreshCw className="w-4 h-4 animate-spin" />
              <span>Loading NDR conversations...</span>
            </div>
          ) : view === 'conversations' ? (
            <ConversationsView
              conversations={conversations}
              selectedId={selectedId}
              onSelect={setSelectedId}
              onUpdated={handleConversationUpdated}
              statusFilter={statusFilter}
              setStatusFilter={setStatusFilter}
              reasonFilter={reasonFilter}
              setReasonFilter={setReasonFilter}
              langFilter={langFilter}
              setLangFilter={setLangFilter}
              searchQuery={searchQuery}
              setSearchQuery={setSearchQuery}
              onOpenNewModal={() => setShowNewModal(true)}
            />
          ) : view === 'tms' ? (
            <TmsSyncView onSynced={() => void loadConversations()} />
          ) : view === 'eval' ? (
            <EvalHarnessView />
          ) : view === 'brands' ? (
            <BrandConfigView />
          ) : (
            <DiscoveryView />
          )}
        </main>
      </div>

      {/* Create New Test NDR Modal */}
      {showNewModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg w-full max-w-md shadow-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">Start Test NDR Conversation</h2>
              <button
                onClick={() => setShowNewModal(false)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateTestNdr} className="p-5 space-y-4 text-sm">
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700">Customer Name</label>
                <input
                  type="text"
                  value={newCustomer}
                  onChange={(e) => setNewCustomer(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-md bg-slate-50 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-700">Failure Reason</label>
                  <select
                    value={newReason}
                    onChange={(e) => setNewReason(e.target.value as ReasonCode)}
                    className="w-full px-2.5 py-2 border border-slate-200 rounded-md bg-slate-50 text-xs"
                  >
                    <option value="ADDRESS_ISSUE">Address issue</option>
                    <option value="CUSTOMER_NOT_REACHABLE">Not reachable</option>
                    <option value="COD_NOT_READY">COD not ready</option>
                    <option value="FUTURE_DELIVERY_REQUESTED">Future delivery</option>
                    <option value="CUSTOMER_REFUSED">Refused / not ordered</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-700">Language</label>
                  <select
                    value={newLang}
                    onChange={(e) => setNewLang(e.target.value as LanguageCode)}
                    className="w-full px-2.5 py-2 border border-slate-200 rounded-md bg-slate-50 text-xs"
                  >
                    <option value="hinglish">Hinglish (Roman)</option>
                    <option value="en">English</option>
                    <option value="hi">Hindi (हिन्दी)</option>
                    <option value="ta">Tamil (தமிழ்)</option>
                  </select>
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700">Brand</label>
                <select
                  value={newBrand}
                  onChange={(e) => setNewBrand(e.target.value)}
                  className="w-full px-2.5 py-2 border border-slate-200 rounded-md bg-slate-50 text-xs"
                >
                  {[
                    'Bewakoof',
                    'Wakefit',
                    'Plum',
                    'boAt',
                    'Sugar Cosmetics',
                    'Mamaearth',
                    'Lenskart Lite',
                    'Bombay Shaving Co',
                    'Snitch',
                    'The Souled Store',
                  ].map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
              </div>

              <p className="text-[11px] text-slate-500">
                If a TMS sandbox tenant is connected in TMS Sync, this creates a live shipment via{' '}
                <span className="font-mono">POST /v1/sandbox/ndr</span> so write-backs update the real TMS.
              </p>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowNewModal(false)}
                  className="px-3.5 py-2 text-xs font-medium border border-slate-200 rounded-md text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="px-4 py-2 text-xs font-medium bg-teal-700 text-white rounded-md hover:bg-teal-800 disabled:opacity-50 cursor-pointer"
                >
                  {creating ? 'Creating...' : 'Create & Open Chat'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
