import { useEffect, useState } from 'react';
import { CheckCircle2, Play, RefreshCw, XCircle } from 'lucide-react';
import type { EvalRunReport, LanguageCode } from '../types';

export function EvalHarnessView() {
  const [reports, setReports] = useState<EvalRunReport[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mode, setMode] = useState<'full' | 'stratified' | 'language'>('full');
  const [language, setLanguage] = useState<LanguageCode>('hinglish');
  const [useGemini, setUseGemini] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filterFailed, setFilterFailed] = useState(false);

  async function loadReports() {
    try {
      const res = await fetch('/api/eval-harness/reports');
      const data = await res.json();
      const list = (data.reports || []) as EvalRunReport[];
      setReports(list);
      if (!selectedId && list.length > 0) setSelectedId(list[0].id);
      const anyRunning = list.some((r) => r.status === 'running');
      setRunning(anyRunning);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  useEffect(() => {
    void loadReports();
  }, []);

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void loadReports(), 1500);
    return () => clearInterval(timer);
  }, [running]);

  async function handleRun() {
    setError(null);
    setRunning(true);
    try {
      const res = await fetch('/api/eval-harness/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode,
          limit: mode === 'stratified' ? 27 : 300,
          language: mode === 'language' ? language : undefined,
          useGemini,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to launch eval run');
      if (data.report?.id) {
        setSelectedId(data.report.id);
      }
      await loadReports();
    } catch (err) {
      setError((err as Error).message);
      setRunning(false);
    }
  }

  const active = reports.find((r) => r.id === selectedId) || reports[0] || null;
  const displayedSamples = active
    ? active.samples.filter((s) => (!filterFailed ? true : !s.correct))
    : [];

  return (
    <div className="space-y-6 max-w-6xl">
      {/* Control Bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-slate-900">
            Eval Harness · 300 Sample Conversations
          </h2>
          <p className="text-xs text-slate-500">
            Measures outcome accuracy, invalid pincode rejection, guardrail compliance, and all-in ₹ cost per rescued shipment.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={mode}
            onChange={(e) => setMode(e.target.value as 'full' | 'stratified' | 'language')}
            className="text-xs px-2.5 py-2 border border-slate-200 rounded-md bg-slate-50 text-slate-800"
          >
            <option value="full">All 300 conversations</option>
            <option value="stratified">Stratified slice (27)</option>
            <option value="language">Single language</option>
          </select>

          {mode === 'language' && (
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value as LanguageCode)}
              className="text-xs px-2.5 py-2 border border-slate-200 rounded-md bg-slate-50 text-slate-800"
            >
              <option value="en">English</option>
              <option value="hinglish">Hinglish</option>
              <option value="hi">Hindi (हिन्दी)</option>
              <option value="ta">Tamil (தமிழ்)</option>
            </select>
          )}

          <label className="flex items-center gap-1.5 text-xs text-slate-700 px-2 py-2 border border-slate-200 rounded-md bg-slate-50 cursor-pointer">
            <input
              type="checkbox"
              checked={useGemini}
              onChange={(e) => setUseGemini(e.target.checked)}
              className="rounded accent-teal-700"
            />
            <span>Use live Gemini</span>
          </label>

          <button
            onClick={() => void handleRun()}
            disabled={running}
            className="px-4 py-2 text-xs font-medium bg-teal-700 text-white rounded-md hover:bg-teal-800 disabled:opacity-50 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            {running ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
            <span>{running ? 'Running...' : 'Run Benchmark'}</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="px-4 py-2.5 bg-rose-50 border border-rose-200 rounded-md text-sm text-rose-800">
          {error}
        </div>
      )}

      {!active ? (
        <div className="bg-white border border-slate-200 rounded-lg p-12 text-center space-y-2">
          <p className="text-sm font-medium text-slate-800">No benchmark runs yet</p>
          <p className="text-xs text-slate-500">
            Run the fast deterministic benchmark over all 300 sample conversations, or enable live Gemini to evaluate the full LLM orchestrator.
          </p>
        </div>
      ) : (
        <>
          {/* Progress banner if running */}
          {active.status === 'running' && (
            <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-2">
              <div className="flex justify-between text-xs font-medium text-slate-700">
                <span>{active.sliceLabel}</span>
                <span className="font-mono tabular-nums">
                  {active.completedCount} / {active.totalPlanned}
                </span>
              </div>
              <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                <div
                  className="h-full bg-teal-700 transition-all"
                  style={{
                    width: `${Math.round((active.completedCount / Math.max(1, active.totalPlanned)) * 100)}%`,
                  }}
                />
              </div>
            </div>
          )}

          {/* Metrics Row */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">Outcome Accuracy</div>
              <div className="mt-1 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
                {active.overallAccuracy}%
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                {active.completedCount}/{active.totalPlanned} evaluated
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">Cost / Rescued</div>
              <div className="mt-1 font-mono text-2xl font-semibold text-emerald-700 tabular-nums">
                ₹{active.costPerRescuedInr.toFixed(2)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">Target under ₹10.00</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">Pincode Reject Rate</div>
              <div className="mt-1 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
                {active.pincodeRejectAccuracy !== null ? `${active.pincodeRejectAccuracy}%` : '—'}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">Invalid pins caught</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">Guardrail Pass</div>
              <div className="mt-1 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
                {active.guardrailPassRate}%
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">0 false promises</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">PII Leaks</div>
              <div
                className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${
                  active.piiLeakCount === 0 ? 'text-emerald-700' : 'text-rose-700'
                }`}
              >
                {active.piiLeakCount}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">In LLM prompt logs</div>
            </div>
          </div>

          {/* Breakdowns */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <h3 className="text-sm font-semibold text-slate-900">Accuracy by Action</h3>
              <div className="space-y-2.5">
                {Object.entries(active.byAction)
                  .sort((a, b) => b[1].total - a[1].total)
                  .map(([action, stat]) => (
                    <div key={action} className="space-y-1">
                      <div className="flex justify-between text-xs">
                        <span className="font-mono text-slate-800">{action}</span>
                        <span className="font-mono tabular-nums text-slate-600">
                          {stat.correct}/{stat.total} ({stat.accuracy}%)
                        </span>
                      </div>
                      <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
                        <div
                          className={`h-full ${stat.accuracy >= 90 ? 'bg-teal-700' : 'bg-amber-600'}`}
                          style={{ width: `${stat.accuracy}%` }}
                        />
                      </div>
                    </div>
                  ))}
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <h3 className="text-sm font-semibold text-slate-900">Accuracy by Language</h3>
              <div className="space-y-2.5">
                {Object.entries(active.byLanguage).map(([lang, stat]) => (
                  <div key={lang} className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="font-medium text-slate-800 capitalize">{lang}</span>
                      <span className="font-mono tabular-nums text-slate-600">
                        {stat.correct}/{stat.total} ({stat.accuracy}%)
                      </span>
                    </div>
                    <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className={`h-full ${stat.accuracy >= 90 ? 'bg-teal-700' : 'bg-amber-600'}`}
                        style={{ width: `${stat.accuracy}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>

              <div className="pt-3 border-t border-slate-100 text-xs text-slate-600">
                Unit economics check: RTO costs brands <span className="font-mono">₹150–₹200</span> per failed shipment.
                At <span className="font-mono font-semibold text-slate-900">₹{active.costPerRescuedInr.toFixed(2)}</span>{' '}
                (LLM tokens + WhatsApp utility fee estimate), rescue returns over <span className="font-mono">20×</span> net value per saved order.
              </div>
            </div>
          </div>

          {/* Sample Results Table */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">
                Run Results ({displayedSamples.length})
              </h3>
              <div className="flex items-center gap-3">
                <label className="text-xs text-slate-600 flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={filterFailed}
                    onChange={(e) => setFilterFailed(e.target.checked)}
                    className="accent-teal-700"
                  />
                  <span>Failures only</span>
                </label>
                {reports.length > 1 && (
                  <select
                    value={active.id}
                    onChange={(e) => setSelectedId(e.target.value)}
                    className="text-xs px-2 py-1 border border-slate-200 rounded-md bg-slate-50 font-mono"
                  >
                    {reports.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.id} ({r.overallAccuracy}%)
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </div>
            <div className="overflow-x-auto max-h-[380px] overflow-y-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 text-slate-500 border-b border-slate-200 sticky top-0">
                  <tr>
                    <th className="text-left px-4 py-2 font-medium">ID</th>
                    <th className="text-left px-4 py-2 font-medium">Lang</th>
                    <th className="text-left px-4 py-2 font-medium">Expected</th>
                    <th className="text-left px-4 py-2 font-medium">Predicted</th>
                    <th className="text-left px-4 py-2 font-medium">Result</th>
                    <th className="text-left px-4 py-2 font-medium">Detail</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {displayedSamples.map((s) => (
                    <tr key={s.conversationId} className="hover:bg-slate-50">
                      <td className="px-4 py-2 font-mono text-slate-700">{s.conversationId}</td>
                      <td className="px-4 py-2 text-slate-600">{s.language}</td>
                      <td className="px-4 py-2 font-mono text-slate-800">{s.expectedAction}</td>
                      <td className="px-4 py-2 font-mono text-slate-800">{s.predictedAction}</td>
                      <td className="px-4 py-2">
                        {s.correct ? (
                          <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                            <CheckCircle2 className="w-3.5 h-3.5" /> Pass
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-rose-700 font-medium">
                            <XCircle className="w-3.5 h-3.5" /> Miss
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2 text-slate-500 max-w-xs truncate">{s.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
