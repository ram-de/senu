import { OnboardingFlow } from "../components/OnboardingFlow";

// Participant onboarding PWA (DESIGN.md §8): splash → phone → WhatsApp OTP →
// college → UPI + DPDP consent/18+ → home placeholder. The flow is a client
// wizard; the OTP/onboard API routes hold all trust + money logic server-side.
export default function Page() {
  return <OnboardingFlow />;
}
