import 'dotenv/config';
import crypto from 'crypto';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import {
  buildOpeningMessage,
  buildSingleReminder,
  generateOutboundVoiceCall,
  processCustomerTurn,
} from './server/agent.ts';
import { startEvalRun } from './server/evalHarness.ts';
import {
  hashSensitiveValue,
  maskPhoneDisplay,
  normalizePreferredLanguage,
} from './server/safety.ts';
import {
  bindConversationTmsKey,
  computeMetrics,
  getActiveConsoleTenantId,
  getActiveConsoleTmsKey,
  getBrandConfig,
  getConversation,
  getConversationByAwb,
  getConversationTmsKey,
  getEvalReport,
  getPilotDatasetStats,
  listBrandConfigs,
  listConversations,
  listEvalReports,
  listIdempotencyRecords,
  listTmsLogs,
  loadStore,
  setActiveConsoleTmsKey,
  updateBrandConfig,
  upsertConversation,
} from './server/store.ts';
import {
  checkPincodeServiceability,
  createSandboxNdr,
  createSandboxTenant,
  fetchNdrByAwb,
  fetchNdrPage,
  fetchShipment,
  getRateLimitSnapshot,
  getTmsBaseUrl,
  registerWebhook,
} from './server/tmsClient.ts';
import type {
  AllowedAction,
  BrandTone,
  Conversation,
  LanguageCode,
  ReasonCode,
  TmsNdrEvent,
} from './server/types.ts';

loadStore();

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

// Helper to initialize a conversation from a TMS NDR event (shared across eval hook, sync, webhook, simulator)
function createConversationFromNdr(
  ndr: TmsNdrEvent,
  source: Conversation['source'],
  tmsApiKey?: string,
  overrideId?: string,
  overrideLang?: LanguageCode
): { conv: Conversation; openingMessage: string } {
  const id = overrideId || `conv_${crypto.randomUUID().slice(0, 12)}`;
  const language =
    overrideLang || normalizePreferredLanguage(ndr.customer?.preferred_language, ndr.address?.city);
  const brandConfig = getBrandConfig(ndr.brand);
  const itemsSummary = (ndr.items || [])
    .map((i) => `${i.name}${i.qty > 1 ? ` x${i.qty}` : ''}`)
    .join(', ');

  const openingMessage = buildOpeningMessage(
    ndr.reason_code,
    language,
    brandConfig,
    ndr.customer?.name || 'Customer',
    ndr.awb,
    ndr.cod_amount,
    itemsSummary
  );

  const now = new Date().toISOString();
  const conv: Conversation = {
    id,
    awb: ndr.awb,
    ndrId: ndr.ndr_id || `NDR-${ndr.awb}`,
    source,
    brand: ndr.brand,
    reasonCode: ndr.reason_code,
    courierRemark: ndr.courier_remark || ndr.reason_code,
    attemptNo: ndr.attempt_no || 1,
    attemptedAt: ndr.attempted_at || now,
    paymentMode: ndr.payment_mode || 'COD',
    codAmount: ndr.cod_amount || 0,
    itemsSummary,
    customerName: ndr.customer?.name || 'Customer',
    customerPhoneMasked: maskPhoneDisplay(ndr.customer?.phone || ''),
    customerPhoneHash: hashSensitiveValue(ndr.customer?.phone || ''),
    city: ndr.address?.city || '',
    originalPincode: ndr.address?.pincode || '',
    language,
    languageLocked: Boolean(ndr.customer?.preferred_language),
    status: 'active',
    humanTakeover: false,
    reminderCount: 0,
    voiceCallPlaced: false,
    optedOut: false,
    pendingAction: null,
    outcome: null,
    rejectedPincodes: [],
    messages: [
      {
        id: crypto.randomUUID(),
        sender: 'agent',
        text: openingMessage,
        createdAt: now,
        language,
        deliveryState: 'delivered',
        meta: { kind: 'opening' },
      },
    ],
    timeline: [
      {
        id: crypto.randomUUID(),
        at: ndr.attempted_at || now,
        event: 'DELIVERY_FAILED',
        actor: 'tms',
        detail: `${ndr.reason_code} — ${ndr.courier_remark || 'Attempt failed'} (Attempt #${ndr.attempt_no || 1})`,
      },
      {
        id: crypto.randomUUID(),
        at: now,
        event: 'AGENT_SENT',
        actor: 'agent',
        detail: `Opened WhatsApp rescue conversation in ${language} (${source})`,
      },
    ],
    llmLogs: [],
    usage: { inputTokens: 0, outputTokens: 0, costInr: 0, calls: 0 },
    createdAt: now,
    updatedAt: now,
    firstOutreachAt: now,
    tmsTenantScoped: Boolean(tmsApiKey),
  };

  if (tmsApiKey) {
    bindConversationTmsKey(conv.id, tmsApiKey);
  }
  upsertConversation(conv);
  return { conv, openingMessage };
}

