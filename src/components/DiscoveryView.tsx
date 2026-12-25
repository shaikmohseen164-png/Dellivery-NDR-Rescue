import { useEffect, useState } from 'react';
import type { PilotDatasetStats } from '../types';

export function DiscoveryView() {
  const [markdown, setMarkdown] = useState('');
  const [stats, setStats] = useState<PilotDatasetStats | null>(null);

  useEffect(() => {
    void fetch('/api/discovery')
      .then((r) => r.json())
      .then((d) => {
        setMarkdown(d.markdown || '');
        setStats(d.dataset || null);
      });
  }, []);

  return (
    <div className="grid grid-cols-1 xl:grid-cols-3 gap-6 max-w-6xl">
      <div className="xl:col-span-2 bg-white border border-slate-200 rounded-lg p-6 space-y-4">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <h2 className="text-base font-semibold text-slate-900">Discovery Note</h2>
          <span className="font-mono text-xs text-slate-400">docs/discovery.md</span>
        </div>
        <article className="space-y-3 text-sm leading-relaxed text-slate-700">
          {markdown.split('\n').map((line, idx) => {
            if (line.startsWith('# ')) {
              return (
                <h1 key={idx} className="text-xl font-bold text-slate-900 pt-1">
                  {line.slice(2)}
                </h1>
              );
            }
            if (line.startsWith('## ')) {
              return (
                <h2 key={idx} className="text-base font-semibold text-slate-900 pt-3 border-t border-slate-100">
                  {line.slice(3)}
                </h2>
              );
            }
            if (line.startsWith('|')) {
              return (
                <div key={idx} className="font-mono text-xs text-slate-600 bg-slate-50 px-3 py-1 rounded-sm overflow-x-auto">
                  {line}
                </div>
              );
            }
            if (line.startsWith('- ')) {
              return (
                <li key={idx} className="ml-5 list-disc text-slate-700">
                  {line.slice(2).replace(/\*\*/g, '')}
                </li>
              );
            }
            if (line.trim() === '---') {
              return <hr key={idx} className="border-slate-100 my-2" />;
            }
            if (!line.trim()) return null;
            return <p key={idx}>{line.replace(/\*\*/g, '')}</p>;
          })}
        </article>
      </div>

      {stats && (
        <div className="space-y-5">
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <div className="flex justify-between items-baseline">
              <h3 className="text-sm font-semibold text-slate-900">Pilot NDR Reasons</h3>
              <span className="font-mono text-xs text-slate-500 tabular-nums">
                n = {stats.ndrTotal}
              </span>
            </div>
            <div className="space-y-2.5">
              {Object.entries(stats.byReason)
                .sort((a, b) => b[1] - a[1])
                .map(([reason, count]) => {
                  const pct = Math.round((count / Math.max(1, stats.ndrTotal)) * 100);
                  return (
                    <div key={reason} className="space-y-1">
                      <div className="flex justify-between text-xs">
                        <span className="font-mono text-slate-700 text-[11px]">{reason}</span>
                        <span className="font-mono tabular-nums text-slate-500">
                          {count} ({pct}%)
                        </span>
                      </div>
                      <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
                        <div className="h-full bg-teal-700" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <div className="flex justify-between items-baseline">
              <h3 className="text-sm font-semibold text-slate-900">Language Tag Distribution</h3>
              <span className="font-mono text-xs text-slate-500 tabular-nums">
                2,000 events
              </span>
            </div>
            <div className="space-y-2">
              {Object.entries(stats.byLanguage)
                .sort((a, b) => b[1] - a[1])
                .map(([lang, count]) => {
                  const pct = Math.round((count / Math.max(1, stats.ndrTotal)) * 100);
                  return (
                    <div key={lang} className="flex justify-between text-xs py-1 border-b border-slate-100 last:border-b-0">
                      <span className="capitalize text-slate-700">{lang}</span>
                      <span className="font-mono tabular-nums text-slate-500">
                        {count} ({pct}%)
                      </span>
                    </div>
                  );
                })}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-2">
            <h3 className="text-sm font-semibold text-slate-900">Eval Hook Contract</h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              Automated test hooks stay active on this deployment when <span className="font-mono">ENABLE_EVAL_HOOKS</span> is enabled:
            </p>
            <div className="font-mono text-[11px] bg-slate-50 border border-slate-200 rounded-md p-2.5 space-y-1.5 text-slate-800">
              <div>POST /api/eval/conversations</div>
              <div>POST /api/eval/conversations/:id/messages</div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
