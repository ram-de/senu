import type { ReactNode } from "react";

export const metadata = {
  title: "Senu Console",
  description: "Internal operator console.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
