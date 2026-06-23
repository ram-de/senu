"use client";
import { useEffect, useRef, useState } from "react";
import { type Lang, type StringKey, translator } from "../lib/i18n";
import { OtpInput } from "./OtpInput";
import { TaskApp } from "./TaskApp";
import { CheckIcon, LockIcon, ShieldIcon, WalletIcon } from "./icons";

type Step =
  | "splash"
  | "phone"
  | "otp"
  | "college"
  | "upi"
  | "waitlist"
  | "home";

const VPA_RE = /^[a-z0-9.\-_]{2,256}@[a-z][a-z0-9.\-_]{1,63}$/i;
const PHONE_RE = /^[6-9]\d{9}$/;

function maskPhone(e164: string): string {
  // +919876543210 → +91 98••• ••210
  const local = e164.replace(/^\+91/, "");
  if (local.length !== 10) return e164;
  return `+91 ${local.slice(0, 2)}••• ••${local.slice(8)}`;
}

export function OnboardingFlow() {
  const [lang, setLang] = useState<Lang>("en");
  const tr = translator(lang);
  const [step, setStep] = useState<Step>("splash");

  // phone / otp
  const [phone, setPhone] = useState("");
  const [phoneE164, setPhoneE164] = useState("");
  const [code, setCode] = useState("");
  const [resendIn, setResendIn] = useState(0);
  const [devCode, setDevCode] = useState<string | undefined>();

  // college
  const [college, setCollege] = useState("");
  const [collegeType, setCollegeType] = useState("engineering");
  const [year, setYear] = useState(2);
  const [city, setCity] = useState("");

  // upi + consent
  const [upi, setUpi] = useState("");
  const [consent, setConsent] = useState(false);
  // build #8: SEPARATE, default-off WhatsApp "new study" alert opt-in.
  const [alertsOptIn, setAlertsOptIn] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<StringKey | null>(null);
  const [participantId, setParticipantId] = useState<string | null>(null);
  // issue #42: the participant's 1-based waitlist position when over the cap.
  const [waitlistPosition, setWaitlistPosition] = useState<number | null>(null);

  // resend cooldown ticker
  useEffect(() => {
    if (resendIn <= 0) return;
    const id = setInterval(() => setResendIn((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(id);
  }, [resendIn]);

  async function sendOtp() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/otp/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError("error_generic");
        return;
      }
      setPhoneE164(data.phone as string);
      setResendIn((data.resendInS as number) ?? 30);
      setDevCode(data.devCode as string | undefined);
      setCode("");
      setStep("otp");
    } catch {
      setError("error_generic");
    } finally {
      setBusy(false);
    }
  }

  async function verifyOtp(fullCode: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/otp/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: phoneE164, code: fullCode }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        const reason = data.reason as string;
        setError(
          reason === "expired"
            ? "otp_expired"
            : reason === "too_many_attempts"
              ? "otp_too_many"
              : "otp_wrong",
        );
        setCode("");
        return;
      }
      // Returning sign-in + admission resume (issue #42). The server reports the
      // participant's admission state so we land on the right screen:
      //  - new phone (returning:false) → demographics (college) step.
      //  - waitlisted → the waitlist screen (with their saved position).
      //  - admitted but no UPI yet (incl. promoted-from-waitlist) → resume at UPI.
      //  - fully onboarded → Home.
      if (data.returning !== true) {
        setStep("college");
      } else if (data.status === "waitlisted") {
        setWaitlistPosition(
          typeof data.waitlistPosition === "number"
            ? data.waitlistPosition
            : null,
        );
        setStep("waitlist");
      } else if (data.status === "admitted_pending_upi") {
        setStep("upi");
      } else {
        setStep("home");
      }
    } catch {
      setError("error_generic");
    } finally {
      setBusy(false);
    }
  }

  // issue #42 — the ADMISSION step: submit demographics, hit the capacity gate.
  // Admitted → continue to the UPI step (as today); waitlisted → the waitlist
  // screen (NO UPI collected). NO UPI/consent is sent here.
  async function submitDemographics() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/onboard", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          college,
          type: collegeType,
          year,
          city,
          lang,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError("error_generic");
        return;
      }
      if (data.status === "waitlisted") {
        setWaitlistPosition(
          typeof data.waitlistPosition === "number"
            ? data.waitlistPosition
            : null,
        );
        setStep("waitlist");
      } else {
        setStep("upi");
      }
    } catch {
      setError("error_generic");
    } finally {
      setBusy(false);
    }
  }

  // issue #42 — the UPI step (admitted participants only): submit UPI + consent
  // onto the already-created row, finishing onboarding.
  async function submitUpi() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/onboard/upi", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          upi_vpa: upi,
          consent,
          dob_or_18plus: consent,
          // build #8: separate, default-off WhatsApp alert opt-in.
          whatsapp_alerts_opt_in: alertsOptIn,
          lang,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        if (data.conflict === "vpa") setError("onboard_conflict_vpa");
        else setError("consent_required");
        return;
      }
      setParticipantId(data.participantId as string);
      setStep("home");
    } catch {
      setError("error_generic");
    } finally {
      setBusy(false);
    }
  }

  const phoneValid = PHONE_RE.test(phone.replace(/\D/g, ""));
  const upiValid = VPA_RE.test(upi.trim());
  const collegeValid = college.trim().length > 0 && city.trim().length > 0;

  // ---- render per step -------------------------------------------------

  if (step === "splash") {
    return (
      <main className="screen" data-screen="splash">
        <div className="splash splash-trust">
          {/* 1 · language pill */}
          <div className="splash-lang" role="group" aria-label="Language">
            <button
              className={lang === "en" ? "on" : ""}
              onClick={() => setLang("en")}
              aria-pressed={lang === "en"}
            >
              {tr("lang_english")}
            </button>
            <button
              className={lang === "ta" ? "on" : ""}
              onClick={() => setLang("ta")}
              aria-pressed={lang === "ta"}
            >
              {tr("lang_tamil")}
            </button>
          </div>

          {/* 2 · struck-coin mark + Se•nu wordhero (the • is the coin atom) */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            className="splash-mark"
            src="/brand/mark.svg"
            alt="Senu"
            width={88}
            height={88}
          />
          <div className="wordhero" aria-hidden>
            Se<span className="d" />nu
          </div>

          {/* 3 · headline (human judgment in marigold) + Tamil secondary line */}
          <h1 className="splash-hero">
            {tr("splash_headline_lead")}
            <span className="hero-accent">{tr("splash_headline_accent")}</span>
          </h1>
          <p className="splash-hero-ta">{tr("splash_headline_ta")}</p>

          {/* 4 · three proof cards */}
          <div className="proofgrid">
            <div className="card pb">
              <div className="ic" aria-hidden>
                ⚡
              </div>
              <div className="tx">{tr("splash_proof_payout")}</div>
            </div>
            <div className="card pb">
              <div className="ic" aria-hidden>
                🚫
              </div>
              <div className="tx">{tr("splash_proof_nofee")}</div>
            </div>
            <div className="card pb">
              <div className="ic" aria-hidden>
                📒
              </div>
              <div className="tx">{tr("splash_proof_passbook")}</div>
            </div>
          </div>

          {/* 5 · sample receipt — proof-first trust device. §9: payout-green is
              allowed here ONLY because it is unmistakably an EXAMPLE of another
              student's past payout (priya@oksbi), never a claim about the
              viewer's money. The "e.g." badge + caption keep that framing crisp. */}
          <figure className="card rcpt" aria-label={tr("splash_receipt_caption")}>
            <div className="perf" aria-hidden />
            <span className="rcpt-eg" aria-hidden>
              {tr("splash_receipt_example")}
            </span>
            <div className="tag">{tr("splash_receipt_tag")}</div>
            <div className="amt">+₹12</div>
            <div className="ln">{tr("splash_receipt_to")}</div>
            <div className="ln">{tr("splash_receipt_utr")}</div>
            <figcaption className="rcpt-cap">
              {tr("splash_receipt_caption")}
            </figcaption>
          </figure>

          {/* 6 · PIN safety warning */}
          <div className="pinwarn">🛡 {tr("splash_pin_warning")}</div>

          {/* 7 · primary CTA */}
          <button
            className="btn btn-primary splash-verify"
            onClick={() => setStep("phone")}
          >
            {tr("splash_verify_cta")}
          </button>

          {/* 8 · footer */}
          <p className="splash-brand">{tr("splash_brand_footer")}</p>
        </div>
      </main>
    );
  }

  if (step === "phone") {
    return (
      <main className="screen" data-screen="phone">
        <div className="app-pad grow">
          <div className="eyebrow">{tr("phone_eyebrow")}</div>
          <div className="h-title" style={{ marginTop: 8 }}>
            {tr("phone_title")}
          </div>
          <div className="h-sub" style={{ marginTop: 4 }}>
            {tr("phone_sub")}
          </div>
          <div className="field">
            <label htmlFor="phone">{tr("phone_label")}</label>
            <div className="phone-prefixed">
              <span className="phone-prefix">+91</span>
              <input
                id="phone"
                className="input mono"
                inputMode="numeric"
                autoComplete="tel-national"
                placeholder={tr("phone_placeholder")}
                value={phone}
                onChange={(e) => setPhone(e.target.value.replace(/\D/g, "").slice(0, 10))}
              />
            </div>
            {phone.length === 10 && !phoneValid && (
              <div className="field-error">{tr("phone_invalid")}</div>
            )}
          </div>
        </div>
        <div className="app-pad">
          <button
            className="btn btn-primary"
            disabled={!phoneValid || busy}
            onClick={sendOtp}
          >
            {busy ? tr("loading") : tr("phone_cta")}
          </button>
        </div>
      </main>
    );
  }

  if (step === "otp") {
    return (
      <main className="screen" data-screen="otp">
        <div className="maroon-head">
          <div className="eyebrow" style={{ color: "rgba(255,255,255,0.7)" }}>
            {tr("otp_eyebrow")}
          </div>
          <div className="h-title" style={{ marginTop: 8 }}>
            {tr("otp_title")}
          </div>
          <div className="h-sub" style={{ marginTop: 4 }}>
            {tr("otp_sub_prefix")} {maskPhone(phoneE164)}
          </div>
        </div>
        <div className="app-pad grow">
          <OtpInput
            value={code}
            onChange={setCode}
            onComplete={verifyOtp}
            disabled={busy}
          />
          {error && <div className="form-error">{tr(error)}</div>}
          {devCode && (
            <div className="resend" aria-label="dev code">
              dev code: <span className="t">{devCode}</span>
            </div>
          )}
          <div className="resend">
            {resendIn > 0 ? (
              <>
                {tr("otp_resend_in")}{" "}
                <span className="t">
                  00:{String(resendIn).padStart(2, "0")}
                </span>
              </>
            ) : (
              <button className="link-btn" onClick={sendOtp} disabled={busy}>
                {tr("otp_resend")}
              </button>
            )}
          </div>
          <div className="trust-line">
            <ShieldIcon />
            {tr("otp_trust")}
          </div>
        </div>
        <div className="app-pad">
          <button
            className="btn btn-primary"
            disabled={code.length !== 6 || busy}
            onClick={() => verifyOtp(code)}
          >
            {busy ? tr("loading") : tr("otp_cta")}
          </button>
        </div>
      </main>
    );
  }

  if (step === "college") {
    return (
      <main className="screen" data-screen="college">
        <div className="app-pad grow">
          <div className="eyebrow">{tr("college_eyebrow")}</div>
          <div className="h-title" style={{ marginTop: 8 }}>
            {tr("college_title")}
          </div>
          <div className="h-sub" style={{ marginTop: 4 }}>
            {tr("college_sub")}
          </div>
          <div className="field">
            <label htmlFor="college">{tr("college_name_label")}</label>
            <input
              id="college"
              className="input"
              placeholder={tr("college_name_placeholder")}
              value={college}
              onChange={(e) => setCollege(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="type">{tr("college_type_label")}</label>
            <select
              id="type"
              className="input"
              value={collegeType}
              onChange={(e) => setCollegeType(e.target.value)}
            >
              <option value="engineering">{tr("type_engineering")}</option>
              <option value="arts">{tr("type_arts")}</option>
              <option value="other">{tr("type_other")}</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="year">{tr("college_year_label")}</label>
            <select
              id="year"
              className="input"
              value={year}
              onChange={(e) => setYear(Number(e.target.value))}
            >
              {[1, 2, 3, 4, 5].map((y) => (
                <option key={y} value={y}>
                  {y} {tr("year_option")}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="city">{tr("college_city_label")}</label>
            <input
              id="city"
              className="input"
              placeholder={tr("college_city_placeholder")}
              value={city}
              onChange={(e) => setCity(e.target.value)}
            />
          </div>
        </div>
        <div className="app-pad">
          {error && <div className="form-error">{tr(error)}</div>}
          <button
            className="btn btn-primary"
            disabled={!collegeValid || busy}
            onClick={submitDemographics}
          >
            {busy ? tr("loading") : tr("college_cta")}
          </button>
        </div>
      </main>
    );
  }

  if (step === "upi") {
    return (
      <main className="screen" data-screen="upi">
        <div className="app-pad grow">
          <div className="eyebrow">{tr("upi_eyebrow")}</div>
          <div className="h-title" style={{ marginTop: 8 }}>
            {tr("upi_title")}
          </div>
          <div className="field" style={{ marginTop: 14 }}>
            <label htmlFor="upi">{tr("upi_label")}</label>
            <div className="input-wrap">
              <input
                id="upi"
                className={`input mono${upiValid ? " with-tick" : ""}`}
                placeholder={tr("upi_placeholder")}
                autoCapitalize="none"
                autoComplete="off"
                value={upi}
                onChange={(e) => setUpi(e.target.value)}
              />
              {upiValid && (
                <span className="input-tick" aria-label="valid">
                  <CheckIcon />
                </span>
              )}
            </div>
            {upi.length > 0 && !upiValid && (
              <div className="field-error">{tr("upi_invalid")}</div>
            )}
          </div>

          <div className="reassure">
            <WalletIcon />
            <span>{tr("upi_money_here")}</span>
          </div>

          <div className="trust-badge">
            <LockIcon />
            {tr("upi_razorpay")}
          </div>

          <label className="consent-row">
            <span className={`cbox${consent ? " on" : ""}`} aria-hidden>
              {consent && <CheckIcon />}
            </span>
            <input
              type="checkbox"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
              style={{ position: "absolute", opacity: 0 }}
              aria-label={tr("consent_copy")}
            />
            <span className="txt">{tr("consent_copy")}</span>
          </label>

          {/* build #8: SEPARATE, default-off WhatsApp alert opt-in. NOT the DPDP
              consent above — this controls only the "new study" alerts, with its
              own DPDP purpose notice (Meta is a processor; easy withdrawal). */}
          <label className="consent-row">
            <span className={`cbox${alertsOptIn ? " on" : ""}`} aria-hidden>
              {alertsOptIn && <CheckIcon />}
            </span>
            <input
              type="checkbox"
              checked={alertsOptIn}
              onChange={(e) => setAlertsOptIn(e.target.checked)}
              style={{ position: "absolute", opacity: 0 }}
              aria-label={tr("alerts_optin_copy")}
            />
            <span className="txt">
              {tr("alerts_optin_copy")}
              <span className="alerts-notice">{tr("alerts_optin_notice")}</span>
            </span>
          </label>

          {error && <div className="form-error">{tr(error)}</div>}
        </div>
        <div className="app-pad">
          <button
            className="btn btn-primary"
            disabled={!upiValid || !consent || busy}
            onClick={submitUpi}
          >
            {busy ? tr("loading") : tr("onboard_cta")}
          </button>
        </div>
      </main>
    );
  }

  // issue #42 — the waitlist screen: shown when the signup was over the admission
  // cap. NO UPI was collected; the participant waits for a promotion (manual or
  // auto) and is notified on WhatsApp. Their FIFO position is surfaced here.
  if (step === "waitlist") {
    return (
      <main className="screen" data-screen="waitlist">
        <div className="app-pad grow">
          <div className="eyebrow">{tr("waitlist_eyebrow")}</div>
          <div className="h-title" style={{ marginTop: 8 }}>
            {tr("waitlist_title")}
          </div>
          {waitlistPosition !== null && (
            <div
              className="waitlist-position"
              style={{ marginTop: 16, fontSize: 17, lineHeight: 1.4 }}
            >
              {tr("waitlist_position_prefix")}{" "}
              <span className="mono" style={{ fontWeight: 700 }}>
                #{waitlistPosition}
              </span>{" "}
              {tr("waitlist_position_suffix")}
            </div>
          )}
          <div className="h-sub" style={{ marginTop: 14 }}>
            {tr("waitlist_sub")}
          </div>
          <div className="trust-line" style={{ marginTop: 18 }}>
            <ShieldIcon />
            {tr("waitlist_no_upi_note")}
          </div>
        </div>
        <div className="splash-foot">
          <span className="ta">ஒரு Sidira தயாரிப்பு</span> · A Sidira product
        </div>
      </main>
    );
  }

  // step === "home" — the real play loop (Tasks / brief / runner / seal /
  // earnings), replacing the build-#2 placeholder.
  return <TaskApp tr={tr} name={college ? (college.split(",")[0] ?? "") : ""} />;
}
