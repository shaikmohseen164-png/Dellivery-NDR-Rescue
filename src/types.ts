export type ReasonCode =
  | 'CUSTOMER_NOT_REACHABLE'
  | 'ADDRESS_ISSUE'
  | 'FUTURE_DELIVERY_REQUESTED'
  | 'CUSTOMER_REFUSED'
  | 'COD_NOT_READY';

export type LanguageCode = 'en' | 'hinglish' | 'hi' | 'ta';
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

export interface ChatMessage {
  id: string;
  sender: 'agent' | 'customer' | 'ops' | 'system';
  text: string;
  createdAt: string;
  language?: LanguageCode;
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
  date?: string;
  slot?: 'morning' | 'afternoon' | 'evening';
  note?: string;
  line1?: string;
  landmark?: string;
  city?: string;
  pincode?: string;
  reason?: string;
}

export interface ResolvedOutcome {
  action: string;
  date?: string;
  slot?: string;
  line1?: string;
  landmark?: string;
  pincode?: string;
  tmsWriteStatus?: 'pending' | 'written' | 'deduped' | 'failed' | 'not_required';
  idempotencyKey?: string;
  resolvedAt?: string;
  notes?: string;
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
  usage: {
    inputTokens: number;
    outputTokens: number;
    costInr: number;
    calls: number;
  };
  createdAt: string;
  updatedAt: string;
  resolvedAt?: string;
  tmsTenantScoped?: boolean;
}

export interface BrandConfig {
  brand: string;
  displayName: string;
  tone: BrandTone;
  allowedActions: AllowedAction[];
  languages: LanguageCode[];
  supportPhone: string;
  maxReminders: number;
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

export interface PilotDatasetStats {
  ndrTotal: number;
  byReason: Record<string, number>;
  byBrand: Record<string, number>;
  byLanguage: Record<string, number>;
  sampleConversationsTotal: number;
  sampleByAction: Record<string, number>;
  sampleByLanguage: Record<string, number>;
}
