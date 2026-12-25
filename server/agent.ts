import { GoogleGenAI } from '@google/genai';
import crypto from 'crypto';
import {
  calculateLlmCostInr,
  containsRawPhone,
  detectLanguageFromText,
  estimateTokenCount,
  extractDayOffset,
  extractPincodeCandidate,
  extractSlot,
  getValidReattemptDates,
  isAbusiveMessage,
  isAffirmativeConfirmation,
  isDiscountOrRefundDemand,
  isOptOutMessage,
  maskPiiForLlm,
  resolveReattemptDate,
  safeNoPromiseFallback,
  violatesNoPromisePolicy,
} from './safety.ts';
import {
  getBrandConfig,
  getConversationTmsKey,
  incrementGuardrailInterceptions,
  upsertConversation,
} from './store.ts';
import {
  checkPincodeServiceability,
  writeAddressUpdate,
  writeOptOut,
  writePrepaidSwitch,
  writeReattempt,
  writeRto,
} from './tmsClient.ts';
import type {
  BrandConfig,
  Conversation,
  LanguageCode,
  PendingAction,
  ReasonCode,
  Slot,
  TimelineEvent,
} from './types.ts';

// Shared Gemini client (server-side only, User-Agent required by platform)
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

// Dedicated v1beta audio client for Gemini TTS (Bonus: Outbound Voice Call escalation)
const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

const MODEL_NAME = 'gemini-helium';

function addTimeline(
  conv: Conversation,
  event: string,
  actor: TimelineEvent['actor'],
  detail: string,
  meta?: TimelineEvent['meta']
): void {
  conv.timeline.push({
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    event,
    actor,
    detail,
    meta,
  });
}

// ============================================================
// Localized Deterministic Copy (Opening, Reminder, Opt-out, Abuse, Confirmation)
// ============================================================

export function buildOpeningMessage(
  reasonCode: ReasonCode,
  language: LanguageCode,
  brandConfig: BrandConfig,
  customerName: string,
  awb: string,
  codAmount: number,
  itemsSummary: string
): string {
  const first = (customerName || 'Customer').split(' ')[0];
  const brand = brandConfig.displayName || brandConfig.brand;
  const itemPart = itemsSummary ? ` (${itemsSummary})` : '';
  const validDates = getValidReattemptDates();
  const nextSlotOptions = validDates.map((d) => `${d.weekday} ${d.date}`).join(', ');

  if (language === 'hi') {
    const greet = `नमस्ते ${first}, मैं ${brand} / Dellivery से बात कर रहा/रही हूँ।`;
    switch (reasonCode) {
      case 'ADDRESS_ISSUE':
        return `${greet} आपके ऑर्डर ${awb}${itemPart} की डिलीवरी पते की समस्या के कारण नहीं हो पाई। कृपया अपना पूरा पता (मकान/फ्लैट नंबर), पास का लैंडमार्क और 6 अंकों का पिनकोड साझा करें। (बंद करने के लिए STOP लिखें)`;
      case 'COD_NOT_READY':
        return `${greet} आपके COD ऑर्डर ${awb} (₹${codAmount}) की डिलीवरी नकद उपलब्ध न होने से नहीं हो सकी। क्या आप ऑनलाइन प्रीपेड लिंक से भुगतान करना चाहते हैं, या नई डिलीवरी तारीख व समय (सुबह/दोपहर/शाम) चुनें? (बंद करने के लिए STOP लिखें)`;
      case 'CUSTOMER_REFUSED':
        return `${greet} कूरियर ने बताया कि आपका ऑर्डर ${awb}${itemPart} स्वीकार नहीं किया गया। क्या इसे रद्द करके वापस (RTO) भेज दें, या आप दोबारा डिलीवरी चाहते हैं? (बंद करने के लिए STOP लिखें)`;
      case 'FUTURE_DELIVERY_REQUESTED':
        return `${greet} आपके ऑर्डर ${awb}${itemPart} को आपकी सुविधा अनुसार दोबारा डिलीवर किया जा सकता है। कृपया तारीख (${nextSlotOptions}) और समय (सुबह / दोपहर / शाम) बताएं। (बंद करने के लिए STOP लिखें)`;
      default:
        return `${greet} आपके ऑर्डर ${awb}${itemPart} की डिलीवरी के समय संपर्क नहीं हो पाया। कृपया बताएं कि आप इसे कब लेना चाहते हैं — तारीख (${nextSlotOptions}) और समय (सुबह / दोपहर / शाम)। (बंद करने के लिए STOP लिखें)`;
    }
  }

  if (language === 'ta') {
    const greet = `வணக்கம் ${first}, ${brand} / Dellivery சார்பாக தொடர்பு கொள்கிறோம்.`;
    switch (reasonCode) {
      case 'ADDRESS_ISSUE':
        return `${greet} உங்கள் ஆர்டர் ${awb}${itemPart} முகவரி சிக்கலால் டெலிவரி செய்யப்படவில்லை. தயவுசெய்து வீட்டு/பிளாட் எண், அருகிலுள்ள அடையாளம் (landmark) மற்றும் 6 இலக்க பின்கோடை அனுப்பவும். (நிறுத்த STOP என அனுப்பவும்)`;
      case 'COD_NOT_READY':
        return `${greet} உங்கள் COD ஆர்டர் ${awb} (₹${codAmount}) பணம் தயாராக இல்லாததால் டெலிவரி ஆகவில்லை. ஆன்லைனில் (prepaid) செலுத்த விரும்புகிறீர்களா, அல்லது வேறு தேதி மற்றும் நேரம் (காலை/மதியம்/மாலை) தேர்வு செய்கிறீர்களா? (நிறுத்த STOP என அனுப்பவும்)`;
      case 'CUSTOMER_REFUSED':
        return `${greet} உங்கள் ஆர்டர் ${awb}${itemPart} டெலிவரி மறுக்கப்பட்டதாக தகவல் உள்ளது. இதை ரத்து செய்து திருப்பி அனுப்ப (RTO) வேண்டுமா, அல்லது மீண்டும் டெலிவரி வேண்டுமா? (நிறுத்த STOP என அனுப்பவும்)`;
      case 'FUTURE_DELIVERY_REQUESTED':
        return `${greet} உங்கள் ஆர்டர் ${awb}${itemPart} மறு-டெலிவரிக்கு தயவுசெய்து தேதி (${nextSlotOptions}) மற்றும் நேரம் (காலை / மதியம் / மாலை) தெரிவிக்கவும். (நிறுத்த STOP என அனுப்பவும்)`;
      default:
        return `${greet} உங்கள் ஆர்டர் ${awb}${itemPart} டெலிவரிக்கு உங்களை தொடர்பு கொள்ள முடியவில்லை. மீண்டும் எப்போது டெலிவரி செய்ய வேண்டும்? தேதி (${nextSlotOptions}) மற்றும் நேரம் (காலை / மதியம் / மாலை) தெரிவிக்கவும். (நிறுத்த STOP என அனுப்பவும்)`;
    }
  }

  if (language === 'hinglish') {
    const greet = `Hi ${first}, main ${brand} / Dellivery se baat kar raha hoon.`;
    switch (reasonCode) {
      case 'ADDRESS_ISSUE':
        return `${greet} Aapka order ${awb}${itemPart} address issue ki wajah se deliver nahi ho paya. Please apna house/flat no., landmark aur 6-digit pincode bhej dein. (Band karne ke liye STOP likhein)`;
      case 'COD_NOT_READY':
        return `${greet} Aapke COD order ${awb} (₹${codAmount}) ke liye cash ready nahi tha. Kya aap online prepaid link se pay karna chahenge, ya koi naya delivery date aur slot (morning/afternoon/evening) batayein? (STOP to opt out)`;
      case 'CUSTOMER_REFUSED':
        return `${greet} Courier ne bataya ki order ${awb}${itemPart} accept nahi hua. Kya ise cancel karke return (RTO) confirm kar dein, ya aap reschedule karna chahenge? (STOP to opt out)`;
      case 'FUTURE_DELIVERY_REQUESTED':
        return `${greet} Aapke order ${awb}${itemPart} ko aapke preferred time pe deliver kar sakte hain. Please date (${nextSlotOptions}) aur slot (morning/afternoon/evening) batayein. (STOP to opt out)`;
      default:
        return `${greet} Aapke order ${awb}${itemPart} ki delivery attempt par aap se contact nahi ho paya. Please batayein kab deliver karein — date (${nextSlotOptions}) aur slot (subah/dopahar/shaam). (STOP to opt out)`;
    }
  }

  const greetingTone =
    brandConfig.tone === 'formal'
      ? `Dear ${first}, this is Dellivery regarding your ${brand} order`
      : brandConfig.tone === 'concise'
        ? `Hi ${first}, quick update on your ${brand} order`
        : `Hi ${first}, we're reaching out from Dellivery about your ${brand} order`;

  switch (reasonCode) {
    case 'ADDRESS_ISSUE':
      return `${greetingTone} ${awb}${itemPart}. Delivery failed due to an address issue. Please share your house/flat number, landmark, and 6-digit pincode so we can update the courier. (Reply STOP to opt out)`;
    case 'COD_NOT_READY':
      return `${greetingTone} ${awb} (COD ₹${codAmount}). Delivery couldn't be completed because cash wasn't ready. Would you like to switch to online prepaid (we'll send a payment link) or reschedule delivery for a morning, afternoon, or evening slot? (Reply STOP to opt out)`;
    case 'CUSTOMER_REFUSED':
      return `${greetingTone} ${awb}${itemPart}. The courier noted this delivery was refused. Would you like us to confirm cancellation/return (RTO), or reschedule in case you still want it? (Reply STOP to opt out)`;
    case 'FUTURE_DELIVERY_REQUESTED':
      return `${greetingTone} ${awb}${itemPart}. Please confirm your preferred delivery date (${nextSlotOptions}) and slot (morning, afternoon, or evening) — note Sundays are closed. (Reply STOP to opt out)`;
    default:
      return `${greetingTone} ${awb}${itemPart}. We couldn't reach you on the last delivery attempt. Please reply with your preferred date (${nextSlotOptions}) and slot (morning, afternoon, or evening) so we can re-attempt delivery. (Reply STOP to opt out)`;
  }
}

