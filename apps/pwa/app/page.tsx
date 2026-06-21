import { SENU_TOKENS } from "@senu/ui";

// Placeholder home page only. Participant screens (onboarding, task runner,
// passbook) are NOT in this PR — see PLAN.md sequencing.
export default function Home() {
  return (
    <main style={{ color: SENU_TOKENS.color.ink, padding: 24 }}>
      <h1>Senu</h1>
      <p>Participant PWA — scaffold. Screens land in a later PR.</p>
    </main>
  );
}
