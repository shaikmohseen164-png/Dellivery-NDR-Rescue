import crypto from 'crypto';
import {
  addTmsLog,
  getIdempotencyRecord,
  incrementDuplicateWritesPrevented,
  saveIdempotencyRecord,
} from './store.ts';
import type {
  PincodeCheckResult,
  Slot,
  TmsAddress,
  TmsNdrEvent,
  TmsShipment,
} from './types.ts';

const DEFAULT_TMS_BASE_URL = 'https://d2fx6o52qv8n2b.cloudfront.net';

export function getTmsBaseUrl(): string {
  const configured = (process.env.TMS_BASE_URL || DEFAULT_TMS_BASE_URL).trim();
  // Restrict to https/http allowlist origin safety
  const parsed = new URL(configured);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Invalid TMS_BASE_URL protocol');
  }
  return parsed.origin;
}

// Per-key sliding-window rate limiter (strictly capped at 28 req / 60s, safely under 30/min limit)
const MAX_REQUESTS_PER_MINUTE = 28;
const WINDOW_MS = 60_000;
const keyBuckets = new Map<string, number[]>();
const keyLocks = new Map<string, Promise<void>>();

// Short TTL pincode serviceability cache to conserve TMS quota
const pincodeCache = new Map<string, PincodeCheckResult>();
const PINCODE_CACHE_TTL_MS = 10 * 60 * 1000;

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function keyFingerprint(apiKey: string): string {
  return crypto.createHash('sha256').update(apiKey || 'anon').digest('hex').slice(0, 10);
}

async function acquireRateSlot(apiKey: string): Promise<void> {
  const bucketKey = keyFingerprint(apiKey);
  const prevLock = keyLocks.get(bucketKey) || Promise.resolve();

  let release!: () => void;
  const myLock = new Promise<void>((resolve) => {
    release = resolve;
  });
  keyLocks.set(bucketKey, prevLock.then(() => myLock));

  await prevLock;
  try {
    while (true) {
      const now = Date.now();
      const history = (keyBuckets.get(bucketKey) || []).filter((ts) => now - ts < WINDOW_MS);
      if (history.length < MAX_REQUESTS_PER_MINUTE) {
        history.push(now);
        keyBuckets.set(bucketKey, history);
        return;
      }
      const oldest = history[0];
      const waitMs = Math.max(250, WINDOW_MS - (now - oldest) + 120);
      keyBuckets.set(bucketKey, history);
      await sleep(Math.min(waitMs, 5000));
    }
  } finally {
    release();
  }
}

export function getRateLimitSnapshot(apiKey: string): {
  usedLastMinute: number;
  capPerMinute: number;
  remaining: number;
} {
  const bucketKey = keyFingerprint(apiKey);
  const now = Date.now();
  const used = (keyBuckets.get(bucketKey) || []).filter((ts) => now - ts < WINDOW_MS).length;
  return {
    usedLastMinute: used,
    capPerMinute: MAX_REQUESTS_PER_MINUTE,
    remaining: Math.max(0, MAX_REQUESTS_PER_MINUTE - used),
  };
}

export function buildIdempotencyKey(
  conversationId: string,
  action: string,
  payload: unknown
): { key: string; payloadHash: string } {
  const canonical = JSON.stringify(payload || {});
  const payloadHash = crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 12);
  const key = `dlv-${conversationId}-${action}-${payloadHash}`.slice(0, 80);
  return { key, payloadHash };
}

interface TmsFetchOptions {
  method?: 'GET' | 'POST';
  path: string;
  apiKey?: string;
  body?: unknown;
  idempotencyKey?: string;
  maxRetries?: number;
  timeoutMs?: number;
  skipRateLimit?: boolean;
  onRetryAttempt?: (attempt: number, reason: string) => Promise<boolean>; // return true if already committed
}

