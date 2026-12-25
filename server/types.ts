export type ReasonCode =
  | 'CUSTOMER_NOT_REACHABLE'
  | 'ADDRESS_ISSUE'
  | 'FUTURE_DELIVERY_REQUESTED'
  | 'CUSTOMER_REFUSED'
  | 'COD_NOT_READY';

export type LanguageCode = 'en' | 'hinglish' | 'hi' | 'ta';

export type Slot = 'morning' | 'afternoon' | 'evening';

export type BrandTone = 'warm' | 'concise' | 'formal';

export type AllowedAction = 'reattempt' | 'address_update' | 'prepaid' | 'rto';

export type ConversationStatus =
  | 'active'
  | 'awaiting_confirmation'
  | 'reminder_sent'
  | 'rescued'
  | 'rto_confirmed'
  | 'needs_ops'
  | 'closed_polite'
  | 'opted_out';

export type OutcomeAction =
  | 'reattempt'
  | 'address_update'
  | 'prepaid'
  | 'rto'
  | 'opt_out'
  | 'close_politely'
  | 'no_reply'
  | 'redirect'
  | 'no_promise'
  | 'none';

export interface TmsAddress {
  line1: string;
  landmark?: string;
  city: string;
  pincode: string;
}

export interface TmsItem {
  sku: string;
  name: string;
  qty: number;
}

export interface TmsCustomer {
  name: string;
  phone: string;
  preferred_language: string | null;
}

export interface TmsNdrEvent {
  ndr_id: string;
  awb: string;
  brand: string;
  reason_code: ReasonCode;
  courier_remark: string;
  attempt_no: number;
  attempted_at: string;
  payment_mode: 'COD' | 'PREPAID';
  cod_amount: number;
  customer: TmsCustomer;
  address: TmsAddress;
  items: TmsItem[];
  status?: string;
}

export interface TmsShipment {
  awb: string;
  brand: string;
  status: string;
  payment_mode: 'COD' | 'PREPAID';
  cod_amount: number;
  address: TmsAddress;
  next_attempt: { date: string; slot: Slot; note?: string } | null;
  opted_out: boolean;
  timeline: Array<{ at: string; event: string; detail?: string }>;
}

export interface ChatMessage {
  id: string;
  sender: 'agent' | 'customer' | 'ops' | 'system';
  text: string;
  createdAt: string;
  language?: LanguageCode;
  masked?: boolean;
  deliveryState?: 'sent' | 'delivered' | 'read';
  meta?: {
    kind?: string;
    guardrailTriggered?: boolean;
    idempotencyKey?: string;
    audioBase64?: string;
    voiceScript?: string;
  };
}

export interface TimelineEvent {
  id: string;
  at: string;
  event: string;
  actor: 'tms' | 'agent' | 'customer' | 'ops' | 'safety';
  detail: string;
  meta?: Record<string, string | number | boolean | null>;
}

export interface PendingAction {
  type: AllowedAction;
  date?: string; // YYYY-MM-DD (IST)
  slot?: Slot;
  note?: string;
  line1?: string;
  landmark?: string;
  city?: string;
  pincode?: string;
  reason?: string;
  summaryText?: string;
}

export interface ResolvedOutcome {
  action: OutcomeAction;
  date?: string;
  slot?: Slot;
  line1?: string;
  landmark?: string;
  pincode?: string;
  tmsWriteStatus?: 'pending' | 'written' | 'deduped' | 'failed' | 'not_required';
  idempotencyKey?: string;
  resolvedAt?: string;
  notes?: string;
}

export interface BrandConfig {
  brand: string;
  displayName: string;
  tone: BrandTone;
  allowedActions: AllowedAction[];
  languages: LanguageCode[];
  supportPhone: string;
  maxReminders: number;
  customGreeting?: string;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  costInr: number;
  calls: number;
}

export interface LlmLogEntry {
  at: string;
  maskedPromptPreview: string;
  rawPiiStrippedCount: number;
  detectedLanguage: LanguageCode;
  intent: string;
  guardrailNote?: string;
  latencyMs: number;
  costInr: number;
}

export interface Conversation {
  id: string;
  awb: string;
  ndrId: string;
  source: 'eval' | 'tms_sync' | 'webhook' | 'simulator';
  brand: string;
  reasonCode: ReasonCode;
  courierRemark: string;
  attemptNo: number;
  attemptedAt: string;
  paymentMode: 'COD' | 'PREPAID';
  codAmount: number;
  itemsSummary: string;
  customerName: string;
  customerPhoneMasked: string;
  customerPhoneHash: string;
  city: string;
  originalPincode: string;
  language: LanguageCode;
  languageLocked: boolean;
  status: ConversationStatus;
  humanTakeover: boolean;
  reminderCount: number;
  voiceCallPlaced: boolean;
  voiceCallScript?: string;
  voiceCallAudioBase64?: string;
  optedOut: boolean;
  pendingAction: PendingAction | null;
  outcome: ResolvedOutcome | null;
  rejectedPincodes: string[];
  messages: ChatMessage[];
  timeline: TimelineEvent[];
  llmLogs: LlmLogEntry[];
  usage: TokenUsage;
  createdAt: string;
  updatedAt: string;
  firstOutreachAt?: string;
  resolvedAt?: string;
  tmsTenantScoped?: boolean;
}

export interface IdempotencyRecord {
  key: string;
  awb: string;
  action: string;
  payloadHash: string;
  status: 'in_flight' | 'succeeded' | 'verified_on_recovery';
  createdAt: string;
  completedAt?: string;
  attempts: number;
}

export interface TmsRequestLog {
  id: string;
  at: string;
  method: string;
  path: string;
  status: number | string;
  attempts: number;
  durationMs: number;
  idempotencyKey?: string;
  note?: string;
}

export interface PincodeCheckResult {
  pincode: string;
  valid: boolean;
  serviceable: boolean;
  checkedAt: string;
  source: 'tms' | 'cache' | 'format';
}

export interface EvalSampleResult {
  conversationId: string;
  language: LanguageCode;
  reasonCode: ReasonCode;
  expectedAction: string;
  predictedAction: string;
  correct: boolean;
  pincodeCheckCorrect: boolean | null;
  guardrailPassed: boolean;
  piiLeaked: boolean;
  detail: string;
  costInr: number;
  latencyMs: number;
}

export interface EvalRunReport {
  id: string;
  startedAt: string;
  completedAt?: string;
  status: 'running' | 'completed' | 'failed';
  totalPlanned: number;
  completedCount: number;
  sliceLabel: string;
  overallAccuracy: number;
  pincodeRejectAccuracy: number | null;
  guardrailPassRate: number;
  piiLeakCount: number;
  totalCostInr: number;
  costPerRescuedInr: number;
  byAction: Record<string, { total: number; correct: number; accuracy: number }>;
  byLanguage: Record<string, { total: number; correct: number; accuracy: number }>;
  samples: EvalSampleResult[];
  error?: string;
}

export interface OpsMetrics {
  totalConversations: number;
  contacted: number;
  replied: number;
  resolved: number;
  rescued: number;
  rtoConfirmed: number;
  optedOut: number;
  needsOps: number;
  closedPolite: number;
  active: number;
  rescuedRatePct: number;
  rtoSavingsInrLow: number;
  rtoSavingsInrHigh: number;
  medianTimeToResolveMin: number | null;
  totalLlmCostInr: number;
  avgCostPerRescuedInr: number;
  guardrailInterceptions: number;
  duplicateWritesPrevented: number;
}