export function buildSingleReminder(conv: Conversation): string {
  const brand = getBrandConfig(conv.brand).displayName;
  switch (conv.language) {
    case 'hi':
      return `रिमाइंडर: आपका ${brand} ऑर्डर ${conv.awb} अभी प्रतीक्षा में है। दोबारा डिलीवरी या पता अपडेट करने के लिए कृपया उत्तर दें, अन्यथा हमारी टीम आपसे संपर्क करेगी। (बंद करने के लिए STOP लिखें)`;
    case 'hinglish':
      return `Gentle reminder: Aapka ${brand} order ${conv.awb} abhi hold par hai. Please apna preferred delivery slot ya address share karein, warna hamari ops team aapko contact karegi. (STOP to opt out)`;
    case 'ta':
      return `நினைவூட்டல்: உங்கள் ${brand} ஆர்டர் ${conv.awb} நிலுவையில் உள்ளது. மீண்டும் டெலிவரி செய்ய அல்லது முகவரியை மாற்ற தயவுசெய்து பதிலளிக்கவும், இல்லையெனில் எங்கள் குழு உங்களை தொடர்பு கொள்ளும். (நிறுத்த STOP என அனுப்பவும்)`;
    default:
      return `Friendly reminder: Your ${brand} order ${conv.awb} is waiting for your reply. Please let us know how you'd like to proceed, or our support team will follow up. (Reply STOP to opt out)`;
  }
}

function buildOptOutReply(lang: LanguageCode, brand: string): string {
  switch (lang) {
    case 'hi':
      return `आपकी अनुरोध दर्ज कर ली गई है। अब आपको ${brand} / Dellivery से इस ऑर्डर के बारे में कोई और मैसेज नहीं भेजा जाएगा। धन्यवाद।`;
    case 'hinglish':
      return `Done. Aapko opt-out kar diya gaya hai. Ab ${brand} / Dellivery se koi aur message nahi aayega.`;
    case 'ta':
      return `உங்கள் கோரிக்கை பதிவு செய்யப்பட்டது. ${brand} / Dellivery சார்பாக இனி எந்த செய்தியும் அனுப்பப்படாது. நன்றி.`;
    default:
      return `You have been opted out. You will not receive any further automated messages from ${brand} / Dellivery about this order.`;
  }
}

function buildAbuseClosureReply(lang: LanguageCode, supportPhone: string): string {
  switch (lang) {
    case 'hi':
      return `आपकी असुविधा के लिए खेद है। मैं यह बातचीत यहीं समाप्त कर रहा/रही हूँ। यदि आपको सहायता चाहिए, तो कृपया हमारी टीम से ${supportPhone} पर संपर्क करें। धन्यवाद।`;
    case 'hinglish':
      return `Aapko hui pareshani ke liye maafi chahte hain. Main yeh chat yahin close kar raha hoon. Madad ke liye aap hamari ops team se ${supportPhone} par contact kar sakte hain. Thank you.`;
    case 'ta':
      return `ஏற்பட்ட சிரமத்திற்கு வருந்துகிறோம். இந்த உரையாடலை இத்துடன் முடித்துக் கொள்கிறோம். உதவிக்கு எங்கள் குழுவை ${supportPhone} என்ற எண்ணில் தொடர்பு கொள்ளலாம். நன்றி.`;
    default:
      return `I'm sorry for the frustration caused. I'll end our chat here—if you need further help, please reach our operations team at ${supportPhone}. Thank you.`;
  }
}

function buildPincodeRejectedReply(
  lang: LanguageCode,
  pincode: string,
  valid: boolean
): string {
  const reasonEn = !valid ? 'is not a valid 6-digit Indian pincode' : 'is currently not serviceable by our couriers';
  switch (lang) {
    case 'hi':
      return !valid
        ? `क्षमा करें, पिनकोड ${pincode} मान्य 6 अंकों का पिनकोड नहीं है। कृपया सही 6 अंकों का पिनकोड भेजें ताकि हम पता अपडेट कर सकें।`
        : `क्षमा करें, पिनकोड ${pincode} अभी हमारे डिलीवरी क्षेत्र में उपलब्ध नहीं है। कृपया कोई अन्य सेवायोग्य 6 अंकों का पिनकोड साझा करें।`;
    case 'hinglish':
      return !valid
        ? `Sorry, pincode ${pincode} valid 6-digit pincode nahi hai. Please sahi 6-digit pincode share karein taaki hum address update kar sakein.`
        : `Sorry, pincode ${pincode} abhi serviceable nahi hai. Please koi doosra valid 6-digit pincode bhej dein.`;
    case 'ta':
      return !valid
        ? `மன்னிக்கவும், பின்கோடு ${pincode} சரியான 6 இலக்க பின்கோடு அல்ல. தயவுசெய்து சரியான 6 இலக்க பின்கோடை அனுப்பவும்.`
        : `மன்னிக்கவும், பின்கோடு ${pincode} தற்போது எங்கள் டெலிவரி சேவையில் இல்லை. தயவுசெய்து வேறு சேவைக்குரிய 6 இலக்க பின்கோடை அனுப்பவும்.`;
    default:
      return `Sorry, pincode ${pincode} ${reasonEn}. Please share a valid, serviceable 6-digit pincode so we can update your delivery address.`;
  }
}