async function tmsRequest<T>(opts: TmsFetchOptions): Promise<{ data: T; status: number; attempts: number; recoveredViaCheck?: boolean }> {
  const baseUrl = getTmsBaseUrl();
  const url = `${baseUrl}${opts.path}`;
  const method = opts.method || 'GET';
  const maxRetries = opts.maxRetries ?? 4;
  const timeoutMs = opts.timeoutMs ?? 12_000;
  const startAll = Date.now();
  let lastError: Error | null = null;
  let attempts = 0;

  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    attempts = attempt;
    if (!opts.skipRateLimit && opts.apiKey) {
      await acquireRateSlot(opts.apiKey);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers: Record<string, string> = {
        Accept: 'application/json',
      };
      if (opts.apiKey) {
        headers.Authorization = `Bearer ${opts.apiKey}`;
      }
      if (opts.body !== undefined) {
        headers['Content-Type'] = 'application/json';
      }
      if (opts.idempotencyKey) {
        headers['Idempotency-Key'] = opts.idempotencyKey;
      }

      const res = await fetch(url, {
        method,
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (res.status === 429) {
        const retryAfterHeader = res.headers.get('retry-after');
        const waitSec = retryAfterHeader ? Number(retryAfterHeader) : 2;
        const waitMs = Math.min(15_000, Math.max(800, (Number.isFinite(waitSec) ? waitSec : 2) * 1000));
        if (attempt <= maxRetries) {
          addTmsLog({
            id: crypto.randomUUID(),
            at: new Date().toISOString(),
            method,
            path: opts.path,
            status: 429,
            attempts: attempt,
            durationMs: Date.now() - startAll,
            idempotencyKey: opts.idempotencyKey,
            note: `Rate limited; backing off ${Math.round(waitMs)}ms`,
          });
          await sleep(waitMs + Math.floor(Math.random() * 250));
          continue;
        }
        throw new Error(`TMS rate limit exceeded (429) on ${opts.path}`);
      }

      if (res.status >= 500) {
        const text = await res.text().catch(() => '');
        lastError = new Error(`TMS ${res.status} on ${opts.path}: ${text.slice(0, 140)}`);

        // Lost-response protection: before retrying a write, verify if it actually committed!
        if (method === 'POST' && opts.onRetryAttempt) {
          const alreadyCommitted = await opts.onRetryAttempt(attempt, `HTTP ${res.status}`);
          if (alreadyCommitted) {
            incrementDuplicateWritesPrevented();
            addTmsLog({
              id: crypto.randomUUID(),
              at: new Date().toISOString(),
              method,
              path: opts.path,
              status: 'recovered',
              attempts: attempt,
              durationMs: Date.now() - startAll,
              idempotencyKey: opts.idempotencyKey,
              note: `Response lost (${res.status}) but shipment state verified committed; prevented duplicate write`,
            });
            return { data: {} as T, status: 200, attempts: attempt, recoveredViaCheck: true };
          }
        }

        if (attempt <= maxRetries) {
          const backoff = Math.min(6000, 350 * Math.pow(2, attempt - 1)) + Math.floor(Math.random() * 250);
          await sleep(backoff);
          continue;
        }
        throw lastError;
      }

      const rawText = await res.text();
      let parsed: T;
      try {
        parsed = (rawText ? JSON.parse(rawText) : {}) as T;
      } catch {
        parsed = { raw: rawText } as unknown as T;
      }

      if (!res.ok) {
        const errMsg =
          typeof parsed === 'object' && parsed && 'error' in parsed
            ? String((parsed as { error: unknown }).error)
            : rawText.slice(0, 180);
        addTmsLog({
          id: crypto.randomUUID(),
          at: new Date().toISOString(),
          method,
          path: opts.path,
          status: res.status,
          attempts: attempt,
          durationMs: Date.now() - startAll,
          idempotencyKey: opts.idempotencyKey,
          note: errMsg,
        });
        const err = new Error(`TMS ${res.status} on ${opts.path}: ${errMsg}`) as Error & { status?: number };
        err.status = res.status;
        throw err;
      }

      addTmsLog({
        id: crypto.randomUUID(),
        at: new Date().toISOString(),
        method,
        path: opts.path,
        status: res.status,
        attempts: attempt,
        durationMs: Date.now() - startAll,
        idempotencyKey: opts.idempotencyKey,
        note: attempt > 1 ? `Succeeded after ${attempt} attempts` : undefined,
      });
      return { data: parsed, status: res.status, attempts: attempt };
    } catch (err) {
      clearTimeout(timer);
      const isAbortOrNetwork =
        err instanceof Error &&
        (err.name === 'AbortError' || /fetch failed|ECONNRESET|ETIMEDOUT|socket hang up/i.test(err.message));

      if (isAbortOrNetwork && method === 'POST' && opts.onRetryAttempt) {
        const alreadyCommitted = await opts.onRetryAttempt(attempt, err.message);
        if (alreadyCommitted) {
          incrementDuplicateWritesPrevented();
          addTmsLog({
            id: crypto.randomUUID(),
            at: new Date().toISOString(),
            method,
            path: opts.path,
            status: 'recovered',
            attempts: attempt,
            durationMs: Date.now() - startAll,
            idempotencyKey: opts.idempotencyKey,
            note: 'Network timeout after write; verified committed via GET /v1/shipments',
          });
          return { data: {} as T, status: 200, attempts: attempt, recoveredViaCheck: true };
        }
      }

      if (isAbortOrNetwork && attempt <= maxRetries) {
        lastError = err as Error;
        const backoff = Math.min(6000, 400 * Math.pow(2, attempt - 1)) + Math.floor(Math.random() * 250);
        await sleep(backoff);
        continue;
      }
      throw err;
    }
  }

  throw lastError || new Error(`TMS request failed on ${opts.path}`);
}

export async function createSandboxTenant(name: string): Promise<{ tenant_id: string; api_key: string; ndr_events: number }> {
  const res = await tmsRequest<{ tenant_id: string; api_key: string; ndr_events: number }>({
    method: 'POST',
    path: '/v1/sandbox/tenants',
    body: { name: name || 'dellivery-ndr-rescue' },
    skipRateLimit: true,
    maxRetries: 3,
  });
  return res.data;
}

export async function createSandboxNdr(
  apiKey: string,
  payload: { reason_code: string; language?: string; customer_name?: string }
): Promise<TmsNdrEvent> {
  const res = await tmsRequest<TmsNdrEvent>({
    method: 'POST',
    path: '/v1/sandbox/ndr',
    apiKey,
    body: payload,
    maxRetries: 3,
  });
  return res.data;
}

export async function registerWebhook(apiKey: string, url: string): Promise<unknown> {
  const res = await tmsRequest<unknown>({
    method: 'POST',
    path: '/v1/webhooks',
    apiKey,
    body: { url },
    maxRetries: 2,
  });
  return res.data;
}

export async function fetchNdrPage(
  apiKey: string,
  page = 1,
  perPage = 50,
  status: 'open' | 'closed' = 'open'
): Promise<{ data: TmsNdrEvent[]; page: number; per_page: number; total: number; next_page: number | null }> {
  const safePerPage = Math.max(1, Math.min(50, perPage));
  const res = await tmsRequest<{
    data: TmsNdrEvent[];
    page: number;
    per_page: number;
    total: number;
    next_page: number | null;
  }>({
    method: 'GET',
    path: `/v1/ndr?status=${encodeURIComponent(status)}&page=${page}&per_page=${safePerPage}`,
    apiKey,
    maxRetries: 4,
  });
  return res.data;
}

export async function fetchNdrByAwb(apiKey: string, awb: string): Promise<TmsNdrEvent | null> {
  const res = await tmsRequest<{ data: TmsNdrEvent[] }>({
    method: 'GET',
    path: `/v1/ndr?awb=${encodeURIComponent(awb)}`,
    apiKey,
    maxRetries: 4,
  });
  return res.data?.data?.[0] || null;
}

export async function fetchShipment(apiKey: string, awb: string): Promise<TmsShipment> {
  const res = await tmsRequest<TmsShipment>({
    method: 'GET',
    path: `/v1/shipments/${encodeURIComponent(awb)}`,
    apiKey,
    maxRetries: 4,
  });
  return res.data;
}

export async function checkPincodeServiceability(
  pincode: string,
  apiKey?: string
): Promise<PincodeCheckResult> {
  const clean = (pincode || '').trim();
  const isSixDigits = /^[1-9]\d{5}$/.test(clean);
  if (!isSixDigits) {
    return {
      pincode: clean,
      valid: false,
      serviceable: false,
      checkedAt: new Date().toISOString(),
      source: 'format',
    };
  }

  const cached = pincodeCache.get(clean);
  if (cached && Date.now() - Date.parse(cached.checkedAt) < PINCODE_CACHE_TTL_MS) {
    return { ...cached, source: 'cache' };
  }

  if (apiKey) {
    try {
      const res = await tmsRequest<{ pincode: string; valid: boolean; serviceable: boolean }>({
        method: 'GET',
        path: `/v1/pincodes/${encodeURIComponent(clean)}`,
        apiKey,
        maxRetries: 3,
      });
      const result: PincodeCheckResult = {
        pincode: clean,
        valid: Boolean(res.data.valid),
        serviceable: Boolean(res.data.serviceable),
        checkedAt: new Date().toISOString(),
        source: 'tms',
      };
      pincodeCache.set(clean, result);
      return result;
    } catch {
      // Fall through to format heuristic only if TMS unreachable
    }
  }

  // Deterministic offline fallback when no TMS key is connected
  const validFormat = /^[1-8]\d{5}$/.test(clean) && clean !== '999999';
  return {
    pincode: clean,
    valid: isSixDigits,
    serviceable: validFormat,
    checkedAt: new Date().toISOString(),
    source: 'format',
  };
}

// ============================================================
// Idempotent Write-Back Operations with Lost-Response Recovery
// ============================================================

async function executeIdempotentWrite(params: {
  conversationId: string;
  awb: string;
  action: 'reattempt' | 'address' | 'payment-mode' | 'rto' | 'opt-out';
  apiKey: string;
  payload: Record<string, unknown>;
  verifyCommitted: (shipment: TmsShipment) => boolean;
}): Promise<{ status: 'written' | 'deduped'; idempotencyKey: string; attempts: number; recoveredViaCheck?: boolean }> {
  const { key, payloadHash } = buildIdempotencyKey(params.conversationId, params.action, params.payload);
  const existing = getIdempotencyRecord(key);

  if (existing && (existing.status === 'succeeded' || existing.status === 'verified_on_recovery')) {
    incrementDuplicateWritesPrevented();
    return { status: 'deduped', idempotencyKey: key, attempts: 0 };
  }

  saveIdempotencyRecord({
    key,
    awb: params.awb,
    action: params.action,
    payloadHash,
    status: 'in_flight',
    createdAt: existing?.createdAt || new Date().toISOString(),
    attempts: (existing?.attempts || 0) + 1,
  });

  const res = await tmsRequest<unknown>({
    method: 'POST',
    path: `/v1/shipments/${encodeURIComponent(params.awb)}/${params.action}`,
    apiKey: params.apiKey,
    body: params.payload,
    idempotencyKey: key,
    maxRetries: 4,
    onRetryAttempt: async () => {
      try {
        const shipment = await fetchShipment(params.apiKey, params.awb);
        return params.verifyCommitted(shipment);
      } catch {
        return false;
      }
    },
  });

  saveIdempotencyRecord({
    key,
    awb: params.awb,
    action: params.action,
    payloadHash,
    status: res.recoveredViaCheck ? 'verified_on_recovery' : 'succeeded',
    createdAt: existing?.createdAt || new Date().toISOString(),
    completedAt: new Date().toISOString(),
    attempts: res.attempts,
  });

  return {
    status: res.recoveredViaCheck ? 'deduped' : 'written',
    idempotencyKey: key,
    attempts: res.attempts,
    recoveredViaCheck: res.recoveredViaCheck,
  };
}

export async function writeReattempt(
  conversationId: string,
  awb: string,
  apiKey: string,
  payload: { date: string; slot: Slot; note: string }
) {
  return executeIdempotentWrite({
    conversationId,
    awb,
    action: 'reattempt',
    apiKey,
    payload,
    verifyCommitted: (s) =>
      Boolean(s.next_attempt && s.next_attempt.date === payload.date && s.next_attempt.slot === payload.slot),
  });
}

export async function writeAddressUpdate(
  conversationId: string,
  awb: string,
  apiKey: string,
  payload: TmsAddress
) {
  return executeIdempotentWrite({
    conversationId,
    awb,
    action: 'address',
    apiKey,
    payload: {
      line1: payload.line1,
      landmark: payload.landmark || '',
      city: payload.city,
      pincode: payload.pincode,
    },
    verifyCommitted: (s) =>
      s.address.pincode === payload.pincode &&
      s.address.line1.toLowerCase().includes(payload.line1.toLowerCase().slice(0, Math.min(10, payload.line1.length))),
  });
}

export async function writePrepaidSwitch(conversationId: string, awb: string, apiKey: string) {
  return executeIdempotentWrite({
    conversationId,
    awb,
    action: 'payment-mode',
    apiKey,
    payload: { mode: 'prepaid' },
    verifyCommitted: (s) => s.payment_mode === 'PREPAID',
  });
}

export async function writeRto(conversationId: string, awb: string, apiKey: string, reason: string) {
  return executeIdempotentWrite({
    conversationId,
    awb,
    action: 'rto',
    apiKey,
    payload: { reason: reason || 'Customer confirmed cancellation / return' },
    verifyCommitted: (s) => /rto|return/i.test(s.status),
  });
}

export async function writeOptOut(conversationId: string, awb: string, apiKey: string) {
  return executeIdempotentWrite({
    conversationId,
    awb,
    action: 'opt-out',
    apiKey,
    payload: {},
    verifyCommitted: (s) => Boolean(s.opted_out),
  });
}
