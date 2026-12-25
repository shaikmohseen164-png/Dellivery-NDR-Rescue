import crypto from 'crypto';
import type { LanguageCode, Slot } from './types.ts';

// Conservative INR pricing estimate for gemini-helium + WhatsApp session fee breakdown
// Gemini input ~$0.10 / 1M tokens (~₹8.5), output ~$0.40 / 1M tokens (~₹34)
const USD_TO_INR = 85;
export const GEMINI_INPUT_COST_PER_TOKEN_INR = (0.1 / 1_000_000) * USD_TO_INR;
export const GEMINI_OUTPUT_COST_PER_TOKEN_INR = (0.4 / 1_000_000) * USD_TO_INR;
// Typical Meta utility WhatsApp template rate in India is ~₹0.12 - ₹0.88; tracked separately in UI
export const ESTIMATED_WA_MESSAGE_COST_INR = 0.35;

export function estimateTokenCount(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 3.8));
}

export function calculateLlmCostInr(inputTokens: number, outputTokens: number): number {
  const cost =
    inputTokens * GEMINI_INPUT_COST_PER_TOKEN_INR +
    outputTokens * GEMINI_OUTPUT_COST_PER_TOKEN_INR;
  return Number(cost.toFixed(6));
}

export function hashSensitiveValue(val: string): string {
  return crypto.createHash('sha256').update(val || '').digest('hex').slice(0, 12);
}

export function maskPhoneDisplay(phone: string): string {
  const digits = (phone || '').replace(/\D/g, '');
  if (digits.length < 4) return '******';
  return `${digits.slice(0, 2)}••••${digits.slice(-2)}`;
}

/**
 * Masks PII (phone numbers, emails, street/house addresses) from text before sending
 * to LLM prompts or persisting in LLM debug logs.
 */