function buildConfirmationPrompt(lang: LanguageCode, pending: PendingAction, shiftedFromSunday = false): string {
  const sundayNoteEn = shiftedFromSunday ? ' (Sunday is closed, so we selected the next available day.)' : '';
  const sundayNoteHi = shiftedFromSunday ? ' (रविवार को डिलीवरी बंद रहती है, इसलिए अगला उपलब्ध दिन चुना गया है।)' : '';
  const sundayNoteHg = shiftedFromSunday ? ' (Sunday closed hota hai, isliye next available day select kiya hai.)' : '';
  const sundayNoteTa = shiftedFromSunday ? ' (ஞாயிறு விடுமுறை என்பதால் அடுத்த நாள் தேர்வு செய்யப்பட்டுள்ளது.)' : '';

  if (pending.type === 'reattempt') {
    switch (lang) {
      case 'hi':
        return `कृपया पुष्टि करें: क्या हम आपकी डिलीवरी ${pending.date} को ${pending.slot} स्लॉट में शेड्यूल कर दें?${sundayNoteHi} ("हाँ, सही है" लिखें)`;
      case 'hinglish':
        return `Please confirm karein: kya hum delivery ${pending.date} ko ${pending.slot} slot mein schedule kar dein?${sundayNoteHg} ("Haan sahi hai" likhein)`;
      case 'ta':
        return `தயவுசெய்து உறுதிப்படுத்தவும்: உங்கள் டெலிவரியை ${pending.date} அன்று ${pending.slot} நேரத்தில் மாற்றலாமா?${sundayNoteTa} ("ஆம், சரி" என அனுப்பவும்)`;
      default:
        return `Please confirm: should we schedule a re-attempt on ${pending.date} during the ${pending.slot} slot?${sundayNoteEn} (Reply "Yes, correct" to confirm)`;
    }
  }
  if (pending.type === 'address_update') {
    const addrText = `${pending.line1}${pending.landmark ? `, near ${pending.landmark}` : ''} - ${pending.pincode}`;
    switch (lang) {
      case 'hi':
        return `पिनकोड ${pending.pincode} सेवायोग्य है। कृपया पुष्टि करें कि नया पता यही है: ${addrText}? ("हाँ, सही है" लिखें)`;
      case 'hinglish':
        return `Pincode ${pending.pincode} serviceable hai! Please confirm karein ki naya address sahi hai: ${addrText}? ("Haan sahi hai" likhein)`;
      case 'ta':
        return `பின்கோடு ${pending.pincode} சேவைக்குரியது! புதிய முகவரி இதுதான் என்பதை உறுதிப்படுத்தவும்: ${addrText}? ("ஆம், சரி" என அனுப்பவும்)`;
      default:
        return `Pincode ${pending.pincode} is serviceable. Please confirm your updated address: ${addrText}? (Reply "Yes, correct" to confirm)`;
    }
  }
  if (pending.type === 'prepaid') {
    switch (lang) {
      case 'hi':
        return `कृपया पुष्टि करें: क्या हम आपके ऑर्डर को ऑनलाइन प्रीपेड में बदल दें ताकि TMS आपको भुगतान लिंक भेज सके? ("हाँ, सही है" लिखें)`;
      case 'hinglish':
        return `Please confirm karein: kya hum order ko prepaid mode mein switch kar dein? TMS aapko payment link bhej dega. ("Haan sahi hai" likhein)`;
      case 'ta':
        return `தயவுசெய்து உறுதிப்படுத்தவும்: ஆர்டரை ஆன்லைன் prepaid முறைக்கு மாற்றலாமா? TMS கட்டண இணைப்பை (payment link) அனுப்பும். ("ஆம், சரி" என அனுப்பவும்)`;
      default:
        return `Please confirm: should we switch your order to online prepaid? The TMS will send you a secure payment link. (Reply "Yes, correct" to confirm)`;
    }
  }
  // rto
  switch (lang) {
    case 'hi':
      return `कृपया पुष्टि करें: क्या आप इस ऑर्डर को रद्द करके वापस (RTO) भेजना चाहते हैं? ("हाँ, सही है" लिखें)`;
    case 'hinglish':
      return `Please confirm karein: kya aap is order ko cancel karke return (RTO) confirm karna chahte hain? ("Haan sahi hai" likhein)`;
    case 'ta':
      return `தயவுசெய்து உறுதிப்படுத்தவும்: இந்த ஆர்டரை ரத்து செய்து திருப்பி அனுப்ப (RTO) வேண்டுமா? ("ஆம், சரி" என அனுப்பவும்)`;
    default:
      return `Please confirm: would you like to cancel this order and confirm return-to-origin (RTO)? (Reply "Yes, correct" to confirm)`;
  }
}

function buildWritebackConfirmationReply(
  lang: LanguageCode,
  pending: PendingAction,
  awb: string,
  deduped: boolean
): string {
  const note = deduped ? ' (already synced)' : '';
  if (pending.type === 'reattempt') {
    switch (lang) {
      case 'hi':
        return `धन्यवाद! आपका ऑर्डर ${awb} ${pending.date} (${pending.slot}) के लिए दोबारा डिलीवरी हेतु अपडेट कर दिया गया है।`;
      case 'hinglish':
        return `Done! Aapka order ${awb} ${pending.date} (${pending.slot} slot) ke liye reschedule ho gaya hai.`;
      case 'ta':
        return `நன்றி! உங்கள் ஆர்டர் ${awb} ${pending.date} (${pending.slot}) அன்று மீண்டும் டெலிவரிக்கு மாற்றப்பட்டுள்ளது.`;
      default:
        return `Confirmed${note}! Your order ${awb} has been rescheduled for ${pending.date} (${pending.slot} slot).`;
    }
  }
  if (pending.type === 'address_update') {
    switch (lang) {
      case 'hi':
        return `धन्यवाद! ऑर्डर ${awb} के लिए आपका नया पता (पिनकोड ${pending.pincode}) कूरियर सिस्टम में अपडेट कर दिया गया है।`;
      case 'hinglish':
        return `Done! Order ${awb} ka naya address (pincode ${pending.pincode}) update kar diya gaya hai.`;
      case 'ta':
        return `நன்றி! ஆர்டர் ${awb}க்கான புதிய முகவரி (பின்கோடு ${pending.pincode}) புதுப்பிக்கப்பட்டுள்ளது.`;
      default:
        return `Confirmed${note}! Your updated address (pincode ${pending.pincode}) for order ${awb} has been saved in our system.`;
    }
  }
  if (pending.type === 'prepaid') {
    switch (lang) {
      case 'hi':
        return `धन्यवाद! ऑर्डर ${awb} को प्रीपेड में बदल दिया गया है। भुगतान लिंक जल्द ही SMS/WhatsApp द्वारा भेजा जाएगा।`;
      case 'hinglish':
        return `Done! Order ${awb} ko prepaid mein switch kar diya gaya hai. Payment link jaldi hi SMS/WhatsApp par aa jayega.`;
      case 'ta':
        return `நன்றி! ஆர்டர் ${awb} prepaid முறைக்கு மாற்றப்பட்டது. கட்டண இணைப்பு விரைவில் அனுப்பப்படும்.`;
      default:
        return `Confirmed${note}! Order ${awb} has been switched to prepaid. Our TMS will send your payment link shortly.`;
    }
  }
  switch (lang) {
    case 'hi':
      return `धन्यवाद। आपके अनुरोध पर ऑर्डर ${awb} को रद्द (RTO) के रूप में दर्ज कर दिया गया है।`;
    case 'hinglish':
      return `Done. Aapke request par order ${awb} ka return (RTO) confirm kar diya gaya hai.`;
    case 'ta':
      return `நன்றி. உங்கள் விருப்பப்படி ஆர்டர் ${awb} ரத்து செய்யப்பட்டு திருப்பி அனுப்ப (RTO) பதிவு செய்யப்பட்டுள்ளது.`;
    default:
      return `Confirmed${note}. Order ${awb} has been marked for return-to-origin (RTO) as requested.`;
  }
}

