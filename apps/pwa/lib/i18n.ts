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
  // splash — "The Seal" redesign (mock screen 01: proof before the ask).
  // The headline splits so "human judgment" can be marigold-accented inline.
  splash_headline_lead: "Real money for real ",
  splash_headline_accent: "human judgment.",
  splash_headline_ta: "உண்மையான மனித முடிவுகளுக்கு பணம்",
  // three proof cards
  splash_proof_payout: "Instant UPI payout",
  splash_proof_nofee: "No joining fee",
  splash_proof_passbook: "Every ₹ in passbook",
  // sample receipt — labeled as an EXAMPLE of someone else's past payout (§9),
  // never a claim about the viewer's money.
  splash_receipt_example: "e.g.",
  splash_receipt_caption: "Example — a past payout to another student",
  splash_receipt_tag: "✓ Senu verified · paid",
  splash_receipt_to: "to priya@oksbi · 7 sec",
  splash_receipt_utr: "UTR 4421 8830 · 22 Jun",
  // PIN safety warning
  splash_pin_warning: "Senu will never ask for your UPI PIN.",
  splash_verify_cta: "Verify & earn",
  splash_brand_footer: "A SIDIRA PRODUCT",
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
  // build #8: SEPARATE, default-off WhatsApp alert opt-in + DPDP purpose notice.
  alerts_optin_copy: "Notify me on WhatsApp when new studies are available.",
  alerts_optin_notice:
    "Alerts are sent over WhatsApp (Meta acts as a processor). You can turn them off anytime — withdrawal is easy.",
  onboard_cta: "Finish & start earning",
  onboard_conflict_phone: "This phone is already registered.",
  onboard_conflict_vpa: "This UPI ID is already in use.",
  // issue #42: waitlist screen (shown when signups are over the admission cap)
  waitlist_eyebrow: "You're on the list",
  waitlist_title: "You're on the waitlist",
  waitlist_position_prefix: "You're",
  waitlist_position_suffix:
    "in line — we'll notify you on WhatsApp the moment a spot opens.",
  waitlist_sub:
    "We're letting students in a few at a time so every task is paid on time. Your spot is saved.",
  waitlist_no_upi_note:
    "We'll ask for your UPI ID when it's your turn — no need to add it yet.",
  waitlist_done_cta: "Got it",
  // home
  home_greeting: "Welcome",
  home_balance_label: "Your balance",
  home_passbook_empty: "No earnings yet — your paid tasks will show here.",
  home_tasks_coming: "Tasks are coming soon. We'll notify you on WhatsApp.",
  nav_tasks: "Tasks",
  nav_earnings: "Earnings",
  nav_profile: "Profile",
  // mock-02 tab bar labels (same tab contract, friendlier copy)
  nav_earn: "Earn",
  nav_passbook: "Passbook",
  nav_you: "You",
  // tasks / play loop
  tasks_title: "Tasks for you",
  tasks_empty: "No tasks right now — we'll notify you on WhatsApp when one's ready.",
  tasks_balance_today: "Today's balance",
  // feed header (mock 02) — paid money in payout-green (§9), earned in ink, a
  // verified-human credential chip in blue, and a section header that counts the
  // ready (non-full) opportunities.
  feed_paid_label: "Paid to you",
  feed_earned_label: "Earned",
  feed_upi_ready: "UPI ready · instant",
  feed_verified_human: "Verified Human",
  feed_section_paid: "Paid opportunities",
  feed_section_ready: "ready",
  feed_pays_instantly: "Pays instantly",
  feed_pay_bonus: "bonus",
  feed_pay_base: "base",
  // #129 — variable-payout (Beat the Clock) RANGE sub-label on the task card: the
  // ₹ a participant earns varies with play, so we show the floor + cap instead of a
  // flat "base". `{min}`/`{max}` are filled with the formatted ₹ floor + cap. Honest:
  // the floor is guaranteed, the cap is the hard cap the server clamps to (#113).
  feed_pay_range_sub: "guaranteed {min} · up to {max}",
  task_time_min: "min",
  task_full: "Full",
  task_full_msg:
    "This one's full — every spot's taken. We'll line up another for you.",
  task_bonus_chip: "bonus",
  brief_back: "Back to tasks",
  brief_earn_label: "Base reward",
  // #129 — on the brief, a variable-payout study labels the earn figure as a
  // guaranteed floor (the cap is shown alongside the range value).
  brief_earn_label_range: "Guaranteed reward",
  brief_earn_range_hint: "Play well and earn up to {max}.",
  brief_step_1: "The task opens inside Senu — your progress is saved by us.",
  brief_step_2: "Play it honestly. There's no right answer.",
  brief_step_3: "Finish to get paid straight to your UPI.",
  brief_start_cta: "Start",
  brief_bonus_label: "Extra bonus",
  brief_bonus_what:
    "This study adds an extra bonus on top of the base reward for thoughtful, careful play.",
  brief_bonus_how_label: "How to earn it",
  brief_bonus_how_1: "Read each question carefully before you answer.",
  brief_bonus_how_2: "Answer honestly — there's no right or wrong answer.",
  brief_bonus_how_3: "Take your time. Don't rush to finish.",
  runner_secured: "A SENU TASK · SECURED",
  runner_reward_reminder: "when you finish",
  runner_reward_locked: "Reward, locked until you finish",
  // #129 — variable-payout (Beat the Clock) wrapper copy. The header chip shows the
  // GUARANTEED floor (still locked until finish), and the footer line communicates
  // the upside: a guaranteed floor that can grow toward the cap by playing well. We
  // never show a single flat number for a BTC study. `{max}` is the formatted cap.
  runner_reward_range_reminder: "guaranteed — earn up to {max} by playing well",
  runner_reward_locked_range: "Guaranteed reward, locked until you finish",
  runner_progress_saved: "PROGRESS SAVED BY SENU",
  runner_close: "Close task",
  runner_done_cta: "I've finished — check my work",
  // FALLBACK finish CTA (#103 follow-up): shown when the grace timer un-locks the
  // button WITHOUT a `task_completed` message — the legit "iframe blocked → open in
  // a new tab → finish there" path, where the parent never hears completion. Framed
  // for that case and styled SECONDARY (subordinate to the genuine-completion
  // primary), so it never reads as a confident "you're done" CTA mid-task. Still
  // only POLLS (§8.1) — distinct copy from runner_done_cta on purpose.
  runner_done_cta_fallback: "Finished in another tab? Check my work",
  // Shown beneath the de-emphasised finish CTA while it is still locked (the task
  // hasn't signalled completion yet). Affordance only — the server stays the sole
  // payout authority (§8.1); this just tells the participant the button isn't dead.
  runner_finish_locked_hint: "Finish the task above to unlock",
  runner_trouble_loading: "Task not showing? Open it in a new tab ↗",
  // §8.1 honesty note (mock 03 .review): payout starts only AFTER acceptance —
  // the runner never pays, and there is no "right" answer.
  runner_quality_note:
    "Your answer is checked for completion quality. If accepted, payout starts instantly — there's no right answer.",
  checking_title: "Checking your work…",
  checking_sub: "Confirming with Senu. This takes a moment.",
  completion_pending_msg:
    "We haven't heard back from this task yet. Your spot is saved — start it again, or check back in a moment.",
  earned_title: "earned!",
  earned_on_its_way: "Money on its way to",
  earned_paid: "Paid to your UPI",
  earned_view_earnings: "View earnings",
  // Redesign "The Seal" (mock 04). HONEST §8.1 status: never "Paid" before confirmed.
  seal_verified_label: "Human verified",
  seal_status_sending: "Human verified · sending…",
  seal_status_landed: "Landed · your bank will confirm",
  seal_row_task: "Task",
  seal_row_status: "Status",
  seal_view_passbook: "View passbook",
  seal_trust_foot: "A Sidira product · razorpay · upi",
  earnings_title: "Earnings",
  earnings_total_earned: "Total earned",
  earnings_empty: "No earnings yet — finish a task and it shows here.",
  earnings_on_its_way: "on its way",
  earnings_available: "Available balance",
  // build #7: the effort-bonus leg in the passbook (ink until it settles, §9)
  earnings_bonus: "Effort bonus",
  earnings_bonus_held: "pending review",
  earnings_bonus_on_its_way: "bonus on its way",
  // PR6: Verified-Human Passbook (the pride screen). The credential card +
  // total block + per-row UTR + the colour legend.
  earnings_verified_human: "Verified Human",
  // "since" is appended only when a REAL member-since date is available (§9 honesty).
  earnings_since: "since",
  // Pride sentence — the {amt} is the total EARNED (incl. in-flight), shown in
  // ink/maroon, NOT payout-green (earned ≠ landed, §9). Bilingual on screen.
  earnings_pride: "Your verified human judgment has earned {amt}.",
  earnings_pride_ta: "உன் உண்மையான மனித முடிவுகள் {amt} சம்பாதிச்சிருக்கு.",
  // Total block — ONLY money that actually landed in the bank (payout-green, §9).
  earnings_total_paid: "Total · all paid to your UPI",
  // Passbook section header + per-row meta. "landed" tags a confirmed row that
  // carries a real UTR; "quality review" tags a pending row (no UTR yet).
  earnings_passbook: "Passbook",
  earnings_row_landed: "landed",
  earnings_row_review: "quality review",
  earnings_row_utr: "UTR",
  // Colour legend — phrased truthfully: only CONFIRMED rows carry a UTR.
  earnings_legend: "Green = landed in your bank. Gold = in review. Confirmed rows carry a UTR you can check yourself.",
  // profile (read-only standing record)
  profile_title: "Profile",
  profile_loading: "Loading your profile…",
  profile_error: "Couldn't load your profile. Try again.",
  profile_college: "College",
  profile_college_type: "Type",
  profile_year: "Year",
  profile_year_value: "Year {n}",
  profile_city: "City",
  profile_lang: "Language",
  profile_lang_en: "English",
  profile_lang_ta: "Tamil",
  profile_admission: "Status",
  profile_admission_admitted: "Active member",
  profile_admission_waitlisted: "On the waitlist",
  profile_alerts: "WhatsApp study alerts",
  profile_alerts_on: "On",
  profile_alerts_off: "Off",
  profile_trust: "Trust tier",
  profile_member_since: "Member since",
  profile_not_set: "Not set",
  // friendly trust-tier labels
  trust_new: "New",
  trust_trusted: "Trusted",
  trust_verified: "Verified",
  // sign out
  profile_signout: "Sign out",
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
  // splash — "The Seal" redesign (mock screen 01)
  splash_headline_lead: "உண்மையான ",
  splash_headline_accent: "மனித முடிவுகளுக்கு",
  splash_headline_ta: "உண்மையான மனித முடிவுகளுக்குப் பணம்",
  splash_proof_payout: "உடனடி UPI பணம்",
  splash_proof_nofee: "சேர கட்டணம் இல்லை",
  splash_proof_passbook: "ஒவ்வொரு ₹-ம் பாஸ்புக்கில்",
  // sample receipt — labeled as an உதாரணம் (example) of another student's payout (§9)
  splash_receipt_example: "உதா.",
  splash_receipt_caption: "உதாரணம் — மற்றொரு மாணவருக்கு முன்பு வழங்கப்பட்ட பணம்",
  splash_receipt_tag: "✓ Senu சரிபார்க்கப்பட்டது · செலுத்தப்பட்டது",
  splash_receipt_to: "priya@oksbi-க்கு · 7 வினாடி",
  splash_receipt_utr: "UTR 4421 8830 · 22 ஜூன்",
  splash_pin_warning: "Senu உங்கள் UPI PIN-ஐ ஒருபோதும் கேட்காது.",
  splash_verify_cta: "சரிபார்த்து சம்பாதி",
  splash_brand_footer: "ஒரு SIDIRA தயாரிப்பு",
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
  alerts_optin_copy: "புதிய ஆய்வுகள் கிடைக்கும்போது WhatsApp-இல் எனக்குத் தெரிவிக்கவும்.",
  alerts_optin_notice:
    "அறிவிப்புகள் WhatsApp வழியாக அனுப்பப்படும் (Meta ஒரு செயலாக்குநர்). எப்போது வேண்டுமானாலும் நிறுத்தலாம் — விலகுவது எளிது.",
  onboard_cta: "முடித்து சம்பாதிக்கத் தொடங்கு",
  onboard_conflict_phone: "இந்த தொலைபேசி ஏற்கனவே பதிவு செய்யப்பட்டுள்ளது.",
  onboard_conflict_vpa: "இந்த UPI ஐடி ஏற்கனவே பயன்பாட்டில் உள்ளது.",
  // issue #42: காத்திருப்புப் பட்டியல் (waitlist) திரை
  waitlist_eyebrow: "நீங்கள் பட்டியலில் உள்ளீர்கள்",
  waitlist_title: "நீங்கள் காத்திருப்புப் பட்டியலில் உள்ளீர்கள்",
  waitlist_position_prefix: "நீங்கள் வரிசையில்",
  waitlist_position_suffix:
    "ஆவது இடத்தில் — ஒரு இடம் கிடைத்ததும் WhatsApp-இல் தெரிவிப்போம்.",
  waitlist_sub:
    "ஒவ்வொரு பணியும் சரியான நேரத்தில் பணம் பெற, மாணவர்களை சிறிது சிறிதாக சேர்க்கிறோம். உங்கள் இடம் சேமிக்கப்பட்டுள்ளது.",
  waitlist_no_upi_note:
    "உங்கள் முறை வரும்போது UPI ஐடியைக் கேட்போம் — இப்போது சேர்க்க வேண்டாம்.",
  waitlist_done_cta: "சரி",
  home_greeting: "வரவேற்பு",
  home_balance_label: "உங்கள் இருப்பு",
  home_passbook_empty: "இன்னும் வருமானம் இல்லை — பணம் பெற்ற பணிகள் இங்கே தெரியும்.",
  home_tasks_coming: "பணிகள் விரைவில். WhatsApp-இல் தெரிவிப்போம்.",
  nav_tasks: "பணிகள்",
  nav_earnings: "வருமானம்",
  nav_profile: "சுயவிவரம்",
  // mock-02 tab bar labels
  nav_earn: "சம்பாதி",
  nav_passbook: "பாஸ்புக்",
  nav_you: "நீங்கள்",
  tasks_title: "உங்களுக்கான பணிகள்",
  tasks_empty: "இப்போது பணிகள் இல்லை — தயாராகும்போது WhatsApp-இல் தெரிவிப்போம்.",
  tasks_balance_today: "இன்றைய இருப்பு",
  // feed header (mock 02)
  feed_paid_label: "உங்களுக்கு வழங்கப்பட்டது",
  feed_earned_label: "சம்பாதித்தது",
  feed_upi_ready: "UPI தயார் · உடனடி",
  feed_verified_human: "சரிபார்க்கப்பட்ட மனிதர்",
  feed_section_paid: "பணம் தரும் வாய்ப்புகள்",
  feed_section_ready: "தயார்",
  feed_pays_instantly: "உடனடியாகப் பணம்",
  feed_pay_bonus: "போனஸ்",
  feed_pay_base: "அடிப்படை",
  feed_pay_range_sub: "உறுதி {min} · {max} வரை",
  task_time_min: "நிமிடம்",
  task_full: "நிரம்பியது",
  task_full_msg:
    "இது நிரம்பிவிட்டது — எல்லா இடங்களும் நிறைந்துவிட்டன. உங்களுக்காக மற்றொன்றை ஏற்பாடு செய்கிறோம்.",
  task_bonus_chip: "போனஸ்",
  brief_back: "பணிகளுக்கு திரும்பு",
  brief_earn_label: "அடிப்படை வெகுமதி",
  brief_earn_label_range: "உறுதியான வெகுமதி",
  brief_earn_range_hint: "நன்றாக விளையாடி {max} வரை சம்பாதியுங்கள்.",
  brief_step_1: "பணி Senu-க்குள் திறக்கும் — உங்கள் முன்னேற்றம் எங்களால் சேமிக்கப்படும்.",
  brief_step_2: "நேர்மையாக விளையாடுங்கள். சரியான பதில் இல்லை.",
  brief_step_3: "முடித்ததும் உங்கள் UPI-க்கு நேரடியாக பணம் பெறுங்கள்.",
  brief_start_cta: "தொடங்கு",
  brief_bonus_label: "கூடுதல் போனஸ்",
  brief_bonus_what:
    "கவனமாகவும் சிந்தித்தும் விளையாடினால், அடிப்படை வெகுமதிக்கு மேல் இந்தப் பணி கூடுதல் போனஸ் தரும்.",
  brief_bonus_how_label: "இதை எப்படிப் பெறுவது",
  brief_bonus_how_1: "ஒவ்வொரு கேள்வியையும் பதிலளிக்கும் முன் கவனமாகப் படியுங்கள்.",
  brief_bonus_how_2: "நேர்மையாகப் பதிலளியுங்கள் — சரி தவறு என்று எதுவும் இல்லை.",
  brief_bonus_how_3: "அவசரப்படாதீர்கள். நேரம் எடுத்துக் கொள்ளுங்கள்.",
  runner_secured: "ஒரு SENU பணி · பாதுகாப்பானது",
  runner_reward_reminder: "முடித்ததும்",
  runner_reward_locked: "வெகுமதி — முடிக்கும் வரை பூட்டப்பட்டுள்ளது",
  runner_reward_range_reminder: "உறுதி — நன்றாக விளையாடி {max} வரை சம்பாதியுங்கள்",
  runner_reward_locked_range: "உறுதியான வெகுமதி — முடிக்கும் வரை பூட்டப்பட்டுள்ளது",
  runner_progress_saved: "முன்னேற்றம் SENU-வால் சேமிக்கப்பட்டது",
  runner_close: "பணியை மூடு",
  runner_done_cta: "முடித்துவிட்டேன் — என் வேலையைச் சரிபார்",
  // DRAFT Tamil translation — needs native-speaker review (matches the en authority
  // "Finished in another tab? Check my work"; the new-tab fallback finish CTA, #103).
  runner_done_cta_fallback: "வேறு தாவலில் முடித்தீர்களா? என் வேலையைச் சரிபார்",
  runner_finish_locked_hint: "திறக்க மேலே உள்ள பணியை முடியுங்கள்",
  runner_trouble_loading: "பணி தெரியவில்லையா? புதிய தாவலில் திற ↗",
  runner_quality_note:
    "உங்கள் பதில் முழுமை தரத்திற்காகச் சரிபார்க்கப்படும். ஏற்கப்பட்டால், பணம் உடனடியாகத் தொடங்கும் — சரியான பதில் என்று எதுவும் இல்லை.",
  checking_title: "உங்கள் வேலையைச் சரிபார்க்கிறோம்…",
  checking_sub: "Senu உடன் உறுதிசெய்கிறோம். சிறிது நேரம் ஆகும்.",
  completion_pending_msg:
    "இந்தப் பணியிலிருந்து இன்னும் பதில் வரவில்லை. உங்கள் இடம் சேமிக்கப்பட்டுள்ளது — மீண்டும் தொடங்குங்கள், அல்லது சிறிது நேரம் கழித்துப் பாருங்கள்.",
  earned_title: "சம்பாதித்தீர்கள்!",
  earned_on_its_way: "பணம் இங்கே வந்துகொண்டிருக்கிறது",
  earned_paid: "உங்கள் UPI-க்கு செலுத்தப்பட்டது",
  earned_view_earnings: "வருமானத்தைப் பார்",
  // "முத்திரை / The Seal" (mock 04). HONEST §8.1: "Paid" தோன்றுவது confirmed பிறகே.
  seal_verified_label: "மனிதர் சரிபார்க்கப்பட்டது",
  seal_status_sending: "மனிதர் சரிபார்க்கப்பட்டது · அனுப்பப்படுகிறது…",
  seal_status_landed: "வந்துவிட்டது · உங்கள் வங்கி உறுதிசெய்யும்",
  seal_row_task: "பணி",
  seal_row_status: "நிலை",
  seal_view_passbook: "பாஸ்புக்கைப் பார்",
  seal_trust_foot: "ஒரு Sidira தயாரிப்பு · razorpay · upi",
  earnings_title: "வருமானம்",
  earnings_total_earned: "மொத்த வருமானம்",
  earnings_empty: "இன்னும் வருமானம் இல்லை — ஒரு பணியை முடித்தால் இங்கே தெரியும்.",
  earnings_on_its_way: "வந்துகொண்டிருக்கிறது",
  earnings_available: "கிடைக்கும் இருப்பு",
  earnings_bonus: "முயற்சி போனஸ்",
  earnings_bonus_held: "பரிசீலனையில்",
  earnings_bonus_on_its_way: "போனஸ் வந்துகொண்டிருக்கிறது",
  // PR6: Verified-Human Passbook (pride screen)
  earnings_verified_human: "சரிபார்க்கப்பட்ட மனிதர்",
  earnings_since: "முதல்",
  earnings_pride: "உன் உண்மையான மனித முடிவுகள் {amt} சம்பாதிச்சிருக்கு.",
  // The pride sentence's secondary line shows the EN copy beneath the TA primary.
  earnings_pride_ta: "Your verified human judgment has earned {amt}.",
  earnings_total_paid: "மொத்தம் · உன் UPI-க்கு செலுத்தியது",
  earnings_passbook: "பாஸ்புக்",
  earnings_row_landed: "வந்துசேர்ந்தது",
  earnings_row_review: "தர பரிசீலனை",
  earnings_row_utr: "UTR",
  earnings_legend:
    "பச்சை = உன் வங்கியில் வந்துசேர்ந்தது. தங்கம் = பரிசீலனையில். உறுதிசெய்த வரிசைகளில் நீயே சரிபார்க்கக்கூடிய UTR இருக்கும்.",
  // profile (read-only standing record)
  profile_title: "சுயவிவரம்",
  profile_loading: "உங்கள் சுயவிவரத்தை ஏற்றுகிறோம்…",
  profile_error: "சுயவிவரத்தை ஏற்ற முடியவில்லை. மீண்டும் முயற்சிக்கவும்.",
  profile_college: "கல்லூரி",
  profile_college_type: "வகை",
  profile_year: "ஆண்டு",
  profile_year_value: "{n}ஆம் ஆண்டு",
  profile_city: "நகரம்",
  profile_lang: "மொழி",
  profile_lang_en: "ஆங்கிலம்",
  profile_lang_ta: "தமிழ்",
  profile_admission: "நிலை",
  profile_admission_admitted: "செயலில் உள்ள உறுப்பினர்",
  profile_admission_waitlisted: "காத்திருப்புப் பட்டியலில்",
  profile_alerts: "WhatsApp ஆய்வு அறிவிப்புகள்",
  profile_alerts_on: "இயக்கத்தில்",
  profile_alerts_off: "நிறுத்தப்பட்டது",
  profile_trust: "நம்பிக்கை நிலை",
  profile_member_since: "உறுப்பினரான தேதி",
  profile_not_set: "அமைக்கப்படவில்லை",
  // friendly trust-tier labels
  trust_new: "புதியவர்",
  trust_trusted: "நம்பகமானவர்",
  trust_verified: "சரிபார்க்கப்பட்டவர்",
  // sign out
  profile_signout: "வெளியேறு",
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
