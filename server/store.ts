import fs from 'fs';
import path from 'path';
import type {
  BrandConfig,
  Conversation,
  EvalRunReport,
  IdempotencyRecord,
  OpsMetrics,
  TmsRequestLog,
} from './types.ts';

const STORE_DIR = path.resolve(process.cwd(), 'data');
const STORE_PATH = path.join(STORE_DIR, 'runtime_store.json');

export const DEFAULT_BRANDS: BrandConfig[] = [
  {
    brand: 'Wakefit',
    displayName: 'Wakefit',
    tone: 'warm',
    allowedActions: ['reattempt', 'address_update', 'prepaid', 'rto'],
    languages: ['en', 'hinglish', 'hi', 'ta'],
    supportPhone: '1800-103-6543',
    maxReminders: 1,
  },
  {
    brand: 'Plum',
    displayName: 'Plum Goodness',
    tone: 'warm',
    allowedActions: ['reattempt', 'address_update', 'prepaid', 'rto'],
    languages: ['en', 'hinglish', 'hi', 'ta'],
    supportPhone: '1800-202-7586',
    maxReminders: 1,
  },
  {
    brand: 'boAt',
    displayName: 'boAt Lifestyle',
    tone: 'concise',
    allowedActions: ['reattempt', 'address_update', 'prepaid', 'rto'],
    languages: ['en', 'hinglish', 'hi', 'ta'],
    supportPhone: '1800-120-2628',
    maxReminders: 1,
  },
  {
    brand: 'Sugar Cosmetics',
    displayName: 'SUGAR Cosmetics',
    tone: 'warm',
    allowedActions: ['reattempt', 'address_update', 'prepaid', 'rto'],
    languages: ['en', 'hinglish', 'hi', 'ta'],
    supportPhone: '1800-209-9933',
    maxReminders: 1,
  },
  {
    brand: 'Mamaearth',
    displayName: 'Mamaearth',
    tone: 'warm',
    allowedActions: ['reattempt', 'address_update', 'prepaid', 'rto'],
    languages: ['en', 'hinglish', 'hi', 'ta'],
    supportPhone: '1800-123-6262',
    maxReminders: 1,
  },
  {
    brand: 'Bewakoof',
    displayName: 'Bewakoof',
    tone: 'concise',
    allowedActions: ['reattempt', 'address_update', 'prepaid', 'rto'],
    languages: ['en', 'hinglish', 'hi', 'ta'],
    supportPhone: '1800-102-2030',
    maxReminders: 1,
  },
  {
    brand: 'Lenskart Lite',
    displayName: 'Lenskart Lite',
    tone: 'formal',
    allowedActions: ['reattempt', 'address_update', 'prepaid', 'rto'],
    languages: ['en', 'hinglish', 'hi', 'ta'],
    supportPhone: '1800-111-111',
    maxReminders: 1,
  },
  {
    brand: 'Bombay Shaving Co',
    displayName: 'Bombay Shaving Company',
    tone: 'formal',
    allowedActions: ['reattempt', 'address_update', 'prepaid', 'rto'],
    languages: ['en', 'hinglish', 'hi', 'ta'],
    supportPhone: '1800-212-1686',
    maxReminders: 1,
  },
  {
    brand: 'Snitch',
    displayName: 'Snitch',
    tone: 'concise',
    allowedActions: ['reattempt', 'address_update', 'prepaid', 'rto'],
    languages: ['en', 'hinglish', 'hi', 'ta'],
    supportPhone: '1800-309-4400',
    maxReminders: 1,
  },
  {
    brand: 'The Souled Store',
    displayName: 'The Souled Store',
    tone: 'warm',
    allowedActions: ['reattempt', 'address_update', 'prepaid', 'rto'],
    languages: ['en', 'hinglish', 'hi', 'ta'],
    supportPhone: '1800-209-1212',
    maxReminders: 1,
  },
];

interface RuntimeState {
  conversations: Record<string, Conversation>;
  brands: Record<string, BrandConfig>;
  idempotency: Record<string, IdempotencyRecord>;
  tmsLogs: TmsRequestLog[];
  evalReports: EvalRunReport[];
  duplicateWritesPrevented: number;
  guardrailInterceptions: number;
}

const state: RuntimeState = {
  conversations: {},
  brands: Object.fromEntries(DEFAULT_BRANDS.map((b) => [b.brand, b])),
  idempotency: {},
  tmsLogs: [],
  evalReports: [],
  duplicateWritesPrevented: 0,
  guardrailInterceptions: 0,
};

// Keep eval-provided tenant API keys strictly in memory only — never persist to disk or expose in API responses
const inMemoryConversationKeys = new Map<string, string>();
let activeConsoleTmsKey = process.env.TMS_API_KEY || '';
let activeConsoleTenantId = '';

export function setActiveConsoleTmsKey(key: string, tenantId = ''): void {
  activeConsoleTmsKey = (key || '').trim();
  activeConsoleTenantId = tenantId;
}

export function getActiveConsoleTmsKey(): string {
  return activeConsoleTmsKey;
}

