import type { ReactNode } from "react";
import "./globals.css";

export const metadata = {
  title: "Senu",
  description: "5 minutes. Real money. Paid to your UPI the moment you finish.",
  applicationName: "Senu",
  manifest: "/manifest.webmanifest",
};

export const viewport = {
  themeColor: "#7A1F2B",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
};

// Anek (display + Tamil) and Martian Mono (money/OTP/IDs) per DESIGN.md §3. Loaded
// from Google Fonts; the CSS stacks fall back to system-ui at 2G before they land
// (low-network law, DESIGN §4).
const FONTS =
  "https://fonts.googleapis.com/css2?family=Anek+Latin:wght@400;500;600;700&family=Anek+Tamil:wght@400;500;600;700&family=Martian+Mono:wght@400;500;600&family=Mukta+Malar:wght@400;500&display=swap";

// No-FOUC theme init. Runs synchronously in <head> before first paint so the
// document never flashes the wrong theme. Contract (Seal §9 + DESIGN-REDESIGN
// "LOCKED DECISION — theme"): an explicit stored choice ALWAYS wins; with no
// stored choice we may honor prefers-color-scheme:dark, but Daylight (light)
// stays the no-signal default. Wrapped in try/catch so a blocked localStorage
// (private mode) degrades gracefully to the default light theme.
const THEME_INIT = `(function(){try{var t=localStorage.getItem("senu-theme");if(t!=="dark"&&t!=="light"){t=window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";}document.documentElement.dataset.theme=t;}catch(e){document.documentElement.dataset.theme="light";}})();`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Blocking theme init — must run before the first paint (no FOUC). */}
        <script
          dangerouslySetInnerHTML={{ __html: THEME_INIT }}
          suppressHydrationWarning
        />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link
          rel="preconnect"
          href="https://fonts.gstatic.com"
          crossOrigin="anonymous"
        />
        <link rel="stylesheet" href={FONTS} />
      </head>
      <body>
        <div className="app-shell">{children}</div>
      </body>
    </html>
  );
}
