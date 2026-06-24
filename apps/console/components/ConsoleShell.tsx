import type { ReactNode } from "react";
import { LogoutButton } from "./LogoutButton";

/**
 * The operator console shell (DESIGN §6 component 5 — the 3-pane admin grammar,
 * here a rail + main). Near-monochrome, lime live-accent, 4px radius, ink money.
 * The active nav item gets the lime inset (the one place lime appears in chrome).
 */

interface NavItem {
  href: string;
  label: string;
  count?: number;
}

const NAV: { group: string; items: NavItem[] }[] = [
  {
    group: "Build",
    items: [{ href: "/studio", label: "Study Studio" }],
  },
  {
    group: "Monitor",
    items: [
      { href: "/", label: "Overview" },
      { href: "/studies", label: "Studies" },
      { href: "/waitlist", label: "Waitlist" },
      { href: "/payouts", label: "Payouts" },
      { href: "/completions", label: "Completions" },
      { href: "/fraud", label: "Fraud / quality" },
      { href: "/money", label: "Money" },
    ],
  },
];

export function ConsoleShell({
  active,
  title,
  sub,
  actions,
  children,
}: {
  active: string;
  title: string;
  sub?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="console">
      <aside className="rail">
        <div className="rail-brand">
          <Mark />
          Senu ops
          <span className="rail-live">
            <span className="live-dot" />
            LIVE
          </span>
        </div>
        {NAV.map((g) => (
          <div key={g.group}>
            <div className="rail-group-label">{g.group}</div>
            {g.items.map((it) => (
              <a
                key={it.href}
                href={it.href}
                className={
                  "rail-item" + (it.href === active ? " active" : "")
                }
              >
                <span>{it.label}</span>
                {typeof it.count === "number" && (
                  <span className="ct tnum">{it.count}</span>
                )}
              </a>
            ))}
          </div>
        ))}
        <div className="rail-foot">
          admin.senulabs.ai
          <br />
          ஒரு Sidira தயாரிப்பு · A Sidira product
          <LogoutButton />
        </div>
      </aside>
      <main className="main">
        <div className="main-head">
          <div className="h1">
            {title}
            {sub && <span className="sub">{sub}</span>}
          </div>
          {actions}
        </div>
        {children}
      </main>
    </div>
  );
}

/** Senu mark — the six-blade aperture as a struck-coin rim, all ink (no lime in
 * the mark; lime is the live-dot only, DESIGN §1.1/§9). */
function Mark() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
      <circle
        cx="8"
        cy="8"
        r="6.4"
        fill="none"
        stroke="#1A1714"
        strokeWidth="1.4"
      />
      <circle cx="8" cy="8" r="2" fill="#1A1714" />
    </svg>
  );
}
