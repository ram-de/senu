import type { ReactNode } from "react";

export const metadata = {
  title: "Senu",
  description: "Verified-human behavioral data panel.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
