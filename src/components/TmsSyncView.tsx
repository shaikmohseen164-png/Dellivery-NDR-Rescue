import { useEffect, useState } from 'react';
import { CheckCircle2, KeyRound, MapPin, RefreshCw, Webhook, XCircle } from 'lucide-react';
import type { IdempotencyRecord, TmsRequestLog } from '../types';

interface TmsStatus {
  baseUrl: string;
  connected: boolean;
  tenantId: string;
  rateLimit: { usedLastMinute: number; capPerMinute: number; remaining: number };
  logs: TmsRequestLog[];
  idempotency: IdempotencyRecord[];
}

interface Props {
  onSynced: () => void;
}

export function TmsSyncView({ onSynced }: Props) {
  const [status, setStatus] = useState<TmsStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [manualKey, setManualKey] = useState('');
  const [syncCount, setSyncCount] = useState(10);
  const [pinInput, setPinInput] = useState('560038');
  const [pinResult, setPinResult] = useState<{
    pincode: string;
    valid: boolean;
    serviceable: boolean;
    source: string;
  } | null>(null);

  async function loadStatus() {
    try {
      const res = await fetch('/api/tms/status');
      const data = await res.json();
      setStatus(data);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadStatus();
  }, []);

  async function handleProvisionTenant() {
    setBusy('provision');
    setError(null);
    setNotice(null);
    try {
      const res = await fetch('/api/tms/provision-tenant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'dellivery-ops-console' }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Tenant provisioning failed');
      setNotice(`Provisioned sandbox tenant ${data.tenantId} with ${data.ndrEvents} NDR events.`);
      await loadStatus();
      onSynced();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function handleConnectKey(e: React.FormEvent) {
    e.preventDefault();
    if (!manualKey.trim()) return;
    setBusy('connect');
    setError(null);
    setNotice(null);
    try {
      const res = await fetch('/api/tms/connect-key', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: manualKey.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Invalid key');
      setManualKey('');
      setNotice('Connected TMS Bearer key in server memory.');
      await loadStatus();
      onSynced();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function handleSyncNdr() {
    setBusy('sync');
    setError(null);
    setNotice(null);
    try {
      const res = await fetch('/api/tms/sync-ndr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pages: 1, perPage: syncCount, startPage: 1 }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Sync failed');
      setNotice(
        `Synced ${data.imported} new NDR events (${data.skipped} deduped) out of ${data.totalAvailable} open events.`
      );
      await loadStatus();
      onSynced();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function handleRegisterWebhook() {
    setBusy('webhook');
    setError(null);
    setNotice(null);
    try {
      const res = await fetch('/api/tms/register-webhook', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Webhook registration failed');
      setNotice(`Registered TMS webhook: ${data.webhookUrl}`);
      await loadStatus();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function handleCheckPincode(e: React.FormEvent) {
    e.preventDefault();
    setBusy('pincode');
    setPinResult(null);
    try {
      const res = await fetch(`/api/tms/pincode/${encodeURIComponent(pinInput.trim())}`);
      const data = await res.json();
      setPinResult(data);
      await loadStatus();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  if (loading || !status) {
    return (
      <div className="p-8 text-sm text-slate-500">Loading TMS integration status...</div>
    );
  }

  const ratePct = Math.min(100, Math.round((status.rateLimit.usedLastMinute / status.rateLimit.capPerMinute) * 100));

  return (
    <div className="space-y-6 max-w-6xl">
      {notice && (
        <div className="px-4 py-2.5 bg-emerald-50 border border-emerald-200 rounded-md text-sm text-emerald-800">
          {notice}
        </div>
      )}
      {error && (
        <div className="px-4 py-2.5 bg-rose-50 border border-rose-200 rounded-md text-sm text-rose-800">
          {error}
        </div>
      )}

      {/* Top Row: Tenant Connection + Pincode Checker */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">TMS Sandbox Connection</h2>
              <p className="text-xs text-slate-500 mt-0.5 font-mono">{status.baseUrl}</p>
            </div>
            <span
              className={`text-xs font-semibold whitespace-nowrap ${
                status.connected ? 'text-emerald-700' : 'text-amber-700'
              }`}
            >
              {status.connected ? `Connected (${status.tenantId})` : 'Not Connected'}
            </span>
          </div>

          <div className="space-y-1.5">
            <div className="flex justify-between text-xs">
              <span className="text-slate-600">Rate Limit Budget (per-key rolling 60s cap)</span>
              <span className="font-mono tabular-nums text-slate-900">
                {status.rateLimit.usedLastMinute} / {status.rateLimit.capPerMinute} req
              </span>
            </div>
            <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
              <div
                className={`h-full transition-all ${
                  ratePct > 80 ? 'bg-amber-600' : 'bg-teal-700'
                }`}
                style={{ width: `${ratePct}%` }}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              onClick={handleProvisionTenant}
              disabled={busy !== null}
              className="px-3.5 py-2 text-xs font-medium bg-teal-700 text-white rounded-md hover:bg-teal-800 disabled:opacity-40 flex items-center gap-1.5 cursor-pointer"
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>{busy === 'provision' ? 'Provisioning...' : 'Provision Fresh Sandbox Tenant'}</span>
            </button>

            <div className="flex items-center gap-1.5">
              <select
                value={syncCount}
                onChange={(e) => setSyncCount(Number(e.target.value))}
                className="text-xs px-2 py-2 border border-slate-200 rounded-md bg-slate-50"
              >
                <option value={5}>5 NDRs</option>
                <option value={10}>10 NDRs</option>
                <option value={25}>25 NDRs</option>
                <option value={50}>50 NDRs (1 page)</option>
              </select>
              <button
                onClick={handleSyncNdr}
                disabled={busy !== null || !status.connected}
                className="px-3.5 py-2 text-xs font-medium border border-slate-200 text-slate-800 rounded-md hover:bg-slate-50 disabled:opacity-40 flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${busy === 'sync' ? 'animate-spin' : ''}`} />
                <span>Poll Open NDRs</span>
              </button>
            </div>

            <button
              onClick={handleRegisterWebhook}
              disabled={busy !== null || !status.connected}
              className="px-3.5 py-2 text-xs font-medium border border-slate-200 text-slate-800 rounded-md hover:bg-slate-50 disabled:opacity-40 flex items-center gap-1.5 cursor-pointer"
            >
              <Webhook className="w-3.5 h-3.5" />
              <span>Register Webhook</span>
            </button>
          </div>

          <form onSubmit={handleConnectKey} className="pt-2 border-t border-slate-100 flex items-center gap-2">
            <input
              type="password"
              value={manualKey}
              onChange={(e) => setManualKey(e.target.value)}
              placeholder="Or paste an existing TMS Bearer key (kept in server memory only)"
              className="flex-1 px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-teal-600/30"
            />
            <button
              type="submit"
              disabled={busy !== null || manualKey.trim().length < 8}
              className="px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-md hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
            >
              Attach Key
            </button>
          </form>
        </div>

        {/* Bonus: Live Pincode Serviceability Checker */}
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Pincode Serviceability</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Live check via <span className="font-mono">GET /v1/pincodes/:pin</span>
            </p>
          </div>
          <form onSubmit={handleCheckPincode} className="flex gap-2">
            <input
              type="text"
              value={pinInput}
              onChange={(e) => setPinInput(e.target.value)}
              placeholder="560038"
              className="flex-1 px-3 py-2 font-mono text-sm bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-teal-600/30"
            />
            <button
              type="submit"
              disabled={busy !== null}
              className="px-3.5 py-2 text-xs font-medium bg-slate-900 text-white rounded-md hover:bg-slate-800 disabled:opacity-40 flex items-center gap-1.5 cursor-pointer"
            >
              <MapPin className="w-3.5 h-3.5" />
              <span>Check</span>
            </button>
          </form>
          <div className="flex gap-1.5 flex-wrap">
            {['560038', '411021', '41102', '999999'].map((sample) => (
              <button
                key={sample}
                onClick={() => setPinInput(sample)}
                className="font-mono text-[11px] px-2 py-0.5 border border-slate-200 rounded-sm text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                {sample}
              </button>
            ))}
          </div>
          {pinResult && (
            <div
              className={`p-3 rounded-md border text-xs flex items-start gap-2 ${
                pinResult.valid && pinResult.serviceable
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-rose-50 border-rose-200 text-rose-900'
              }`}
            >
              {pinResult.valid && pinResult.serviceable ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              ) : (
                <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <div>
                <div className="font-mono font-semibold">{pinResult.pincode}</div>
                <div className="mt-0.5">
                  Valid: {String(pinResult.valid)} · Serviceable: {String(pinResult.serviceable)} · Source:{' '}
                  {pinResult.source}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Idempotency Ledger */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Idempotency Write Ledger</h3>
            <p className="text-xs text-slate-500">
              Every write persists a deterministic key before calling TMS and checks shipment state on ambiguous 5xx/timeouts.
            </p>
          </div>
          <span className="font-mono text-xs text-slate-500 tabular-nums">
            {status.idempotency.length} records
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
              <tr>
                <th className="text-left px-4 py-2 font-medium">Idempotency-Key</th>
                <th className="text-left px-4 py-2 font-medium">AWB</th>
                <th className="text-left px-4 py-2 font-medium">Action</th>
                <th className="text-left px-4 py-2 font-medium">Status</th>
                <th className="text-right px-4 py-2 font-medium">Attempts</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {status.idempotency.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                    No TMS writes executed yet. Provision a tenant, sync NDRs, and complete a confirmation loop to see idempotency keys.
                  </td>
                </tr>
              ) : (
                status.idempotency.map((r) => (
                  <tr key={r.key} className="hover:bg-slate-50">
                    <td className="px-4 py-2.5 font-mono text-slate-700">{r.key}</td>
                    <td className="px-4 py-2.5 font-mono text-slate-900">{r.awb}</td>
                    <td className="px-4 py-2.5 font-mono text-slate-700">{r.action}</td>
                    <td className="px-4 py-2.5 font-medium text-emerald-700">{r.status}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">{r.attempts}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Live Request & Retry Log */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">Recent TMS Request Log</h3>
          <button
            onClick={() => void loadStatus()}
            className="text-xs font-medium text-teal-700 hover:text-teal-800 cursor-pointer"
          >
            Refresh
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
              <tr>
                <th className="text-left px-4 py-2 font-medium">Method</th>
                <th className="text-left px-4 py-2 font-medium">Endpoint</th>
                <th className="text-left px-4 py-2 font-medium">Status</th>
                <th className="text-right px-4 py-2 font-medium">Attempts</th>
                <th className="text-right px-4 py-2 font-medium">Latency</th>
                <th className="text-left px-4 py-2 font-medium">Note</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {status.logs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                    No outbound TMS calls recorded yet.
                  </td>
                </tr>
              ) : (
                status.logs.slice(0, 20).map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50">
                    <td className="px-4 py-2 font-mono font-semibold text-slate-700">{log.method}</td>
                    <td className="px-4 py-2 font-mono text-slate-800">{log.path}</td>
                    <td
                      className={`px-4 py-2 font-mono font-semibold ${
                        log.status === 200 || log.status === 201 || log.status === 'recovered'
                          ? 'text-emerald-700'
                          : 'text-amber-700'
                      }`}
                    >
                      {log.status}
                    </td>
                    <td className="px-4 py-2 text-right font-mono tabular-nums">{log.attempts}</td>
                    <td className="px-4 py-2 text-right font-mono tabular-nums text-slate-600">
                      {log.durationMs}ms
                    </td>
                    <td className="px-4 py-2 text-slate-500 max-w-xs truncate">{log.note || '—'}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