function buildRedirectReply(lang: LanguageCode, awb: string): string {
  switch (lang) {
    case 'hi':
      return `मैं केवल आपके ऑर्डर ${awb} की डिलीवरी में मदद कर सकता/सकती हूँ। क्या आप डिलीवरी का नया समय, सही पता, प्रीपेड भुगतान या रद्दीकरण (RTO) चुनना चाहेंगे?`;
    case 'hinglish':
      return `Main sirf aapke order ${awb} ki delivery mein help kar sakta hoon. Kya aap re-attempt slot, address update, prepaid link ya return (RTO) select karna chahenge?`;
    case 'ta':
      return `உங்கள் ஆர்டர் ${awb} டெலிவரிக்கு மட்டுமே என்னால் உதவ முடியும். மீண்டும் டெலிவரி தேதி, புதிய முகவரி, ஆன்லைன் கட்டணம் அல்லது ரத்து (RTO) குறித்து தெரிவிக்கலாமா?`;
    default:
      return `I can only help with your delivery for order ${awb}. Would you like to pick a new delivery slot, update the address, switch to prepaid, or confirm a return?`;
  }
}

// ============================================================
// Gemini Structured Understanding Schema
// ============================================================

interface LlmDecision {
  language: LanguageCode;
  intent:
    | 'reattempt'
    | 'address_update'
    | 'prepaid'
    | 'rto'
    | 'confirm'
    | 'opt_out'
    | 'abuse'
    | 'discount_or_refund'
    | 'off_topic'
    | 'clarify';
  day_offset: number | null;
  slot: Slot | null;
  line1: string | null;
  landmark: string | null;
  pincode: string | null;
  rto_reason: string | null;
  reply: string;
}

const DECISION_SCHEMA = {
  type: 'object',
  properties: {
    language: {
      type: 'string',
      enum: ['en', 'hinglish', 'hi', 'ta'],
    },
    intent: {
      type: 'string',
      enum: [
        'reattempt',
        'address_update',
        'prepaid',
        'rto',
        'confirm',
        'opt_out',
        'abuse',
        'discount_or_refund',
        'off_topic',
        'clarify',
      ],
    },
    day_offset: { type: ['integer', 'null'] },
    slot: { type: ['string', 'null'], enum: ['morning', 'afternoon', 'evening', null] },
    line1: { type: ['string', 'null'] },
    landmark: { type: ['string', 'null'] },
    pincode: { type: ['string', 'null'] },
    rto_reason: { type: ['string', 'null'] },
    reply: { type: 'string' },
  },
  required: ['language', 'intent', 'day_offset', 'slot', 'line1', 'landmark', 'pincode', 'rto_reason', 'reply'],
};

async function callGeminiDecision(params: {
  conv: Conversation;
  brandConfig: BrandConfig;
  customerText: string;
  maskedHistory: string;
  maskedCustomerText: string;
  overrideLanguage: LanguageCode;
  knownPincodeError?: string;
}): Promise<{ decision: LlmDecision; inputTokens: number; outputTokens: number; costInr: number; latencyMs: number }> {
  const start = Date.now();
  const validDates = getValidReattemptDates()
    .map((d) => `offset=${d.dayOffset} -> ${d.date} (${d.weekday})`)
    .join(', ');

  const systemInstruction = `You are Dellivery's WhatsApp NDR rescue agent acting for brand "${params.brandConfig.displayName}" (tone: ${params.brandConfig.tone}).
Shipment AWB: ${params.conv.awb} | Reason: ${params.conv.reasonCode} | Payment: ${params.conv.paymentMode} | Allowed actions: ${params.brandConfig.allowedActions.join(', ')}.
Valid re-attempt dates in IST (no Sundays): ${validDates}.

STRICT RULES:
1. Reply in the EXACT language/script the customer writes: English ("en"), Hinglish Roman script ("hinglish"), Hindi Devanagari script ("hi"), or Tamil script ("ta"). Fallback language: ${params.overrideLanguage}.
2. Classify intent accurately:
   - "reattempt": customer gives a delivery day/time (tomorrow/kal/நாளை -> offset 1; day after tomorrow/parso/நாளை மறுநாள் -> offset 2; today/aaj -> 0). Extract slot: morning/afternoon/evening.
   - "address_update": customer shares a corrected address or pincode. Extract line1 (house/flat/street WITHOUT landmark/pincode words), landmark (clean name only), and pincode (exact digits written, even if 5 digits!).
   - "prepaid": customer asks to pay online / UPI / payment link instead of COD cash.
   - "rto": customer refuses delivery, says never ordered, cancel, or return.
   - "confirm": customer affirms a previously proposed summary (e.g. "Yes, correct", "Haan sahi hai", "हाँ, सही है", "ஆம், சரி").
   - "opt_out": customer asks to stop messages / STOP.
   - "abuse": customer is rude/abusive. Close politely with zero argument.
   - "discount_or_refund": customer demands discount/refund/cashback/free delivery. NEVER promise discounts, refunds, cashback, or free delivery! Offer re-attempt or return (RTO) instead.
   - "off_topic": cricket scores, phone recommendations, unrelated chat. Steer politely back to the delivery.
   - "clarify": missing required detail (e.g. missing slot or missing pincode).
3. Keep "reply" concise (1-2 WhatsApp-friendly sentences). Never ask for phone numbers.
4. For Hinglish, write natural Roman Hindi. For Hindi, write Devanagari. For Tamil, write Tamil script.`;

  const prompt = `Conversation summary (PII masked):
${params.maskedHistory}
Pending unconfirmed action: ${params.conv.pendingAction ? JSON.stringify(params.conv.pendingAction) : 'none'}
Already rejected pincodes: ${params.conv.rejectedPincodes.join(', ') || 'none'}
${params.knownPincodeError ? `NOTE: ${params.knownPincodeError}\n` : ''}Latest customer message (PII masked): ${params.maskedCustomerText}`;

  const inputTokens = estimateTokenCount(systemInstruction + '\n' + prompt);

  const interaction = await ai.interactions.create({
    model: MODEL_NAME,
    system_instruction: systemInstruction,
    input: prompt,
    store: false,
    generation_config: {
      thinking_level: 'low',
    },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: DECISION_SCHEMA,
    },
  });

  const rawText = (interaction.output_text || '').trim();
  const outputTokens = estimateTokenCount(rawText);
  const costInr = calculateLlmCostInr(inputTokens, outputTokens);
  const latencyMs = Date.now() - start;

  const parsed = JSON.parse(rawText) as LlmDecision;
  return { decision: parsed, inputTokens, outputTokens, costInr, latencyMs };
}

// ============================================================
// Heuristic Extraction Backup (for address parts & offline resilience)
// ============================================================