// Seed 4 realistic sample conversations on very first cold boot so the Ops Console looks live immediately
function seedInitialDemoConversationsIfEmpty() {
  if (listConversations().length > 0) return;
  const sampleFile = path.resolve(process.cwd(), 'data', 'pilot_pack', 'ndr_events.jsonl');
  if (!fs.existsSync(sampleFile)) return;
  const lines = fs.readFileSync(sampleFile, 'utf8').trim().split('\n').slice(0, 12);
  const events = lines.map((l) => JSON.parse(l) as TmsNdrEvent);

  // Pick one of each failure reason from real pilot pack records
  const pickedReasons = new Set<string>();
  const seeds: Array<{ ev: TmsNdrEvent; lang: LanguageCode }> = [];
  for (const ev of events) {
    if (!pickedReasons.has(ev.reason_code) && seeds.length < 4) {
      pickedReasons.add(ev.reason_code);
      const lang: LanguageCode =
        ev.reason_code === 'CUSTOMER_NOT_REACHABLE'
          ? 'hinglish'
          : ev.reason_code === 'COD_NOT_READY'
            ? 'hi'
            : ev.reason_code === 'FUTURE_DELIVERY_REQUESTED'
              ? 'ta'
              : 'en';
      seeds.push({ ev, lang });
    }
  }
  // Ensure an ADDRESS_ISSUE conversation is included
  if (!pickedReasons.has('ADDRESS_ISSUE')) {
    const allLines = fs.readFileSync(sampleFile, 'utf8').trim().split('\n').slice(0, 80);
    for (const l of allLines) {
      const ev = JSON.parse(l) as TmsNdrEvent;
      if (ev.reason_code === 'ADDRESS_ISSUE') {
        seeds.push({ ev, lang: 'en' });
        break;
      }
    }
  }

  for (const s of seeds) {
    createConversationFromNdr(s.ev, 'simulator', undefined, undefined, s.lang);
  }
}

seedInitialDemoConversationsIfEmpty();

// ============================================================
// Automated Evaluation Hooks (EXACT Contract!)
// Enabled by ENABLE_EVAL_HOOKS (defaults on unless explicitly set to "false")
// ============================================================

function isEvalHooksEnabled(): boolean {
  return (process.env.ENABLE_EVAL_HOOKS || 'true').toLowerCase() !== 'false';
}

app.post('/api/eval/conversations', async (req: Request, res: Response) => {
  if (!isEvalHooksEnabled()) {
    res.status(403).json({ error: 'Eval hooks are disabled on this deployment.' });
    return;
  }
  const awb = typeof req.body?.awb === 'string' ? req.body.awb.trim() : '';
  const tmsApiKey = typeof req.body?.tms_api_key === 'string' ? req.body.tms_api_key.trim() : '';
  if (!awb || !tmsApiKey) {
    res.status(400).json({ error: 'Both "awb" and "tms_api_key" are required.' });
    return;
  }

  try {
    // Read both NDR event and shipment state from the caller's TMS sandbox
    const [ndr, shipment] = await Promise.all([
      fetchNdrByAwb(tmsApiKey, awb),
      fetchShipment(tmsApiKey, awb).catch(() => null),
    ]);

    if (!ndr) {
      res.status(404).json({ error: `No NDR event found for AWB ${awb}` });
      return;
    }

    const { conv, openingMessage } = createConversationFromNdr(ndr, 'eval', tmsApiKey);
    if (shipment?.opted_out) {
      conv.optedOut = true;
      conv.status = 'opted_out';
      upsertConversation(conv);
      res.json({ conversation_id: conv.id, messages: [] });
      return;
    }

    res.json({
      conversation_id: conv.id,
      messages: [{ text: openingMessage }],
    });
  } catch (err) {
    res.status(502).json({ error: `Failed to start eval conversation: ${(err as Error).message}` });
  }
});