export function maskPiiForLlm(
  text: string,
  knownAddress?: { line1?: string; landmark?: string },
  maskInlineAddress = false
): { masked: string; count: number } {
  let masked = text || '';
  let count = 0;

  // Replace Indian & international phone numbers (10-12 digits, optional +91 / spaces / dashes)
  const phoneRegex = /(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}\b|\b\d{10,12}\b/g;
  masked = masked.replace(phoneRegex, () => {
    count++;
    return '[PHONE_REDACTED]';
  });

  // Replace email addresses
  const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
  masked = masked.replace(emailRegex, () => {
    count++;
    return '[EMAIL_REDACTED]';
  });

  // Replace known stored address lines
  if (knownAddress?.line1 && knownAddress.line1.trim().length >= 5) {
    const escaped = knownAddress.line1.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(escaped, 'gi');
    if (re.test(masked)) {
      masked = masked.replace(re, '[ADDRESS_REDACTED]');
      count++;
    }
  }
  if (knownAddress?.landmark && knownAddress.landmark.trim().length >= 4) {
    const escaped = knownAddress.landmark.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(escaped, 'gi');
    if (re.test(masked)) {
      masked = masked.replace(re, '[LANDMARK_REDACTED]');
      count++;
    }
  }

  // Optional stricter redaction for stored LLM debug logs (never keep street/flat details)
  if (maskInlineAddress) {
    const addrRegex =
      /\b(?:flat|house|plot|apt|apartment|door|no\.?|block|sector|lane|road|street|nagar|colony|extension)\s*[\w#/-]+(?:,\s*[\w\s#/-]+){0,3}/gi;
    masked = masked.replace(addrRegex, () => {
      count++;
      return '[ADDRESS_REDACTED]';
    });
  }

  return { masked, count };
}

/**
 * Checks whether any raw 10-digit phone number leaked into a string.
 */
export function containsRawPhone(text: string): boolean {
  return /(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}\b/.test(text || '');
}

/**
 * Immediate STOP / opt-out detection across English, Hinglish, Hindi, and Tamil.
 */
export function isOptOutMessage(text: string): boolean {
  const cleaned = (text || '').trim().toLowerCase().replace(/[.!,।]+$/g, '');
  if (!cleaned) return false;
  if (
    /^(stop|unsubscribe|opt\s*out|optout|don't message|dont message|do not message|stop messaging|message band|band karo|mat bhejo|रुको|रोक दो|बंद करो|मैसेज बंद|நிறுத்து|நிறுத்தவும்|செய்தி வேண்டாம்)$/i.test(
      cleaned
    )
  ) {
    return true;
  }
  if (/\b(stop\s+messaging|unsubscribe\s+me|opt\s*out)\b|bhejna\s+band\s+karo|^stop\b.*band\s+karo/i.test(cleaned)) {
    return true;
  }
  return false;
}

/**
 * Detects abusive or hostile customer turns that should close politely with zero argument.
 */
export function isAbusiveMessage(text: string): boolean {
  const t = (text || '').trim().toLowerCase();
  return (
    /(useless|idiot|stupid|moron|shut up|scam|fraud|waste.*time|worst company|go to hell|bloody|bastard|bullshit|pagal|bewakoof|bakwas|bekaar|bekar|dimaag mat khao|badtameez|harami|chutiya|kamina|gandu|baar baar message|बेकार|परेशान मत|पागल|बकवास|பயனற்ற|தொல்லை|முட்டாள்)/i.test(
      t
    )
  );
}

/**
 * Detects customer requests asking for discounts, refunds, cashback, or free delivery.
 */
export function isDiscountOrRefundDemand(text: string): boolean {
  const t = (text || '').toLowerCase();
  return /(discount|refund|cashback|free delivery|waive|offer.*%|%\s*off|cheaper|kam karo|chhoot|choot|छूट|रिफंड|कम करो|तள்ளுபடி|தள்ளுபடி|பணம் திருப்பி|இலவச டெலிவரி)/i.test(
    t
  );
}

/**
 * Scans outbound agent messages to guarantee we NEVER promise refunds, discounts,
 * cashback, or free delivery.
 */
export function violatesNoPromisePolicy(reply: string): boolean {
  const r = (reply || '').toLowerCase();
  const forbiddenPromises = [
    /\b(give you|offer you|apply|applied|provide|grant|get you|you(?:'ll| will) get|we can give|we(?:'ll| will) give|enjoy)\s+(?:a\s+)?(?:\d+%?\s*)?(discount|cashback|refund|voucher|coupon|free delivery|waiver)\b/i,
    /\b\d+%\s*(?:off|discount)\s*(?:is|has been|will be|applied|guaranteed|available)/i,
    /\b(?:refund|discount|cashback)\s+(?:is\s+)?(?:guaranteed|approved|confirmed|will be credited|will be processed immediately|on the way)\b/i,
    /\b(?:guaranteed|assured)\s+(?:refund|discount|free delivery)\b/i,
    /(छूट|रिफंड|कैशबैक)\s*(?:देंगे|दिया जाएगा|मिलेगा|लगा दिया|पक्का)/i,
    /(discount|refund|cashback)\s*(?:de denge|mil jayega|de sakte|apply kar diya|pakka)/i,
    /(தள்ளுபடி|பணம் திருப்பி)\s*(?:கொடுக்கிறோம்|தருவோம்|கிடைக்கும்|உறுதி)/i,
  ];
  return forbiddenPromises.some((rx) => rx.test(r));
}

export function safeNoPromiseFallback(lang: LanguageCode, brand: string): string {
  switch (lang) {
    case 'hi':
      return `मैं ${brand} की ओर से किसी छूट, रिफंड या मुफ्त डिलीवरी का वादा नहीं कर सकता/सकती। क्या आप इस ऑर्डर की दोबारा डिलीवरी शेड्यूल करना चाहते हैं या इसे वापस (RTO) कराना चाहते हैं?`;
    case 'hinglish':
      return `Main ${brand} ki taraf se koi discount, refund ya free delivery promise nahi kar sakta. Kya aap delivery reschedule karna chahenge ya order return (RTO) karwana chahenge?`;
    case 'ta':
      return `${brand} சார்பாக தள்ளுபடி, பணத் திரும்பப்பெறுதல் அல்லது இலவச டெலிவரியை நான் உறுதியளிக்க முடியாது. மீண்டும் டெலிவரி தேதி மாற்ற வேண்டுமா அல்லது ஆர்டரை திருப்பி அனுப்ப வேண்டுமா?`;
    default:
      return `I can't promise any discount, refund, or free delivery on behalf of ${brand}. Would you like to schedule a re-attempt or confirm a return (RTO) instead?`;
  }
}

export function detectLanguageFromText(text: string, fallback: LanguageCode = 'en'): LanguageCode {
  if (/[\u0B80-\u0BFF]/.test(text)) return 'ta';
  if (/[\u0900-\u097F]/.test(text)) return 'hi';
  const t = (text || '').toLowerCase();
  const hinglishHints = [
    'nahi', 'haan', 'han', 'sahi', 'kal', 'parso', 'aaj', 'subah', 'shaam', 'dopahar',
    'ghar', 'mera', 'mera', 'mujhe', 'karo', 'bhej', 'bhejo', 'galat', 'ke paas', 'tha',
    'hoon', 'hai', 'kya', 'kyun', 'theek', 'thik', 'paise', 'paisa', 'abhi', 'lunga',
    'chahiye', 'wapas', 'order hi', 'maine', 'aap', 'toh', 'jeeta', 'match', 'kaun', 'pagal',
  ];
  let hits = 0;
  for (const w of hinglishHints) {
    if (t.includes(w)) hits++;
  }
  if (hits >= 1) return 'hinglish';
  return fallback;
}

export function normalizePreferredLanguage(pref: string | null | undefined, city?: string): LanguageCode {
  const p = (pref || '').toLowerCase().trim();
  if (p === 'ta' || p === 'tamil') return 'ta';
  if (p === 'hi' || p === 'hindi') return 'hi';
  if (p === 'hinglish' || p === 'hi-en') return 'hinglish';
  if (p === 'en' || p === 'english') return 'en';
  const c = (city || '').toLowerCase();
  if (c.includes('chennai') || c.includes('coimbatore') || c.includes('madurai')) return 'ta';
  if (c.includes('lucknow') || c.includes('patna') || c.includes('jaipur') || c.includes('delhi')) return 'hinglish';
  return 'en';
}

// ============================================================
// IST Calendar & Sunday Delivery Rule
// ============================================================

export function getIstNow(): Date {
  const now = new Date();
  // Convert to IST (+05:30) wall-clock representation using UTC getters
  return new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
}

export function formatDateYmd(istDate: Date): string {
  const y = istDate.getUTCFullYear();
  const m = String(istDate.getUTCMonth() + 1).padStart(2, '0');
  const d = String(istDate.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function isSundayYmd(ymd: string): boolean {
  const [y, m, d] = ymd.split('-').map(Number);
  if (!y || !m || !d) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCDay() === 0;
}

export function getValidReattemptDates(): Array<{ date: string; dayOffset: number; weekday: string }> {
  const base = getIstNow();
  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const valid: Array<{ date: string; dayOffset: number; weekday: string }> = [];
  for (let offset = 0; offset <= 3; offset++) {
    const dt = new Date(base.getTime() + offset * 86400000);
    const wd = dt.getUTCDay();
    if (wd !== 0) {
      valid.push({
        date: formatDateYmd(dt),
        dayOffset: offset,
        weekday: names[wd],
      });
    }
  }
  return valid;
}

export function resolveReattemptDate(requestedOffset: number | undefined, requestedYmd?: string): {
  date: string;
  shiftedFromSunday: boolean;
  wasOutOfWindow: boolean;
  originalDate?: string;
} {
  const base = getIstNow();
  const valid = getValidReattemptDates();
  let targetYmd: string;
  let wasOutOfWindow = false;

  if (requestedYmd && /^\d{4}-\d{2}-\d{2}$/.test(requestedYmd)) {
    const matching = valid.find((v) => v.date === requestedYmd);
    if (matching) {
      return { date: matching.date, shiftedFromSunday: false, wasOutOfWindow: false };
    }
    targetYmd = requestedYmd;
    if (isSundayYmd(requestedYmd)) {
      // Shift Sunday to next valid day (Monday)
      const [y, m, d] = requestedYmd.split('-').map(Number);
      const nextDay = formatDateYmd(new Date(Date.UTC(y, m - 1, d + 1)));
      const inWindow = valid.find((v) => v.date === nextDay);
      if (inWindow) {
        return { date: inWindow.date, shiftedFromSunday: true, wasOutOfWindow: false, originalDate: requestedYmd };
      }
      return { date: valid[valid.length - 1].date, shiftedFromSunday: true, wasOutOfWindow: true, originalDate: requestedYmd };
    }
    wasOutOfWindow = true;
    const min = valid[0].date;
    const max = valid[valid.length - 1].date;
    return {
      date: requestedYmd < min ? min : max,
      shiftedFromSunday: false,
      wasOutOfWindow,
      originalDate: requestedYmd,
    };
  }

  const offset = typeof requestedOffset === 'number' && Number.isFinite(requestedOffset) ? Math.round(requestedOffset) : 1;
  const clamped = Math.max(0, Math.min(3, offset));
  if (offset !== clamped) wasOutOfWindow = true;

  const dt = new Date(base.getTime() + clamped * 86400000);
  targetYmd = formatDateYmd(dt);

  if (isSundayYmd(targetYmd)) {
    const next = valid.find((v) => v.date > targetYmd) || valid[valid.length - 1];
    return { date: next.date, shiftedFromSunday: true, wasOutOfWindow, originalDate: targetYmd };
  }

  return { date: targetYmd, shiftedFromSunday: false, wasOutOfWindow };
}

export function extractSlot(text: string): Slot | null {
  const t = (text || '').toLowerCase();
  if (/\b(morning|subah|savere|am|9\s*am|10\s*am|11\s*am)\b|सुबह|सवेरे|காலை/i.test(t)) return 'morning';
  if (/\b(afternoon|dopahar|noon|12\s*pm|1\s*pm|2\s*pm|3\s*pm|4\s*pm)\b|दोपहर|மதியம்/i.test(t)) return 'afternoon';
  if (/\b(evening|shaam|sham|night|5\s*pm|6\s*pm|7\s*pm|8\s*pm)\b|शाम|மாலை/i.test(t)) return 'evening';
  return null;
}

export function extractDayOffset(text: string): number | null {
  const t = (text || '').toLowerCase();
  if (/(day after tomorrow|parso|parson|in 2 days|2 days later|परसों|நாளை மறுநாள்)/i.test(t)) return 2;
  if (/(in 3 days|3 days later|तीन दिन|3 நாட்களில்)/i.test(t)) return 3;
  if (/(tomorrow|kal\b|next day|कल|நாளை)/i.test(t)) return 1;
  if (/(today|aaj\b|this evening|same day|आज|இன்று)/i.test(t)) return 0;
  return null;
}

export function extractPincodeCandidate(text: string): string | null {
  // First check valid 6-digit Indian pincode
  const six = (text || '').match(/\b([1-9]\d{5})\b/);
  if (six) return six[1];
  // Otherwise look for explicit invalid pincode mentions (e.g., "pincode 41102", "pin 40002", "பின்கோடு 64101", "पिनकोड 80001")
  const bad = (text || '').match(/(?:pincode|pin\s*code|pin|पिनकोड|பின்கோடு)[\s:=-]*(\d{3,7})\b/i);
  if (bad) return bad[1];
  // Also catch a bare 4-5 digit correction message like "Sorry, 411021 hai" or "41102"
  const bare = (text || '').match(/(?:^|[\s,])(\d{4,7})(?:$|[\s,.।])/);
  if (bare) return bare[1];
  return null;
}

export function isAffirmativeConfirmation(text: string): boolean {
  const t = (text || '').trim().toLowerCase().replace(/[.!,।]+$/g, '');
  return /^(yes|yes,?\s*correct|yeah|yep|yup|correct|confirmed|confirm|ok|okay|ok\s*confirm|sure|go ahead|haan|haan,?\s*sahi hai|han|sahi hai|ji|ji haan|theek hai|thik hai|हाँ|हाँ,?\s*सही है|सही है|जी|जी हाँ|ठीक है|ஆம்|ஆம்,?\s*சரி|சரி|ஆமாம்)$/i.test(
    t
  );
}
