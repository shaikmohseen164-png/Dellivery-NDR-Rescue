import { useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import type { AllowedAction, BrandConfig, BrandTone, LanguageCode } from '../types';

const ALL_ACTIONS: Array<{ id: AllowedAction; label: string }> = [
  { id: 'reattempt', label: 'Re-attempt slot' },
  { id: 'address_update', label: 'Address update' },
  { id: 'prepaid', label: 'Switch to prepaid' },
  { id: 'rto', label: 'Confirm RTO' },
];

const ALL_LANGS: Array<{ id: LanguageCode; label: string }> = [
  { id: 'en', label: 'English' },
  { id: 'hinglish', label: 'Hinglish' },
  { id: 'hi', label: 'हिन्दी' },
  { id: 'ta', label: 'தமிழ்' },
];

export function BrandConfigView() {
  const [brands, setBrands] = useState<BrandConfig[]>([]);
  const [saving, setSaving] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  useEffect(() => {
    void fetch('/api/brands')
      .then((r) => r.json())
      .then((d) => setBrands(d.brands || []));
  }, []);

  async function saveBrand(brand: string, patch: Partial<BrandConfig>) {
    setSaving(brand);
    setSavedNotice(null);
    try {
      const res = await fetch(`/api/brands/${encodeURIComponent(brand)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (res.ok && data.brand) {
        setBrands((prev) => prev.map((b) => (b.brand === brand ? data.brand : b)));
        setSavedNotice(`Saved policy for ${brand}`);
        setTimeout(() => setSavedNotice(null), 2200);
      }
    } finally {
      setSaving(null);
    }
  }

  return (
    <div className="space-y-5 max-w-6xl">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Brand Policies & Tone</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Configure conversation tone, permitted rescue actions, and active languages per D2C brand. Discounts and refunds remain globally blocked.
          </p>
        </div>
        {savedNotice && (
          <span className="text-xs font-medium text-emerald-700 inline-flex items-center gap-1">
            <Check className="w-3.5 h-3.5" /> {savedNotice}
          </span>
        )}
      </div>

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
              <tr>
                <th className="text-left px-4 py-2.5 font-medium">Brand</th>
                <th className="text-left px-4 py-2.5 font-medium">Tone</th>
                <th className="text-left px-4 py-2.5 font-medium">Allowed Actions</th>
                <th className="text-left px-4 py-2.5 font-medium">Languages</th>
                <th className="text-left px-4 py-2.5 font-medium">Ops Phone</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {brands.map((b) => (
                <tr key={b.brand} className="hover:bg-slate-50/70">
                  <td className="px-4 py-3 font-medium text-slate-900 whitespace-nowrap">
                    {b.displayName}
                    <div className="text-[11px] font-normal text-slate-400">
                      Max reminders: {b.maxReminders}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <select
                      value={b.tone}
                      disabled={saving === b.brand}
                      onChange={(e) =>
                        void saveBrand(b.brand, { tone: e.target.value as BrandTone })
                      }
                      className="text-xs px-2 py-1.5 border border-slate-200 rounded-md bg-white text-slate-800"
                    >
                      <option value="warm">Warm</option>
                      <option value="concise">Concise</option>
                      <option value="formal">Formal</option>
                    </select>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap gap-1.5">
                      {ALL_ACTIONS.map((a) => {
                        const enabled = b.allowedActions.includes(a.id);
                        return (
                          <button
                            key={a.id}
                            disabled={saving === b.brand}
                            onClick={() => {
                              const next = enabled
                                ? b.allowedActions.filter((x) => x !== a.id)
                                : [...b.allowedActions, a.id];
                              if (next.length === 0) return;
                              void saveBrand(b.brand, { allowedActions: next });
                            }}
                            className={`px-2 py-1 text-[11px] rounded-md border transition-colors cursor-pointer whitespace-nowrap ${
                              enabled
                                ? 'bg-teal-50 border-teal-200 text-teal-800 font-medium'
                                : 'bg-white border-slate-200 text-slate-400 line-through'
                            }`}
                          >
                            {a.label}
                          </button>
                        );
                      })}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap gap-1.5">
                      {ALL_LANGS.map((l) => {
                        const enabled = b.languages.includes(l.id);
                        return (
                          <button
                            key={l.id}
                            disabled={saving === b.brand}
                            onClick={() => {
                              const next = enabled
                                ? b.languages.filter((x) => x !== l.id)
                                : [...b.languages, l.id];
                              if (next.length === 0) return;
                              void saveBrand(b.brand, { languages: next });
                            }}
                            className={`px-2 py-1 text-[11px] rounded-md border transition-colors cursor-pointer whitespace-nowrap ${
                              enabled
                                ? 'bg-slate-900 border-slate-900 text-white font-medium'
                                : 'bg-white border-slate-200 text-slate-400'
                            }`}
                          >
                            {l.label}
                          </button>
                        );
                      })}
                    </div>
                  </td>
                  <td className="px-4 py-3 font-mono text-slate-600 whitespace-nowrap tabular-nums">
                    {b.supportPhone}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
