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
