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

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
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