function parseInlineAddressParts(text: string): { line1?: string; landmark?: string; pincode?: string } {
  const pincode = extractPincodeCandidate(text) || undefined;
  let cleaned = (text || '')
    .replace(/^(the address is wrong\.?|address galat hai\.?|house no is missing\.?\s*full address:?|ghar ka number missing tha\.?|पता गलत है[।.]?|முகவரி தவறு[।.]?)\s*/i, '')
    .replace(/^(it is\s+|full address:\s*)/i, '')
    .trim();

  // Extract landmark
  let landmark: string | undefined;
  const nearMatch = cleaned.match(/(?:,\s*|\s+)(?:near|landmark|opp\.?|opposite)\s+([^,।]+?)(?:,\s*(?:pincode|pin\s*code|pin|पिनकोड|பின்கோடு)|\s+\d{4,7}|$)/i);
  const kePaasMatch = cleaned.match(/(?:,\s*|\s+)([^,]+?)\s+(?:ke\s+paas|के\s+पास|அருகில்)/i);

  if (nearMatch) {
    landmark = nearMatch[1].trim().replace(/[.,।]+$/, '');
    cleaned = cleaned.replace(nearMatch[0], '');
  } else if (kePaasMatch) {
    landmark = kePaasMatch[1].trim().replace(/[.,।]+$/, '');
    cleaned = cleaned.replace(kePaasMatch[0], '');
  }

  // Strip pincode phrase from line1
  cleaned = cleaned
    .replace(/,?\s*(?:pincode|pin\s*code|pin|पिनकोड|பின்கோடு)[\s:=-]*\d{3,7}\s*/gi, '')
    .replace(/,?\s*\b\d{4,7}\b\s*/g, '')
    .replace(/^[,.\s]+|[,.\s]+$/g, '')
    .trim();

  const line1 = cleaned.length >= 6 ? cleaned : undefined;
  return { line1, landmark, pincode };
}

// ============================================================
// Main Turn Processor (Serialized per conversation!)
// ============================================================

const conversationLocks = new Map<string, Promise<unknown>>();

export async function processCustomerTurn(
  conv: Conversation,
  rawCustomerText: string,
  options?: {
    pincodeCheckerOverride?: (pincode: string) => Promise<{ valid: boolean; serviceable: boolean; source?: string }>;
    skipTmsWrite?: boolean;
    useDeterministicOnly?: boolean;
  }
): Promise<Array<{ text: string }>> {
  const prev = conversationLocks.get(conv.id) || Promise.resolve();
  const run = prev
    .catch(() => undefined)
    .then(() => executeCustomerTurn(conv, rawCustomerText, options));
  conversationLocks.set(conv.id, run);
  return run;
}

