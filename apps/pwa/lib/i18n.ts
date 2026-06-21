/**
 * Onboarding string dictionary (DESIGN.md §3). English is the DEFAULT; Tamil is
 * an opt-in chosen at the splash. A flat en/ta map — no heavy i18n framework, per
 * scope. Anek covers both scripts so the language switch is a content choice.
 *
 * The DPDP consent copy is verbatim from the mock (DESIGN.md §6 / step-5); the
 * English string is the canonical legal copy and must not be paraphrased.
 */

export type Lang = "en" | "ta";

export const LANGS: readonly Lang[] = ["en", "ta"];
export const DEFAULT_LANG: Lang = "en";

export function isLang(v: unknown): v is Lang {
  return v === "en" || v === "ta";
}

type Dict = Record<string, string>;

const en: Dict = {
  // splash
  splash_tag: "5 minutes. Real money.",
  splash_sub: "Paid to your UPI the moment you finish.",
  lang_english: "English",
  lang_tamil: "தமிழ்",
  sidira_lockup: "ஒரு Sidira தயாரிப்பு · A Sidira product",
  splash_cta: "Get started",
  // phone
  phone_eyebrow: "Step 1 of 4 · Phone",
  phone_title: "Your phone number",
  phone_sub: "We'll send a code on WhatsApp to verify it's you.",
  phone_label: "Mobile number",
  phone_placeholder: "98765 43210",
  phone_invalid: "Enter a valid 10-digit Indian mobile number.",
  phone_cta: "Send code",
  // otp
  otp_eyebrow: "Step 2 of 4 · Verify",
  otp_title: "Enter the code",
  otp_sub_prefix: "Sent on WhatsApp to",
  otp_resend_in: "Resend code in",
  otp_resend: "Resend code",
  otp_trust: "WhatsApp verification by Senu",
  otp_cta: "Verify",
  otp_wrong: "That code isn't right. Try again.",
  otp_expired: "That code expired. Request a new one.",
  otp_too_many: "Too many tries. Request a new code.",
  // college
  college_eyebrow: "Step 3 of 4 · About you",
  college_title: "College details",
  college_sub: "Used to verify you're a TN student. Never shared.",
  college_name_label: "College name",
  college_name_placeholder: "Anna University, Guindy",
  college_type_label: "Type",
  type_engineering: "Engineering",
  type_arts: "Arts & Science",
  type_other: "Other",
  college_year_label: "Year",
  college_city_label: "City",
  college_city_placeholder: "Chennai",
  college_cta: "Continue",
  year_option: "Year",
  // upi + consent
  upi_eyebrow: "Step 4 of 4 · Get paid",
  upi_title: "Your UPI ID",
  upi_label: "UPI ID",
  upi_placeholder: "yourname@bank",
  upi_invalid: "Enter a valid UPI ID (e.g. yourname@okhdfc).",
  upi_money_here: "Your money comes here",
  upi_razorpay: "Razorpay secured · encrypted payout rails",
  consent_copy:
    "I am 18 or older and consent to Senu processing my data under the DPDP Act, 2023, for behavioral research, anonymized before any export.",
  consent_required: "Please confirm you are 18+ and consent to continue.",
  onboard_cta: "Finish & start earning",
  onboard_conflict_phone: "This phone is already registered.",
  onboard_conflict_vpa: "This UPI ID is already in use.",
  // home
  home_greeting: "Welcome",
  home_balance_label: "Your balance",
  home_passbook_empty: "No earnings yet — your paid tasks will show here.",
  home_tasks_coming: "Tasks are coming soon. We'll notify you on WhatsApp.",
  nav_tasks: "Tasks",
  nav_earnings: "Earnings",
  nav_profile: "Profile",
  // generic
  back: "Back",
  loading: "Please wait…",
  error_generic: "Something went wrong. Try again.",
};

