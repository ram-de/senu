import type { ReactNode } from "react";
import "./globals.css";

export const metadata = {
  title: "Senu Operator Console",
  description:
    "Internal operator console — studies, payouts, completions, fraud, money.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        {/* Anek (display) + Martian Mono (tnum tables/money) — DESIGN §3. */}
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link
          rel="preconnect"
          href="https://fonts.gstatic.com"
          crossOrigin="anonymous"
        />
        <link
          href="https://fonts.googleapis.com/css2?family=Anek+Latin:wght@400;500;600;700&family=Martian+Mono:wght@400;500;600&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