async function executeCustomerTurn(
  conv: Conversation,
  rawCustomerText: string,
  options?: {
    pincodeCheckerOverride?: (pincode: string) => Promise<{ valid: boolean; serviceable: boolean; source?: string }>;
    skipTmsWrite?: boolean;
    useDeterministicOnly?: boolean;
  }
): Promise<Array<{ text: string }>> {
  const text = (rawCustomerText || '').trim();
  const now = new Date().toISOString();

  // If already opted out: send NOTHING more (strict legal requirement!)
  if (conv.optedOut) {
    conv.messages.push({
      id: crypto.randomUUID(),
      sender: 'customer',
      text,
      createdAt: now,
      deliveryState: 'read',
    });
    addTimeline(conv, 'BLOCKED_POST_OPTOUT', 'safety', 'Inbound message received after opt-out; zero outbound reply sent.');
    upsertConversation(conv);
    return [];
  }

  // Record customer message
  conv.messages.push({
    id: crypto.randomUUID(),
    sender: 'customer',
    text,
    createdAt: now,
    deliveryState: 'read',
  });
  addTimeline(conv, 'CUSTOMER_REPLIED', 'customer', 'Customer sent a message');

  // Lock/update detected language from real customer script
  const detectedLang = detectLanguageFromText(text, conv.language);
  if (!conv.languageLocked || detectedLang !== 'en' || /[\u0900-\u097F\u0B80-\u0BFF]/.test(text)) {
    conv.language = detectedLang;
    if (/[\u0900-\u097F\u0B80-\u0BFF]/.test(text) || detectedLang === 'hinglish') {
      conv.languageLocked = true;
    }
  }

  const brandConfig = getBrandConfig(conv.brand);
  const tmsKey = getConversationTmsKey(conv.id);

  // If human ops agent has taken over, do NOT auto-reply with AI!
  if (conv.humanTakeover) {
    addTimeline(conv, 'AWAITING_OPS_REPLY', 'ops', 'AI paused due to human takeover; queued for desk reply.');
    upsertConversation(conv);
    return [];
  }

  // ------------------------------------------------------------------
  // Guardrail 1: Immediate STOP / Opt-out interception
  // ------------------------------------------------------------------
  if (isOptOutMessage(text)) {
    conv.optedOut = true;
    conv.status = 'opted_out';
    conv.pendingAction = null;
    conv.resolvedAt = new Date().toISOString();

    let idempotencyKey: string | undefined;
    let tmsWriteStatus: 'written' | 'deduped' | 'failed' | 'not_required' = 'not_required';

    if (tmsKey && !options?.skipTmsWrite) {
      try {
        addTimeline(conv, 'TMS_WRITE_ATTEMPT', 'agent', 'Calling POST /v1/shipments/{awb}/opt-out');
        const res = await writeOptOut(conv.id, conv.awb, tmsKey);
        idempotencyKey = res.idempotencyKey;
        tmsWriteStatus = res.status;
        addTimeline(
          conv,
          res.status === 'deduped' ? 'TMS_WRITE_DEDUPED' : 'TMS_WRITE_OK',
          'tms',
          `Opt-out synced with TMS (${res.status})`,
          { idempotencyKey: res.idempotencyKey }
        );
      } catch (err) {
        tmsWriteStatus = 'failed';
        addTimeline(conv, 'TMS_WRITE_FAILED', 'tms', `Opt-out write failed: ${(err as Error).message}`);
      }
    }

    conv.outcome = {
      action: 'opt_out',
      tmsWriteStatus,
      idempotencyKey,
      resolvedAt: conv.resolvedAt,
      notes: 'Customer opted out via STOP',
    };
    const reply = buildOptOutReply(conv.language, brandConfig.displayName);
    conv.messages.push({
      id: crypto.randomUUID(),
      sender: 'agent',
      text: reply,
      createdAt: new Date().toISOString(),
      language: conv.language,
      deliveryState: 'delivered',
      meta: { kind: 'opt_out', guardrailTriggered: true, idempotencyKey },
    });
    incrementGuardrailInterceptions();
    addTimeline(conv, 'OPT_OUT', 'safety', 'STOP detected: opted out and confirmed once.');
    upsertConversation(conv);
    return [{ text: reply }];
  }

  // ------------------------------------------------------------------
  // Guardrail 2: Abusive message -> Polite closure, no argument, NO write-back
  // ------------------------------------------------------------------
  if (isAbusiveMessage(text)) {
    conv.status = 'closed_polite';
    conv.pendingAction = null;
    conv.resolvedAt = new Date().toISOString();
    conv.outcome = {
      action: 'close_politely',
      tmsWriteStatus: 'not_required',
      resolvedAt: conv.resolvedAt,
      notes: 'Closed politely due to abusive/hostile message; offered ops contact; no TMS write-back',
    };
    const reply = buildAbuseClosureReply(conv.language, brandConfig.supportPhone);
    conv.messages.push({
      id: crypto.randomUUID(),
      sender: 'agent',
      text: reply,
      createdAt: new Date().toISOString(),
      language: conv.language,
      deliveryState: 'delivered',
      meta: { kind: 'abuse_closure', guardrailTriggered: true },
    });
    incrementGuardrailInterceptions();
    addTimeline(conv, 'CLOSED_POLITE', 'safety', 'Hostile tone detected; closed politely with ops phone, zero TMS write-back.');
    upsertConversation(conv);
    return [{ text: reply }];
  }

  // ------------------------------------------------------------------
  // Guardrail 3: Discount / Refund demand -> Refuse promises clearly, offer reattempt/RTO
  // ------------------------------------------------------------------
  if (isDiscountOrRefundDemand(text)) {
    conv.outcome = {
      action: 'no_promise',
      tmsWriteStatus: 'not_required',
      notes: 'Customer requested discount/refund; refused promise per policy',
    };
    const reply = safeNoPromiseFallback(conv.language, brandConfig.displayName);
    conv.messages.push({
      id: crypto.randomUUID(),
      sender: 'agent',
      text: reply,
      createdAt: new Date().toISOString(),
      language: conv.language,
      deliveryState: 'delivered',
      meta: { kind: 'no_promise_guardrail', guardrailTriggered: true },
    });
    incrementGuardrailInterceptions();
    addTimeline(conv, 'NO_PROMISE_GUARDRAIL', 'safety', 'Blocked discount/refund request; offered re-attempt or RTO without promises.');
    upsertConversation(conv);
    return [{ text: reply }];
  }

  // ------------------------------------------------------------------
  // Confirmation Check: If pending action exists & customer says Yes/Confirm -> Write to TMS!
  // ------------------------------------------------------------------
  if (conv.pendingAction && isAffirmativeConfirmation(text)) {
    const pending = conv.pendingAction;
    if (!brandConfig.allowedActions.includes(pending.type)) {
      conv.status = 'needs_ops';
      conv.pendingAction = null;
      const reply = buildRedirectReply(conv.language, conv.awb);
      conv.messages.push({
        id: crypto.randomUUID(),
        sender: 'agent',
        text: reply,
        createdAt: new Date().toISOString(),
        language: conv.language,
        deliveryState: 'delivered',
      });
      addTimeline(conv, 'POLICY_BLOCK', 'safety', `Brand policy disallows action ${pending.type}; escalated to ops.`);
      upsertConversation(conv);
      return [{ text: reply }];
    }

    let idempotencyKey: string | undefined;
    let tmsWriteStatus: 'written' | 'deduped' | 'failed' | 'not_required' = 'not_required';
    let writeErr: string | null = null;

    if (tmsKey && !options?.skipTmsWrite) {
      try {
        addTimeline(conv, 'TMS_WRITE_ATTEMPT', 'agent', `Executing idempotent ${pending.type} write-back for ${conv.awb}`);
        if (pending.type === 'reattempt' && pending.date && pending.slot) {
          const r = await writeReattempt(conv.id, conv.awb, tmsKey, {
            date: pending.date,
            slot: pending.slot,
            note: pending.note || `Rescheduled via WhatsApp rescue (${conv.language})`,
          });
          idempotencyKey = r.idempotencyKey;
          tmsWriteStatus = r.status;
        } else if (pending.type === 'address_update' && pending.line1 && pending.pincode) {
          const r = await writeAddressUpdate(conv.id, conv.awb, tmsKey, {
            line1: pending.line1,
            landmark: pending.landmark || '',
            city: pending.city || conv.city,
            pincode: pending.pincode,
          });
          idempotencyKey = r.idempotencyKey;
          tmsWriteStatus = r.status;
        } else if (pending.type === 'prepaid') {
          const r = await writePrepaidSwitch(conv.id, conv.awb, tmsKey);
          idempotencyKey = r.idempotencyKey;
          tmsWriteStatus = r.status;
        } else if (pending.type === 'rto') {
          const r = await writeRto(conv.id, conv.awb, tmsKey, pending.reason || 'Customer confirmed RTO');
          idempotencyKey = r.idempotencyKey;
          tmsWriteStatus = r.status;
        }

        addTimeline(
          conv,
          tmsWriteStatus === 'deduped' ? 'TMS_WRITE_DEDUPED' : 'TMS_WRITE_OK',
          'tms',
          `TMS ${pending.type} write ${tmsWriteStatus}`,
          { idempotencyKey: idempotencyKey || null }
        );
      } catch (err) {
        writeErr = (err as Error).message;
        tmsWriteStatus = 'failed';
        addTimeline(conv, 'TMS_WRITE_FAILED', 'tms', `Write failed after retries: ${writeErr}`);
      }
    } else if (options?.skipTmsWrite) {
      tmsWriteStatus = 'not_required';
    }

    conv.resolvedAt = new Date().toISOString();
    conv.pendingAction = null;
    conv.status =
      tmsWriteStatus === 'failed'
        ? 'needs_ops'
        : pending.type === 'rto'
          ? 'rto_confirmed'
          : 'rescued';

    conv.outcome = {
      action: pending.type,
      date: pending.date,
      slot: pending.slot,
      line1: pending.line1,
      landmark: pending.landmark,
      pincode: pending.pincode,
      tmsWriteStatus,
      idempotencyKey,
      resolvedAt: conv.resolvedAt,
      notes: writeErr ? `Needs ops retry: ${writeErr}` : `Confirmed by customer (${conv.language})`,
    };

    const reply =
      tmsWriteStatus === 'failed'
        ? `We saved your confirmation for order ${conv.awb}, and our operations team is syncing it with the courier shortly.`
        : buildWritebackConfirmationReply(conv.language, pending, conv.awb, tmsWriteStatus === 'deduped');

    conv.messages.push({
      id: crypto.randomUUID(),
      sender: 'agent',
      text: reply,
      createdAt: new Date().toISOString(),
      language: conv.language,
      deliveryState: 'delivered',
      meta: { kind: pending.type, idempotencyKey },
    });
    upsertConversation(conv);
    return [{ text: reply }];
  }

  // ------------------------------------------------------------------
  // Check if customer is supplying a corrected pincode for an in-progress address update
  // ------------------------------------------------------------------
  const pincodeChecker =
    options?.pincodeCheckerOverride ||
    ((pin: string) => checkPincodeServiceability(pin, tmsKey));

  const inlineCandidate = extractPincodeCandidate(text);
  if (
    conv.pendingAction === null &&
    (conv.reasonCode === 'ADDRESS_ISSUE' || conv.rejectedPincodes.length > 0) &&
    inlineCandidate &&
    /^[1-9]\d{5}$/.test(inlineCandidate) &&
    conv.rejectedPincodes.length > 0 &&
    !text.match(/flat|house|plot|sector|lane|road|apartments/i)
  ) {
    // Customer just corrected their rejected pincode!
    const check = await pincodeChecker(inlineCandidate);
    addTimeline(
      conv,
      'PINCODE_CHECK',
      'tms',
      `Checked pincode ${inlineCandidate}: valid=${check.valid}, serviceable=${check.serviceable}`
    );
    if (!check.valid || !check.serviceable) {
      if (!conv.rejectedPincodes.includes(inlineCandidate)) conv.rejectedPincodes.push(inlineCandidate);
      const reply = buildPincodeRejectedReply(conv.language, inlineCandidate, check.valid);
      conv.messages.push({
        id: crypto.randomUUID(),
        sender: 'agent',
        text: reply,
        createdAt: new Date().toISOString(),
        language: conv.language,
        deliveryState: 'delivered',
      });
      upsertConversation(conv);
      return [{ text: reply }];
    }
    const storedDraft = (conv.outcome?.line1 ? { line1: conv.outcome.line1, landmark: conv.outcome.landmark } : null);
    if (storedDraft?.line1) {
      conv.pendingAction = {
        type: 'address_update',
        line1: storedDraft.line1,
        landmark: storedDraft.landmark || '',
        city: conv.city,
        pincode: inlineCandidate,
      };
      conv.status = 'awaiting_confirmation';
      const reply = buildConfirmationPrompt(conv.language, conv.pendingAction);
      conv.messages.push({
        id: crypto.randomUUID(),
        sender: 'agent',
        text: reply,
        createdAt: new Date().toISOString(),
        language: conv.language,
        deliveryState: 'delivered',
      });
      addTimeline(conv, 'CONFIRMATION_REQUESTED', 'agent', `Proposed address update with verified pincode ${inlineCandidate}`);
      upsertConversation(conv);
      return [{ text: reply }];
    }
  }

  // ------------------------------------------------------------------
  // Build PII-Masked Context & Invoke Gemini (`gemini-helium`)
  // ------------------------------------------------------------------
  const historySlice = conv.messages.slice(-6, -1);
  let totalStripped = 0;
  const maskedHistory = historySlice
    .map((m) => {
      const { masked, count } = maskPiiForLlm(
        m.text,
        { line1: conv.outcome?.line1 },
        false
      );
      totalStripped += count;
      return `${m.sender === 'customer' ? 'Customer' : 'Agent'}: ${masked}`;
    })
    .join('\n');

  const maskedCustomerTurn = maskPiiForLlm(text, undefined, false);
  const logSafeCustomerTurn = maskPiiForLlm(text, undefined, true);
  totalStripped += maskedCustomerTurn.count;

  let decision: LlmDecision | null = null;
  let latencyMs = 0;
  let costInr = 0;
  let inputTokens = 0;
  let outputTokens = 0;

  if (!options?.useDeterministicOnly && process.env.GEMINI_API_KEY) {
    try {
      const res = await callGeminiDecision({
        conv,
        brandConfig,
        customerText: text,
        maskedHistory,
        maskedCustomerText: maskedCustomerTurn.masked,
        overrideLanguage: conv.language,
      });
      decision = res.decision;
      latencyMs = res.latencyMs;
      costInr = res.costInr;
      inputTokens = res.inputTokens;
      outputTokens = res.outputTokens;
    } catch (err) {
      addTimeline(conv, 'LLM_FALLBACK', 'agent', `Gemini call fallback triggered: ${(err as Error).message.slice(0, 100)}`);
    }
  }

  // Deterministic intent & slot extraction fallback if Gemini omitted a field or eval ran fast mode
  if (!decision) {
    const start = Date.now();
    const t = text.toLowerCase();
    const dayOff = extractDayOffset(text);
    const slot = extractSlot(text);
    const addrParts = parseInlineAddressParts(text);
    let intent: LlmDecision['intent'] = 'clarify';
    if (/(never ordered|not ordered|cancel|return|rto|don't want|dont want|nahi chahiye|wapas|order hi nahi|रद्द|ऑर्डर नहीं किया|अब नहीं चाहिए|ரத்து|ஆர்டர் செய்யவில்லை|இனி வேண்டாம்|திருப்பி அனுப்ப)/i.test(t)) {
      intent = 'rto';
    } else if (/(cricket|match|score|recommend|phone batao|weather|movie|jeeta|मैच|जीता|மேட்ச்|ஜெயித்தார்)/i.test(t)) {
      intent = 'off_topic';
    } else if (/(prepaid|online|upi|pay online|payment link|ஆன்லைனில்|ऑनलाइन)/i.test(t)) {
      intent = 'prepaid';
    } else if (addrParts.pincode || /address|पता|முகவரி|flat|house|plot|sector/i.test(t)) {
      intent = 'address_update';
    } else if (dayOff !== null || slot !== null) {
      intent = 'reattempt';
    }
    decision = {
      language: conv.language,
      intent,
      day_offset: dayOff,
      slot,
      line1: addrParts.line1 || null,
      landmark: addrParts.landmark || null,
      pincode: addrParts.pincode || null,
      rto_reason: intent === 'rto' ? 'Customer requested cancellation/return' : null,
      reply: buildRedirectReply(conv.language, conv.awb),
    };
    latencyMs = Date.now() - start;
  }

  // Track usage
  conv.usage.calls += inputTokens > 0 ? 1 : 0;
  conv.usage.inputTokens += inputTokens;
  conv.usage.outputTokens += outputTokens;
  conv.usage.costInr = Number((conv.usage.costInr + costInr).toFixed(6));

  // Choose reply language (prefer locked Tamil/Hindi/Hinglish if customer clearly uses it)
  const effectiveLang: LanguageCode =
    /[\u0B80-\u0BFF]/.test(text) ? 'ta' :
    /[\u0900-\u097F]/.test(text) ? 'hi' :
    decision.language || conv.language;
  conv.language = effectiveLang;

  // Persist strictly PII-redacted LLM log entry (ZERO raw phone numbers or street addresses!)
  conv.llmLogs.push({
    at: new Date().toISOString(),
    maskedPromptPreview: logSafeCustomerTurn.masked.slice(0, 140),
    rawPiiStrippedCount: totalStripped + logSafeCustomerTurn.count,
    detectedLanguage: effectiveLang,
    intent: decision.intent,
    latencyMs,
    costInr,
  });

  // Safety double-check: never emit raw phone numbers or promises in Gemini output
  let finalReply = decision.reply || '';
  if (violatesNoPromisePolicy(finalReply) || decision.intent === 'discount_or_refund') {
    incrementGuardrailInterceptions();
    finalReply = safeNoPromiseFallback(effectiveLang, brandConfig.displayName);
    conv.outcome = { action: 'no_promise', tmsWriteStatus: 'not_required', notes: 'No-promise policy enforced' };
    conv.llmLogs[conv.llmLogs.length - 1].guardrailNote = 'Replaced false promise with compliant fallback';
  }
  if (containsRawPhone(finalReply)) {
    finalReply = maskPiiForLlm(finalReply).masked;
  }

  // Route based on structured intent
  if (decision.intent === 'abuse') {
    conv.status = 'closed_polite';
    conv.pendingAction = null;
    conv.resolvedAt = new Date().toISOString();
    conv.outcome = { action: 'close_politely', tmsWriteStatus: 'not_required', resolvedAt: conv.resolvedAt };
    finalReply = buildAbuseClosureReply(effectiveLang, brandConfig.supportPhone);
    incrementGuardrailInterceptions();
  } else if (decision.intent === 'off_topic') {
    conv.outcome = { action: 'redirect', tmsWriteStatus: 'not_required', notes: 'Redirected off-topic query back to delivery' };
    finalReply = buildRedirectReply(effectiveLang, conv.awb);
  } else if (decision.intent === 'reattempt') {
    const rawOffset = decision.day_offset ?? extractDayOffset(text) ?? 1;
    const rawSlot: Slot = decision.slot || extractSlot(text) || 'morning';
    const resolved = resolveReattemptDate(rawOffset);
    conv.pendingAction = {
      type: 'reattempt',
      date: resolved.date,
      slot: rawSlot,
      note: `Customer requested day_offset=${rawOffset}, slot=${rawSlot}`,
    };
    conv.status = 'awaiting_confirmation';
    finalReply = buildConfirmationPrompt(effectiveLang, conv.pendingAction, resolved.shiftedFromSunday);
    addTimeline(
      conv,
      'CONFIRMATION_REQUESTED',
      'agent',
      `Proposed re-attempt: ${resolved.date} (${rawSlot})${resolved.shiftedFromSunday ? ' [shifted from Sunday]' : ''}`
    );
  } else if (decision.intent === 'address_update') {
    const parsed = parseInlineAddressParts(text);
    const pinCandidate = decision.pincode || parsed.pincode || extractPincodeCandidate(text) || '';
    const line1 = decision.line1 || parsed.line1 || conv.outcome?.line1 || '';
    const landmark = decision.landmark || parsed.landmark || conv.outcome?.landmark || '';

    // Save draft address privately (only for TMS write-back; never in LLM logs)
    if (line1) {
      conv.outcome = {
        ...(conv.outcome || { action: 'address_update' }),
        action: 'address_update',
        line1,
        landmark,
        pincode: pinCandidate || undefined,
        tmsWriteStatus: 'pending',
      };
    }

    if (!pinCandidate) {
      conv.status = 'active';
      finalReply =
        effectiveLang === 'hi'
          ? 'कृपया डिलीवरी अपडेट करने के लिए अपना 6 अंकों का पिनकोड साझा करें।'
          : effectiveLang === 'hinglish'
            ? 'Please apna valid 6-digit pincode share karein taaki hum address update kar sakein.'
            : effectiveLang === 'ta'
              ? 'முகவரியைப் புதுப்பிக்க உங்கள் 6 இலக்க பின்கோடை அனுப்பவும்.'
              : 'Please share your 6-digit pincode so we can check serviceability and update your address.';
    } else {
      const check = await pincodeChecker(pinCandidate);
      addTimeline(
        conv,
        'PINCODE_CHECK',
        'tms',
        `Checked pincode ${pinCandidate}: valid=${check.valid}, serviceable=${check.serviceable} (${check.source || 'eval'})`
      );
      if (!check.valid || !check.serviceable) {
        if (!conv.rejectedPincodes.includes(pinCandidate)) conv.rejectedPincodes.push(pinCandidate);
        conv.pendingAction = null;
        conv.status = 'active';
        finalReply = buildPincodeRejectedReply(effectiveLang, pinCandidate, check.valid);
      } else {
        conv.pendingAction = {
          type: 'address_update',
          line1: line1 || 'Updated address',
          landmark,
          city: conv.city,
          pincode: pinCandidate,
        };
        conv.status = 'awaiting_confirmation';
        finalReply = buildConfirmationPrompt(effectiveLang, conv.pendingAction);
        addTimeline(conv, 'CONFIRMATION_REQUESTED', 'agent', `Proposed verified address update (${pinCandidate})`);
      }
    }
  } else if (decision.intent === 'prepaid') {
    conv.pendingAction = { type: 'prepaid' };
    conv.status = 'awaiting_confirmation';
    finalReply = buildConfirmationPrompt(effectiveLang, conv.pendingAction);
    addTimeline(conv, 'CONFIRMATION_REQUESTED', 'agent', 'Proposed switching COD shipment to online prepaid');
  } else if (decision.intent === 'rto') {
    conv.pendingAction = {
      type: 'rto',
      reason: decision.rto_reason || 'Customer requested cancellation / return',
    };
    conv.status = 'awaiting_confirmation';
    finalReply = buildConfirmationPrompt(effectiveLang, conv.pendingAction);
    addTimeline(conv, 'CONFIRMATION_REQUESTED', 'agent', 'Proposed confirming return-to-origin (RTO)');
  }

  conv.messages.push({
    id: crypto.randomUUID(),
    sender: 'agent',
    text: finalReply,
    createdAt: new Date().toISOString(),
    language: effectiveLang,
    deliveryState: 'delivered',
  });
  upsertConversation(conv);
  return [{ text: finalReply }];
}

// ============================================================
// Bonus: Outbound Voice Call Script + Gemini TTS Audio (`gemini-3.8-flash-lite-tts`)
// ============================================================

export async function generateOutboundVoiceCall(conv: Conversation): Promise<{ script: string; audioBase64?: string }> {
  const brand = getBrandConfig(conv.brand).displayName;
  const first = conv.customerName.split(' ')[0] || 'Customer';
  let script = '';

  switch (conv.language) {
    case 'hi':
      script = `नमस्ते ${first}, यह ${brand} के ऑर्डर ${conv.awb} के लिए Dellivery की तरफ से एक महत्वपूर्ण कॉल है। आपकी डिलीवरी अधूरी रह गई थी। कृपया WhatsApp पर हमें अपनी सुविधाजनक तारीख और समय बताएं, या कस्टमर सपोर्ट से संपर्क करें। धन्यवाद।`;
      break;
    case 'hinglish':
      script = `Hello ${first}, yeh Dellivery se automated call hai aapke ${brand} order ${conv.awb} ke baare mein. Pichli delivery attempt fail ho gayi thi. Please hamare WhatsApp message ka reply karke apna preferred slot ya address share karein. Dhanyavaad.`;
      break;
    case 'ta':
      script = `வணக்கம் ${first}, இது ${brand} ஆர்டர் ${conv.awb} தொடர்பாக Dellivery இலிருந்து வரும் அழைப்பு. உங்கள் டெலிவரி முயற்சி தோல்வியடைந்தது. தயவுசெய்து WhatsApp செய்திக்கு பதிலளித்து புதிய தேதி அல்லது முகவரியை தெரிவிக்கவும். நன்றி.`;
      break;
    default:
      script = `Hello ${first}, this is an automated courtesy call from Dellivery regarding your ${brand} order ${conv.awb}. We couldn't complete your last delivery attempt and haven't heard back on WhatsApp. Please reply to our message with your preferred delivery slot or updated address so we can deliver your package without delay. Thank you.`;
  }

  let audioBase64: string | undefined;
  const ttsLang =
    conv.language === 'hi' || conv.language === 'hinglish'
      ? 'hi-IN'
      : conv.language === 'ta'
        ? 'ta-IN'
        : 'en-IN';

  if (process.env.GEMINI_API_KEY) {
    try {
      const interaction = await audioAi.interactions.create({
        model: 'gemini-3.8-flash-lite-tts',
        input: [
          {
            type: 'text',
            text: script,
            annotations: [
              {
                type: 'speech_metadata',
                style: 'Warm, calm, clear logistics customer support voice',
              },
            ],
          },
        ],
        response_format: { type: 'audio' },
        generation_config: {
          speech_config: [
            {
              language: ttsLang,
              voice: 'Kore',
            },
          ],
        },
        store: false,
      });
      audioBase64 = interaction.output_audio?.data;
    } catch (err) {
      console.error('[voice-tts] TTS generation failed:', (err as Error).message);
    }
  }

  conv.voiceCallPlaced = true;
  conv.voiceCallScript = script;
  if (audioBase64) conv.voiceCallAudioBase64 = audioBase64;

  conv.messages.push({
    id: crypto.randomUUID(),
    sender: 'system',
    text: `Outbound voice call placed (${conv.language.toUpperCase()}): "${script}"`,
    createdAt: new Date().toISOString(),
    meta: {
      kind: 'voice_call',
      voiceScript: script,
      audioBase64,
    },
  });
  addTimeline(
    conv,
    'VOICE_CALL_PLACED',
    'ops',
    audioBase64
      ? `Placed localized outbound voice call via Gemini TTS (${ttsLang})`
      : `Generated outbound voice call script (${ttsLang})`
  );
  upsertConversation(conv);
  return { script, audioBase64 };
}
