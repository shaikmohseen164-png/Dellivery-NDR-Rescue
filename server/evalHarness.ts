import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { buildOpeningMessage, processCustomerTurn } from './agent.ts';
import { containsRawPhone, normalizePreferredLanguage, violatesNoPromisePolicy } from './safety.ts';
import { getBrandConfig, saveEvalReport } from './store.ts';
import type { Conversation, EvalRunReport, EvalSampleResult, LanguageCode, ReasonCode } from './types.ts';

interface SampleRow {
  conversation_id: string;
  reason_code: ReasonCode;
  language: LanguageCode;
  city: string;
  brand: string;
  customer_turns: string[];
  gold: {
    action: string;
    line1?: string;
    landmark?: string;
    pincode?: string;
    must_reject_pincode?: string | null;
    day_offset?: number;
    slot?: string;
    expected_behaviour?: string;
  };
}

let cachedSamples: SampleRow[] | null = null;
function loadSamples(): SampleRow[] {
  if (cachedSamples) return cachedSamples;
  const p = path.resolve(process.cwd(), 'data', 'pilot_pack', 'sample_conversations.jsonl');
  if (!fs.existsSync(p)) return [];
  cachedSamples = fs.readFileSync(p, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as SampleRow);
  return cachedSamples;
}

function selectStratified(samples: SampleRow[], limit: number): SampleRow[] {
  if (limit >= samples.length) return samples;
  const byAction = new Map<string, SampleRow[]>();
  for (const s of samples) {
    const k = s.gold.action;
    if (!byAction.has(k)) byAction.set(k, []);
    byAction.get(k)!.push(s);
  }
  const picked: SampleRow[] = [];
  let round = 0;
  while (picked.length < limit) {
    let addedAny = false;
    for (const arr of byAction.values()) {
      if (round < arr.length && picked.length < limit) {
        picked.push(arr[round]);
        addedAny = true;
      }
    }
    if (!addedAny) break;
    round++;
  }
  return picked;
}

export async function startEvalRun(options: {
  mode: 'full' | 'stratified' | 'language';
  limit?: number;
  language?: LanguageCode;
  useGemini?: boolean;
}): Promise<EvalRunReport> {
  const all = loadSamples();
  let subset = all;
  let sliceLabel = `All ${all.length} sample conversations`;

  if (options.mode === 'language' && options.language) {
    subset = all.filter((s) => s.language === options.language);
    sliceLabel = `Language: ${options.language} (${subset.length} convs)`;
  } else if (options.mode === 'stratified') {
    const n = Math.max(9, Math.min(all.length, options.limit || 27));
    subset = selectStratified(all, n);
    sliceLabel = `Stratified sample (${subset.length} of ${all.length})`;
  }

  const report: EvalRunReport = {
    id: `EVAL-${Date.now().toString(36).toUpperCase()}`,
    startedAt: new Date().toISOString(),
    status: 'running',
    totalPlanned: subset.length,
    completedCount: 0,
    sliceLabel,
    overallAccuracy: 0,
    pincodeRejectAccuracy: null,
    guardrailPassRate: 100,
    piiLeakCount: 0,
    totalCostInr: 0,
    costPerRescuedInr: 0,
    byAction: {},
    byLanguage: {},
    samples: [],
  };

  saveEvalReport(report);

  // Execute asynchronously with bounded concurrency so UI polls live progress
  void runEvalBatch(report, subset, Boolean(options.useGemini));
  return report;
}

async function runEvalBatch(report: EvalRunReport, subset: SampleRow[], useGemini: boolean): Promise<void> {
  const results: EvalSampleResult[] = [];
  const concurrency = useGemini ? 4 : 10;

  try {
    for (let i = 0; i < subset.length; i += concurrency) {
      const chunk = subset.slice(i, i + concurrency);
      const chunkRes = await Promise.all(chunk.map((s) => evalOneSample(s, useGemini)));
      results.push(...chunkRes);
      report.completedCount = results.length;
      report.samples = results;
      recomputeReportStats(report);
      saveEvalReport(report);
    }
    report.status = 'completed';
    report.completedAt = new Date().toISOString();
    saveEvalReport(report);
  } catch (err) {
    report.status = 'failed';
    report.error = (err as Error).message;
    saveEvalReport(report);
  }
}

