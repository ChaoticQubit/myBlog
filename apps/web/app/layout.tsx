import "@myblog/ui/styles/index.css";
import type { ReactNode } from "react";

export const metadata = {
  title: "armansinghal.com",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