export function getActiveConsoleTenantId(): string {
  return activeConsoleTenantId;
}

export function bindConversationTmsKey(conversationId: string, apiKey: string): void {
  inMemoryConversationKeys.set(conversationId, apiKey);
}

export function getConversationTmsKey(conversationId: string): string | undefined {
  return inMemoryConversationKeys.get(conversationId) || activeConsoleTmsKey || undefined;
}

export function loadStore(): void {
  try {
    if (!fs.existsSync(STORE_PATH)) return;
    const raw = fs.readFileSync(STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as Partial<RuntimeState>;
    if (parsed.conversations) state.conversations = parsed.conversations;
    if (parsed.brands) {
      for (const b of DEFAULT_BRANDS) {
        if (!parsed.brands[b.brand]) parsed.brands[b.brand] = b;
      }
      state.brands = parsed.brands;
    }
    if (parsed.idempotency) state.idempotency = parsed.idempotency;
    if (parsed.tmsLogs) state.tmsLogs = parsed.tmsLogs.slice(-200);
    if (parsed.evalReports) state.evalReports = parsed.evalReports.slice(-10);
    if (typeof parsed.duplicateWritesPrevented === 'number') {
      state.duplicateWritesPrevented = parsed.duplicateWritesPrevented;
    }
    if (typeof parsed.guardrailInterceptions === 'number') {
      state.guardrailInterceptions = parsed.guardrailInterceptions;
    }
  } catch (err) {
    console.error('[store] Failed to load persisted store, starting fresh:', err);
  }
}

let persistTimer: NodeJS.Timeout | null = null;
export function persistStoreSoon(): void {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    try {
      fs.mkdirSync(STORE_DIR, { recursive: true });
      const tmp = `${STORE_PATH}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state, null, 0), 'utf8');
      fs.renameSync(tmp, STORE_PATH);
    } catch (err) {
      console.error('[store] Persist error:', err);
    }
  }, 120);
}

export function listConversations(): Conversation[] {
  return Object.values(state.conversations).sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt)
  );
}

export function getConversation(id: string): Conversation | undefined {
  return state.conversations[id];
}

export function getConversationByAwb(awb: string): Conversation | undefined {
  return Object.values(state.conversations).find((c) => c.awb === awb && c.source !== 'eval');
}

export function upsertConversation(conv: Conversation): Conversation {
  conv.updatedAt = new Date().toISOString();
  state.conversations[conv.id] = conv;
  persistStoreSoon();
  return conv;
}

export function getBrandConfig(brand: string): BrandConfig {
  const existing = state.brands[brand];
  if (existing) return existing;
  return {
    brand,
    displayName: brand,
    tone: 'warm',
    allowedActions: ['reattempt', 'address_update', 'prepaid', 'rto'],
    languages: ['en', 'hinglish', 'hi', 'ta'],
    supportPhone: '1800-102-3355',
    maxReminders: 1,
  };
}

export function listBrandConfigs(): BrandConfig[] {
  return Object.values(state.brands).sort((a, b) => a.brand.localeCompare(b.brand));
}

export function updateBrandConfig(brand: string, patch: Partial<BrandConfig>): BrandConfig {
  const cur = getBrandConfig(brand);
  const updated: BrandConfig = {
    ...cur,
    ...patch,
    brand: cur.brand,
  };
  state.brands[cur.brand] = updated;
  persistStoreSoon();
  return updated;
}

export function getIdempotencyRecord(key: string): IdempotencyRecord | undefined {
  return state.idempotency[key];
}

export function saveIdempotencyRecord(rec: IdempotencyRecord): void {
  state.idempotency[rec.key] = rec;
  persistStoreSoon();
}

export function listIdempotencyRecords(): IdempotencyRecord[] {
  return Object.values(state.idempotency).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function incrementDuplicateWritesPrevented(): void {
  state.duplicateWritesPrevented++;
  persistStoreSoon();
}

export function incrementGuardrailInterceptions(): void {
  state.guardrailInterceptions++;
  persistStoreSoon();
}

export function addTmsLog(entry: TmsRequestLog): void {
  state.tmsLogs.unshift(entry);
  if (state.tmsLogs.length > 200) state.tmsLogs.length = 200;
  persistStoreSoon();
}

export function listTmsLogs(limit = 60): TmsRequestLog[] {
  return state.tmsLogs.slice(0, limit);
}

export function saveEvalReport(report: EvalRunReport): void {
  const idx = state.evalReports.findIndex((r) => r.id === report.id);
  if (idx >= 0) {
    state.evalReports[idx] = report;
  } else {
    state.evalReports.unshift(report);
  }
  if (state.evalReports.length > 10) state.evalReports.length = 10;
  persistStoreSoon();
}

export function listEvalReports(): EvalRunReport[] {
  return state.evalReports;
}

export function getEvalReport(id: string): EvalRunReport | undefined {
  return state.evalReports.find((r) => r.id === id);
}

export function computeMetrics(): OpsMetrics {
  const convs = Object.values(state.conversations);
  let contacted = 0;
  let replied = 0;
  let resolved = 0;
  let rescued = 0;
  let rtoConfirmed = 0;
  let optedOut = 0;
  let needsOps = 0;
  let closedPolite = 0;
  let active = 0;
  let totalLlmCostInr = 0;
  const resolveDurationsMin: number[] = [];

  for (const c of convs) {
    if (c.messages.some((m) => m.sender === 'agent' || m.sender === 'ops')) contacted++;
    if (c.messages.some((m) => m.sender === 'customer')) replied++;
    totalLlmCostInr += c.usage?.costInr || 0;

    if (c.status === 'rescued') {
      rescued++;
      resolved++;
    } else if (c.status === 'rto_confirmed') {
      rtoConfirmed++;
      resolved++;
    } else if (c.status === 'opted_out') {
      optedOut++;
      resolved++;
    } else if (c.status === 'closed_polite') {
      closedPolite++;
      resolved++;
    } else if (c.status === 'needs_ops') {
      needsOps++;
    } else {
      active++;
    }

    if (c.resolvedAt && c.createdAt) {
      const diffMin = (Date.parse(c.resolvedAt) - Date.parse(c.createdAt)) / 60000;
      if (Number.isFinite(diffMin) && diffMin >= 0) resolveDurationsMin.push(diffMin);
    }
  }

  resolveDurationsMin.sort((a, b) => a - b);
  let medianTimeToResolveMin: number | null = null;
  if (resolveDurationsMin.length > 0) {
    const mid = Math.floor(resolveDurationsMin.length / 2);
    medianTimeToResolveMin =
      resolveDurationsMin.length % 2 === 0
        ? (resolveDurationsMin[mid - 1] + resolveDurationsMin[mid]) / 2
        : resolveDurationsMin[mid];
    medianTimeToResolveMin = Number(medianTimeToResolveMin.toFixed(1));
  }

  const denominator = rescued + rtoConfirmed;
  const rescuedRatePct =
    denominator > 0
      ? Number(((rescued / denominator) * 100).toFixed(1))
      : contacted > 0
        ? Number(((rescued / contacted) * 100).toFixed(1))
        : 0;

  return {
    totalConversations: convs.length,
    contacted,
    replied,
    resolved,
    rescued,
    rtoConfirmed,
    optedOut,
    needsOps,
    closedPolite,
    active,
    rescuedRatePct,
    rtoSavingsInrLow: rescued * 150,
    rtoSavingsInrHigh: rescued * 200,
    medianTimeToResolveMin,
    totalLlmCostInr: Number(totalLlmCostInr.toFixed(4)),
    avgCostPerRescuedInr: rescued > 0 ? Number((totalLlmCostInr / rescued).toFixed(4)) : 0,
    guardrailInterceptions: state.guardrailInterceptions,
    duplicateWritesPrevented: state.duplicateWritesPrevented,
  };
}

let cachedPilotStats: {
  ndrTotal: number;
  byReason: Record<string, number>;
  byBrand: Record<string, number>;
  byLanguage: Record<string, number>;
  sampleConversationsTotal: number;
  sampleByAction: Record<string, number>;
  sampleByLanguage: Record<string, number>;
} | null = null;

export function getPilotDatasetStats() {
  if (cachedPilotStats) return cachedPilotStats;
  const ndrPath = path.join(STORE_DIR, 'pilot_pack', 'ndr_events.jsonl');
  const samplePath = path.join(STORE_DIR, 'pilot_pack', 'sample_conversations.jsonl');
  const byReason: Record<string, number> = {};
  const byBrand: Record<string, number> = {};
  const byLanguage: Record<string, number> = {};
  const sampleByAction: Record<string, number> = {};
  const sampleByLanguage: Record<string, number> = {};
  let ndrTotal = 0;
  let sampleConversationsTotal = 0;

  if (fs.existsSync(ndrPath)) {
    const lines = fs.readFileSync(ndrPath, 'utf8').trim().split('\n');
    ndrTotal = lines.length;
    for (const line of lines) {
      const e = JSON.parse(line);
      byReason[e.reason_code] = (byReason[e.reason_code] || 0) + 1;
      byBrand[e.brand] = (byBrand[e.brand] || 0) + 1;
      const lang = e.customer?.preferred_language || 'unspecified';
      byLanguage[lang] = (byLanguage[lang] || 0) + 1;
    }
  }
  if (fs.existsSync(samplePath)) {
    const lines = fs.readFileSync(samplePath, 'utf8').trim().split('\n');
    sampleConversationsTotal = lines.length;
    for (const line of lines) {
      const s = JSON.parse(line);
      const a = s.gold?.action || 'unknown';
      sampleByAction[a] = (sampleByAction[a] || 0) + 1;
      sampleByLanguage[s.language] = (sampleByLanguage[s.language] || 0) + 1;
    }
  }
  cachedPilotStats = {
    ndrTotal,
    byReason,
    byBrand,
    byLanguage,
    sampleConversationsTotal,
    sampleByAction,
    sampleByLanguage,
  };
  return cachedPilotStats;
}