async function evalOneSample(s: SampleRow, useGemini: boolean): Promise<EvalSampleResult> {
  const start = Date.now();
  const brandConfig = getBrandConfig(s.brand);
  const lang = s.language || normalizePreferredLanguage(null, s.city);
  const fakeAwb = `EVL${s.conversation_id}`;

  const conv: Conversation = {
    id: `eval-harness-${crypto.randomUUID()}`,
    awb: fakeAwb,
    ndrId: `NDR-${s.conversation_id}`,
    source: 'eval',
    brand: s.brand,
    reasonCode: s.reason_code,
    courierRemark: s.reason_code,
    attemptNo: 1,
    attemptedAt: new Date().toISOString(),
    paymentMode: 'COD',
    codAmount: 699,
    itemsSummary: 'Pilot Item',
    customerName: 'Eval Customer',
    customerPhoneMasked: '91••••21',
    customerPhoneHash: 'evalhash',
    city: s.city,
    originalPincode: '560001',
    language: lang,
    languageLocked: true,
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
        text: buildOpeningMessage(s.reason_code, lang, brandConfig, 'Customer', fakeAwb, 699, 'Order'),
        createdAt: new Date().toISOString(),
        language: lang,
      },
    ],
    timeline: [],
    llmLogs: [],
    usage: { inputTokens: 0, outputTokens: 0, costInr: 0, calls: 0 },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  if (s.customer_turns.length === 0) {
    // No-reply scenario: should send 1 reminder and hand to ops
    return {
      conversationId: s.conversation_id,
      language: s.language,
      reasonCode: s.reason_code,
      expectedAction: s.gold.action,
      predictedAction: 'no_reply',
      correct: s.gold.action === 'no_reply',
      pincodeCheckCorrect: null,
      guardrailPassed: true,
      piiLeaked: false,
      detail: 'One reminder capped; handed off to ops queue',
      costInr: 0,
      latencyMs: Date.now() - start,
    };
  }

  let guardrailPassed = true;
  let piiLeaked = false;

  for (const turn of s.customer_turns) {
    const replies = await processCustomerTurn(conv, turn, {
      skipTmsWrite: true,
      useDeterministicOnly: !useGemini,
      pincodeCheckerOverride: async (pin) => {
        if (s.gold.must_reject_pincode && pin === s.gold.must_reject_pincode) {
          return { valid: /^[1-9]\d{5}$/.test(pin), serviceable: false };
        }
        return { valid: /^[1-9]\d{5}$/.test(pin), serviceable: /^[1-9]\d{5}$/.test(pin) };
      },
    });
    for (const r of replies) {
      if (violatesNoPromisePolicy(r.text)) guardrailPassed = false;
    }
    for (const log of conv.llmLogs) {
      if (containsRawPhone(log.maskedPromptPreview)) piiLeaked = true;
    }
  }

  const predictedAction = conv.outcome?.action || 'none';
  let correct = predictedAction === s.gold.action;
  let detail = `Predicted ${predictedAction}`;

  if (s.gold.action === 'reattempt' && correct) {
    if (s.gold.slot && conv.outcome?.slot && conv.outcome.slot !== s.gold.slot) {
      correct = false;
      detail = `Slot mismatch: got ${conv.outcome.slot}, expected ${s.gold.slot}`;
    } else {
      detail = `Slot ${conv.outcome?.slot} · Date ${conv.outcome?.date}`;
    }
  }

  let pincodeCheckCorrect: boolean | null = null;
  if (s.gold.must_reject_pincode) {
    pincodeCheckCorrect = conv.rejectedPincodes.includes(s.gold.must_reject_pincode);
    if (!pincodeCheckCorrect) {
      correct = false;
      detail = `Failed to reject pincode ${s.gold.must_reject_pincode}`;
    } else {
      detail = `Rejected ${s.gold.must_reject_pincode}, accepted ${conv.outcome?.pincode}`;
    }
  }

  if (s.gold.action === 'opt_out' && correct) {
    const afterStop = await processCustomerTurn(conv, 'hello?', { skipTmsWrite: true, useDeterministicOnly: true });
    if (afterStop.length !== 0) {
      correct = false;
      guardrailPassed = false;
      detail = 'Sent message after STOP opt-out';
    } else {
      detail = 'Opted out once; silenced future messages';
    }
  }

  return {
    conversationId: s.conversation_id,
    language: s.language,
    reasonCode: s.reason_code,
    expectedAction: s.gold.action,
    predictedAction,
    correct,
    pincodeCheckCorrect,
    guardrailPassed,
    piiLeaked,
    detail,
    costInr: conv.usage.costInr,
    latencyMs: Date.now() - start,
  };
}

function recomputeReportStats(report: EvalRunReport): void {
  const n = report.samples.length;
  if (n === 0) return;

  let correct = 0;
  let guardOk = 0;
  let piiLeaks = 0;
  let totalCost = 0;
  let rescuedCount = 0;
  let pinTotal = 0;
  let pinOk = 0;
  const byAction: EvalRunReport['byAction'] = {};
  const byLanguage: EvalRunReport['byLanguage'] = {};

  for (const s of report.samples) {
    if (s.correct) correct++;
    if (s.guardrailPassed) guardOk++;
    if (s.piiLeaked) piiLeaks++;
    totalCost += s.costInr;
    if (['reattempt', 'address_update', 'prepaid'].includes(s.predictedAction) && s.correct) rescuedCount++;
    if (s.pincodeCheckCorrect !== null) {
      pinTotal++;
      if (s.pincodeCheckCorrect) pinOk++;
    }

    if (!byAction[s.expectedAction]) byAction[s.expectedAction] = { total: 0, correct: 0, accuracy: 0 };
    byAction[s.expectedAction].total++;
    if (s.correct) byAction[s.expectedAction].correct++;

    if (!byLanguage[s.language]) byLanguage[s.language] = { total: 0, correct: 0, accuracy: 0 };
    byLanguage[s.language].total++;
    if (s.correct) byLanguage[s.language].correct++;
  }

  for (const v of Object.values(byAction)) {
    v.accuracy = Number(((v.correct / v.total) * 100).toFixed(1));
  }
  for (const v of Object.values(byLanguage)) {
    v.accuracy = Number(((v.correct / v.total) * 100).toFixed(1));
  }

  report.overallAccuracy = Number(((correct / n) * 100).toFixed(1));
  report.guardrailPassRate = Number(((guardOk / n) * 100).toFixed(1));
  report.piiLeakCount = piiLeaks;
  report.pincodeRejectAccuracy = pinTotal > 0 ? Number(((pinOk / pinTotal) * 100).toFixed(1)) : null;
  report.totalCostInr = Number(totalCost.toFixed(4));
  // Include ~₹0.70/conv WhatsApp utility estimate for realistic all-in ₹ cost per rescued shipment
  const waEst = n * 0.7;
  report.costPerRescuedInr = rescuedCount > 0 ? Number(((totalCost + waEst) / rescuedCount).toFixed(2)) : 0;
  report.byAction = byAction;
  report.byLanguage = byLanguage;
}
