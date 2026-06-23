/* Inline icons used across onboarding (no clip-art, no diyas/kolam — DESIGN §9). */

export function CheckIcon({ color = "#fff", size = 12 }: { color?: string; size?: number }) {
  return (
    <svg width={size} height={(size * 10) / 12} viewBox="0 0 12 10" aria-hidden>
      <path
        d="M1 5l3.5 3.5L11 1.5"
        stroke={color}
        strokeWidth="1.8"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function LockIcon({ color = "#6B6358", size = 13 }: { color?: string; size?: number }) {
  return (
    <svg width={size} height={(size * 15) / 13} viewBox="0 0 13 15" aria-hidden>
      <rect x="2" y="6.5" width="9" height="7" rx="1.5" fill="none" stroke={color} strokeWidth="1.1" />
      <path d="M4 6.5V4.5a2.5 2.5 0 015 0v2" fill="none" stroke={color} strokeWidth="1.1" />
    </svg>
  );
}

export function WalletIcon({ color = "#7A1F2B", size = 16 }: { color?: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden style={{ flex: "0 0 16px" }}>
      <rect x="1.5" y="6" width="13" height="8" rx="1.5" fill="none" stroke={color} strokeWidth="1.2" />
      <path d="M4 6V4.2a4 4 0 018 0V6" fill="none" stroke={color} strokeWidth="1.2" />
    </svg>
  );
}

export function ShieldIcon({ color = "#6B6358", size = 13 }: { color?: string; size?: number }) {
  return (
    <svg width={size} height={(size * 14) / 13} viewBox="0 0 13 14" aria-hidden>
      <path
        d="M6.5 1l4.5 1.8v3.6c0 3-1.9 5.4-4.5 6.6C3.9 11.8 2 9.4 2 6.4V2.8L6.5 1z"
        fill="none"
        stroke={color}
        strokeWidth="1.1"
      />
    </svg>
  );
}

export function ClockIcon({ color = "#6B6358", size = 11 }: { color?: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 11 11" aria-hidden style={{ verticalAlign: -1 }}>
      <circle cx="5.5" cy="5.5" r="4.8" fill="none" stroke={color} strokeWidth="1" />
      <path d="M5.5 3v2.7L7 7" stroke={color} strokeWidth="1" fill="none" />
    </svg>
  );
}

export function BackIcon({ color = "#6B6358", size = 14 }: { color?: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden>
      <path
        d="M9 1L3 7l6 6"
        stroke={color}
        strokeWidth="1.4"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Circular verified-green seal check — only ever rendered on confirmed money (§9). */
export function SealCheckIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 13 13" aria-hidden style={{ verticalAlign: -2 }}>
      <circle cx="6.5" cy="6.5" r="5.5" fill="none" stroke="#1B7A4B" strokeWidth="1.4" />
      <path d="M4 6.5l2 2 3.5-4" stroke="#1B7A4B" strokeWidth="1.4" fill="none" strokeLinecap="round" />
    </svg>
  );
}

/** Verified-Human credential dot — a small filled disc in verified-blue (§9, the
 *  one correct blue use). Pairs with the "Verified Human" chip in the feed header. */
export function VerifiedHumanIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 13 13" aria-hidden style={{ verticalAlign: -1 }}>
      <circle cx="6.5" cy="6.5" r="5.5" fill="var(--senu-blue)" />
      <path
        d="M4 6.6l2 2 3.3-3.8"
        stroke="#fff"
        strokeWidth="1.4"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Mock-02 bottom-nav icons (Earn / Passbook / You). */
export function EarnNavIcon({ active = false }: { active?: boolean }) {
  const c = "currentColor";
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden>
      <circle cx="12" cy="12" r="8" fill={active ? c : "none"} stroke={c} strokeWidth="2" />
    </svg>
  );
}

export function PassbookNavIcon() {
  const c = "currentColor";
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={c} strokeWidth="2" aria-hidden>
      <rect x="4" y="4" width="16" height="16" rx="3" />
    </svg>
  );
}

export function YouNavIcon() {
  const c = "currentColor";
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={c} strokeWidth="2" aria-hidden>
      <circle cx="12" cy="8" r="4" />
      <path d="M5 20a7 7 0 0 1 14 0" />
    </svg>
  );
}

export function TasksNavIcon({ active = false }: { active?: boolean }) {
  const c = "currentColor";
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden>
      <rect x="3" y="3" width="6" height="6" rx="1.5" fill={active ? c : "none"} stroke={c} strokeWidth="1.5" />
      <rect x="11" y="3" width="6" height="6" rx="1.5" fill="none" stroke={c} strokeWidth="1.5" />
      <rect x="3" y="11" width="6" height="6" rx="1.5" fill="none" stroke={c} strokeWidth="1.5" />
      <rect x="11" y="11" width="6" height="6" rx="1.5" fill="none" stroke={c} strokeWidth="1.5" />
    </svg>
  );
}

export function EarningsNavIcon({ active = false }: { active?: boolean }) {
  const c = "currentColor";
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden>
      <rect x="2.5" y="5" width="15" height="10" rx="2" fill="none" stroke={c} strokeWidth="1.5" />
      <circle cx="10" cy="10" r="2.4" fill={active ? c : "none"} stroke={c} strokeWidth="1.5" />
    </svg>
  );
}

export function ProfileNavIcon() {
  const c = "currentColor";
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden>
      <circle cx="10" cy="7" r="3.2" fill="none" stroke={c} strokeWidth="1.5" />
      <path d="M3.5 17c0-3.6 2.9-5.5 6.5-5.5s6.5 1.9 6.5 5.5" fill="none" stroke={c} strokeWidth="1.5" />
    </svg>
  );
}