const ta: Dict = {
  splash_tag: "5 நிமிடம். உண்மையான பணம்.",
  splash_sub: "முடித்த நொடியில் உங்கள் UPI-க்கு பணம்.",
  lang_english: "English",
  lang_tamil: "தமிழ்",
  sidira_lockup: "ஒரு Sidira தயாரிப்பு · A Sidira product",
  splash_cta: "தொடங்கு",
  phone_eyebrow: "படி 1 / 4 · தொலைபேசி",
  phone_title: "உங்கள் தொலைபேசி எண்",
  phone_sub: "நீங்கள்தான் என்பதை உறுதிசெய்ய WhatsApp-இல் குறியீடு அனுப்புவோம்.",
  phone_label: "மொபைல் எண்",
  phone_placeholder: "98765 43210",
  phone_invalid: "சரியான 10-இலக்க இந்திய மொபைல் எண்ணை உள்ளிடவும்.",
  phone_cta: "குறியீடு அனுப்பு",
  otp_eyebrow: "படி 2 / 4 · சரிபார்ப்பு",
  otp_title: "குறியீட்டை உள்ளிடவும்",
  otp_sub_prefix: "WhatsApp-இல் அனுப்பப்பட்டது",
  otp_resend_in: "மீண்டும் அனுப்ப",
  otp_resend: "மீண்டும் அனுப்பு",
  otp_trust: "Senu மூலம் WhatsApp சரிபார்ப்பு",
  otp_cta: "சரிபார்",
  otp_wrong: "குறியீடு தவறானது. மீண்டும் முயற்சிக்கவும்.",
  otp_expired: "குறியீடு காலாவதியானது. புதிய ஒன்றைக் கேட்கவும்.",
  otp_too_many: "அதிக முயற்சிகள். புதிய குறியீட்டைக் கேட்கவும்.",
  college_eyebrow: "படி 3 / 4 · உங்களைப் பற்றி",
  college_title: "கல்லூரி விவரங்கள்",
  college_sub: "நீங்கள் தமிழ்நாடு மாணவர் என உறுதிசெய்ய. பகிரப்படாது.",
  college_name_label: "கல்லூரி பெயர்",
  college_name_placeholder: "அண்ணா பல்கலைக்கழகம், கிண்டி",
  college_type_label: "வகை",
  type_engineering: "பொறியியல்",
  type_arts: "கலை & அறிவியல்",
  type_other: "மற்றவை",
  college_year_label: "ஆண்டு",
  college_city_label: "நகரம்",
  college_city_placeholder: "சென்னை",
  college_cta: "தொடரவும்",
  year_option: "ஆண்டு",
  upi_eyebrow: "படி 4 / 4 · பணம் பெறு",
  upi_title: "உங்கள் UPI ஐடி",
  upi_label: "UPI ஐடி",
  upi_placeholder: "yourname@bank",
  upi_invalid: "சரியான UPI ஐடியை உள்ளிடவும் (எ.கா. yourname@okhdfc).",
  upi_money_here: "உங்கள் பணம் இங்கே வரும்",
  upi_razorpay: "Razorpay பாதுகாப்பு · குறியாக்கப்பட்ட பணப் பாதைகள்",
  // Consent copy is the canonical English legal text in BOTH modes (the act is
  // English-named); a Tamil gloss precedes it so the meaning is clear.
  consent_copy:
    "எனக்கு 18 வயது அல்லது அதற்கு மேல் — I am 18 or older and consent to Senu processing my data under the DPDP Act, 2023, for behavioral research, anonymized before any export.",
  consent_required: "தொடர 18+ மற்றும் ஒப்புதலை உறுதிப்படுத்தவும்.",
  onboard_cta: "முடித்து சம்பாதிக்கத் தொடங்கு",
  onboard_conflict_phone: "இந்த தொலைபேசி ஏற்கனவே பதிவு செய்யப்பட்டுள்ளது.",
  onboard_conflict_vpa: "இந்த UPI ஐடி ஏற்கனவே பயன்பாட்டில் உள்ளது.",
  home_greeting: "வரவேற்பு",
  home_balance_label: "உங்கள் இருப்பு",
  home_passbook_empty: "இன்னும் வருமானம் இல்லை — பணம் பெற்ற பணிகள் இங்கே தெரியும்.",
  home_tasks_coming: "பணிகள் விரைவில். WhatsApp-இல் தெரிவிப்போம்.",
  nav_tasks: "பணிகள்",
  nav_earnings: "வருமானம்",
  nav_profile: "சுயவிவரம்",
  back: "பின்",
  loading: "காத்திருக்கவும்…",
  error_generic: "ஏதோ தவறு. மீண்டும் முயற்சிக்கவும்.",
};

const dicts: Record<Lang, Dict> = { en, ta };

export type StringKey = keyof typeof en;

/** Translate a key for a language, falling back to English then the key itself. */
export function t(lang: Lang, key: StringKey): string {
  return dicts[lang]?.[key] ?? en[key] ?? String(key);
}

/** A bound translator for a chosen language. */
export function translator(lang: Lang): (key: StringKey) => string {
  return (key) => t(lang, key);
}