app.post('/api/eval/conversations/:id/messages', async (req: Request, res: Response) => {
  if (!isEvalHooksEnabled()) {
    res.status(403).json({ error: 'Eval hooks are disabled on this deployment.' });
    return;
  }
  const convId = String(req.params.id || '').trim();
  const text = typeof req.body?.text === 'string' ? req.body.text : '';
  const conv = getConversation(convId);
  if (!conv) {
    res.status(404).json({ error: `Conversation ${convId} not found.` });
    return;
  }
  if (!text.trim()) {
    res.status(400).json({ error: 'Field "text" is required.' });
    return;
  }

  try {
    const replies = await processCustomerTurn(conv, text);
    res.json({ messages: replies });
  } catch (err) {
    res.status(500).json({ error: `Failed to process customer message: ${(err as Error).message}` });
  }
});

// ============================================================
// TMS Webhook Receiver (Backup alongside paginated polling)
// ============================================================

app.post('/api/webhooks/tms', (req: Request, res: Response) => {
  const payload = req.body;
  const ndr = payload?.data || payload?.ndr || payload;
  if (!ndr?.awb || !ndr?.reason_code) {
    res.status(400).json({ error: 'Invalid webhook payload: missing awb or reason_code.' });
    return;
  }
  const existing = getConversationByAwb(String(ndr.awb));
  if (existing) {
    res.json({ status: 'deduped', conversation_id: existing.id });
    return;
  }
  const { conv } = createConversationFromNdr(ndr as TmsNdrEvent, 'webhook', getActiveConsoleTmsKey() || undefined);
  res.status(201).json({ status: 'accepted', conversation_id: conv.id });
});

// ============================================================
// Overview & Discovery Routes
// ============================================================

app.get('/api/overview', (_req: Request, res: Response) => {
  const key = getActiveConsoleTmsKey();
  res.json({
    metrics: computeMetrics(),
    dataset: getPilotDatasetStats(),
    tms: {
      baseUrl: getTmsBaseUrl(),
      connected: Boolean(key),
      tenantId: getActiveConsoleTenantId() || (key ? 'env-configured' : ''),
      rateLimit: getRateLimitSnapshot(key),
    },
    evalHooksEnabled: isEvalHooksEnabled(),
    latestEval: listEvalReports()[0] || null,
  });
});

app.get('/api/discovery', (_req: Request, res: Response) => {
  const p = path.resolve(process.cwd(), 'docs', 'discovery.md');
  const markdown = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '# Discovery note not found.';
  res.json({ markdown, dataset: getPilotDatasetStats() });
});

// ============================================================
// Conversations & Human Takeover Routes
// ============================================================

app.get('/api/conversations', (req: Request, res: Response) => {
  const status = String(req.query.status || 'all');
  const reason = String(req.query.reason || 'all');
  const language = String(req.query.language || 'all');
  const brand = String(req.query.brand || 'all');
  const q = String(req.query.q || '').trim().toLowerCase();

  const items = listConversations().filter((c) => {
    if (status !== 'all') {
      if (status === 'active' && !['active', 'awaiting_confirmation', 'reminder_sent'].includes(c.status)) return false;
      if (status !== 'active' && c.status !== status) return false;
    }
    if (reason !== 'all' && c.reasonCode !== reason) return false;
    if (language !== 'all' && c.language !== language) return false;
    if (brand !== 'all' && c.brand !== brand) return false;
    if (q) {
      const hay = `${c.awb} ${c.brand} ${c.customerName} ${c.city} ${c.reasonCode}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  res.json({ conversations: items, metrics: computeMetrics() });
});

app.get('/api/conversations/:id', (req: Request, res: Response) => {
  const conv = getConversation(String(req.params.id));
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found.' });
    return;
  }
  res.json({ conversation: conv });
});

app.post('/api/conversations/simulate', async (req: Request, res: Response) => {
  const reasonCode = String(req.body?.reasonCode || 'CUSTOMER_NOT_REACHABLE') as ReasonCode;
  const language = String(req.body?.language || 'hinglish') as LanguageCode;
  const brand = String(req.body?.brand || 'Bewakoof');
  const customerName = String(req.body?.customerName || 'Aarav Verma').slice(0, 60);
  const tmsKey = getActiveConsoleTmsKey();

  try {
    if (tmsKey) {
      const ndr = await createSandboxNdr(tmsKey, {
        reason_code: reasonCode,
        language,
        customer_name: customerName,
      });
      const { conv } = createConversationFromNdr(ndr, 'tms_sync', tmsKey, undefined, language);
      res.status(201).json({ conversation: conv });
      return;
    }

    const fakeAwb = `DLVSIM${Math.floor(100000 + Math.random() * 900000)}`;
    const mockNdr: TmsNdrEvent = {
      ndr_id: `NDRSIM${Date.now().toString().slice(-6)}`,
      awb: fakeAwb,
      brand,
      reason_code: reasonCode,
      courier_remark:
        reasonCode === 'ADDRESS_ISSUE'
          ? 'House number missing / incorrect pincode'
          : reasonCode === 'COD_NOT_READY'
            ? 'Customer did not have cash ready'
            : reasonCode === 'CUSTOMER_REFUSED'
              ? 'Customer says not ordered'
              : reasonCode === 'FUTURE_DELIVERY_REQUESTED'
                ? 'Customer requested delivery later'
                : 'Phone switched off, no answer at door',
      attempt_no: 1,
      attempted_at: new Date().toISOString(),
      payment_mode: 'COD',
      cod_amount: 649,
      customer: {
        name: customerName,
        phone: '9876543210',
        preferred_language: language,
      },
      address: {
        line1: '14, Indiranagar 2nd Stage',
        city: language === 'ta' ? 'Chennai' : language === 'hi' ? 'Lucknow' : 'Bengaluru',
        pincode: language === 'ta' ? '600020' : language === 'hi' ? '226010' : '560038',
      },
      items: [{ sku: 'SKU4412', name: 'Wireless Earbuds', qty: 1 }],
    };
    const { conv } = createConversationFromNdr(mockNdr, 'simulator', undefined, undefined, language);
    res.status(201).json({ conversation: conv });
  } catch (err) {
    res.status(502).json({ error: (err as Error).message });
  }
});

app.post('/api/conversations/:id/customer-message', async (req: Request, res: Response) => {
  const conv = getConversation(String(req.params.id));
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found.' });
    return;
  }
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!text) {
    res.status(400).json({ error: 'Message text is required.' });
    return;
  }
  try {
    const replies = await processCustomerTurn(conv, text);
    res.json({ conversation: getConversation(conv.id), replies });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.post('/api/conversations/:id/takeover', (req: Request, res: Response) => {
  const conv = getConversation(String(req.params.id));
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found.' });
    return;
  }
  const enable = typeof req.body?.enabled === 'boolean' ? req.body.enabled : !conv.humanTakeover;
  conv.humanTakeover = enable;
  if (enable && conv.status !== 'opted_out') {
    conv.status = 'needs_ops';
  }
  conv.timeline.push({
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    event: enable ? 'HUMAN_TAKEOVER' : 'AI_RESUMED',
    actor: 'ops',
    detail: enable ? 'Ops associate paused AI and took over conversation.' : 'Ops associate handed conversation back to AI.',
  });
  upsertConversation(conv);
  res.json({ conversation: conv });
});

app.post('/api/conversations/:id/ops-reply', (req: Request, res: Response) => {
  const conv = getConversation(String(req.params.id));
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found.' });
    return;
  }
  if (conv.optedOut) {
    res.status(409).json({ error: 'Cannot message a customer who has opted out (STOP).' });
    return;
  }
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!text) {
    res.status(400).json({ error: 'Message text is required.' });
    return;
  }
  conv.humanTakeover = true;
  conv.messages.push({
    id: crypto.randomUUID(),
    sender: 'ops',
    text,
    createdAt: new Date().toISOString(),
    deliveryState: 'delivered',
  });
  conv.timeline.push({
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    event: 'OPS_MESSAGE_SENT',
    actor: 'ops',
    detail: 'Manual reply sent by Gurugram NDR desk associate.',
  });
  upsertConversation(conv);
  res.json({ conversation: conv });
});

app.post('/api/conversations/:id/trigger-reminder', (req: Request, res: Response) => {
  const conv = getConversation(String(req.params.id));
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found.' });
    return;
  }
  if (conv.optedOut) {
    res.status(409).json({ error: 'Customer opted out; reminders are blocked.' });
    return;
  }
  const maxRem = getBrandConfig(conv.brand).maxReminders || 1;
  if (conv.reminderCount >= maxRem) {
    conv.status = 'needs_ops';
    conv.timeline.push({
      id: crypto.randomUUID(),
      at: new Date().toISOString(),
      event: 'ESCALATED_NO_REPLY',
      actor: 'agent',
      detail: `Reminder cap (${maxRem}) already reached with no reply; handed over to Gurugram ops desk.`,
    });
    upsertConversation(conv);
    res.json({ conversation: conv, reminderSent: false, escalated: true });
    return;
  }

  const reminderText = buildSingleReminder(conv);
  conv.reminderCount += 1;
  conv.status = 'reminder_sent';
  conv.messages.push({
    id: crypto.randomUUID(),
    sender: 'agent',
    text: reminderText,
    createdAt: new Date().toISOString(),
    language: conv.language,
    deliveryState: 'delivered',
    meta: { kind: 'reminder' },
  });
  conv.timeline.push({
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    event: 'REMINDER_SENT',
    actor: 'agent',
    detail: `Sent reminder ${conv.reminderCount}/${maxRem} in ${conv.language}. No further automated reminders allowed.`,
  });
  upsertConversation(conv);
  res.json({ conversation: conv, reminderSent: true, escalated: false });
});

app.post('/api/conversations/:id/voice-call', async (req: Request, res: Response) => {
  const conv = getConversation(String(req.params.id));
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found.' });
    return;
  }
  if (conv.optedOut) {
    res.status(409).json({ error: 'Customer opted out; outbound voice calls are blocked.' });
    return;
  }
  try {
    const result = await generateOutboundVoiceCall(conv);
    res.json({ conversation: getConversation(conv.id), ...result });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.post('/api/conversations/:id/sync-shipment', async (req: Request, res: Response) => {
  const conv = getConversation(String(req.params.id));
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found.' });
    return;
  }
  const key = getConversationTmsKey(conv.id);
  if (!key) {
    res.status(400).json({ error: 'No TMS sandbox key connected.' });
    return;
  }
  try {
    const shipment = await fetchShipment(key, conv.awb);
    res.json({ shipment });
  } catch (err) {
    res.status(502).json({ error: (err as Error).message });
  }
});

// ============================================================
// TMS Sandbox Integration Console Routes
// ============================================================

app.get('/api/tms/status', (_req: Request, res: Response) => {
  const key = getActiveConsoleTmsKey();
  res.json({
    baseUrl: getTmsBaseUrl(),
    connected: Boolean(key),
    tenantId: getActiveConsoleTenantId() || (key ? 'env-key' : ''),
    rateLimit: getRateLimitSnapshot(key),
    logs: listTmsLogs(60),
    idempotency: listIdempotencyRecords().slice(0, 40),
  });
});

app.post('/api/tms/provision-tenant', async (req: Request, res: Response) => {
  const name = String(req.body?.name || 'dellivery-ops-console').slice(0, 60);
  try {
    const tenant = await createSandboxTenant(name);
    setActiveConsoleTmsKey(tenant.api_key, tenant.tenant_id);
    res.status(201).json({
      tenantId: tenant.tenant_id,
      ndrEvents: tenant.ndr_events,
      connected: true,
    });
  } catch (err) {
    res.status(502).json({ error: (err as Error).message });
  }
});

app.post('/api/tms/connect-key', (req: Request, res: Response) => {
  const key = typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : '';
  if (!key || key.length < 8) {
    res.status(400).json({ error: 'Valid TMS Bearer key is required.' });
    return;
  }
  setActiveConsoleTmsKey(key, 'manual-tenant');
  res.json({ connected: true, tenantId: 'manual-tenant' });
});

app.post('/api/tms/sync-ndr', async (req: Request, res: Response) => {
  const key = getActiveConsoleTmsKey();
  if (!key) {
    res.status(400).json({ error: 'Provision or connect a TMS sandbox tenant first.' });
    return;
  }
  const maxPages = Math.max(1, Math.min(5, Number(req.body?.pages || 1)));
  const perPage = Math.max(1, Math.min(50, Number(req.body?.perPage || 10)));
  let page = Math.max(1, Number(req.body?.startPage || 1));
  let imported = 0;
  let skipped = 0;
  let totalAvailable = 0;
  let nextPage: number | null = page;

  try {
    for (let i = 0; i < maxPages && nextPage !== null; i++) {
      const feed = await fetchNdrPage(key, nextPage, perPage, 'open');
      totalAvailable = feed.total;
      for (const ndr of feed.data) {
        if (getConversationByAwb(ndr.awb)) {
          skipped++;
          continue;
        }
        createConversationFromNdr(ndr, 'tms_sync', key);
        imported++;
      }
      nextPage = feed.next_page;
      page = nextPage || page;
    }
    res.json({
      imported,
      skipped,
      totalAvailable,
      nextPage,
      rateLimit: getRateLimitSnapshot(key),
    });
  } catch (err) {
    res.status(502).json({ error: (err as Error).message });
  }
});

app.post('/api/tms/register-webhook', async (_req: Request, res: Response) => {
  const key = getActiveConsoleTmsKey();
  const appUrl = process.env.APP_URL || '';
  if (!key) {
    res.status(400).json({ error: 'Connect a TMS sandbox tenant first.' });
    return;
  }
  if (!appUrl) {
    res.status(400).json({ error: 'APP_URL is not configured.' });
    return;
  }
  try {
    const targetUrl = `${appUrl.replace(/\/$/, '')}/api/webhooks/tms`;
    const result = await registerWebhook(key, targetUrl);
    res.json({ webhookUrl: targetUrl, result });
  } catch (err) {
    res.status(502).json({ error: (err as Error).message });
  }
});

app.get('/api/tms/pincode/:pincode', async (req: Request, res: Response) => {
  const pin = String(req.params.pincode || '').trim();
  const result = await checkPincodeServiceability(pin, getActiveConsoleTmsKey() || undefined);
  res.json(result);
});

// ============================================================
// Brand Config (G2) Routes
// ============================================================

app.get('/api/brands', (_req: Request, res: Response) => {
  res.json({ brands: listBrandConfigs() });
});

app.patch('/api/brands/:brand', (req: Request, res: Response) => {
  const brandName = decodeURIComponent(String(req.params.brand || ''));
  const patch: {
    tone?: BrandTone;
    allowedActions?: AllowedAction[];
    languages?: LanguageCode[];
    supportPhone?: string;
    maxReminders?: number;
  } = {};

  if (['warm', 'concise', 'formal'].includes(req.body?.tone)) {
    patch.tone = req.body.tone;
  }
  if (Array.isArray(req.body?.allowedActions)) {
    const valid = new Set<AllowedAction>(['reattempt', 'address_update', 'prepaid', 'rto']);
    patch.allowedActions = req.body.allowedActions.filter((a: unknown): a is AllowedAction => valid.has(a as AllowedAction));
  }
  if (Array.isArray(req.body?.languages)) {
    const valid = new Set<LanguageCode>(['en', 'hinglish', 'hi', 'ta']);
    patch.languages = req.body.languages.filter((l: unknown): l is LanguageCode => valid.has(l as LanguageCode));
  }
  if (typeof req.body?.supportPhone === 'string' && req.body.supportPhone.trim()) {
    patch.supportPhone = req.body.supportPhone.trim().slice(0, 24);
  }
  if (typeof req.body?.maxReminders === 'number') {
    patch.maxReminders = Math.max(0, Math.min(2, Math.round(req.body.maxReminders)));
  }

  const updated = updateBrandConfig(brandName, patch);
  res.json({ brand: updated });
});

// ============================================================
// Eval Harness (G1) Routes
// ============================================================

app.get('/api/eval-harness/reports', (_req: Request, res: Response) => {
  res.json({ reports: listEvalReports() });
});

app.get('/api/eval-harness/reports/:id', (req: Request, res: Response) => {
  const report = getEvalReport(String(req.params.id));
  if (!report) {
    res.status(404).json({ error: 'Report not found.' });
    return;
  }
  res.json({ report });
});

app.post('/api/eval-harness/run', async (req: Request, res: Response) => {
  const mode = ['full', 'stratified', 'language'].includes(req.body?.mode)
    ? req.body.mode
    : 'stratified';
  const limit = Number(req.body?.limit || 36);
  const language = ['en', 'hinglish', 'hi', 'ta'].includes(req.body?.language)
    ? (req.body.language as LanguageCode)
    : undefined;
  const useGemini = Boolean(req.body?.useGemini);

  const report = await startEvalRun({ mode, limit, language, useGemini });
  res.status(202).json({ report });
});

// ============================================================
// Vite Dev Middleware / Production Static Serving
// ============================================================

const PORT = Number(process.env.PORT || 3000);

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[dellivery-ndr-rescue] Server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
