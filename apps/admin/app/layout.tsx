import "@myblog/ui/styles/index.css";
import "@myblog/ui/styles/admin.css";
import "@myblog/ui/styles/admin/frame.css";
import type { ReactNode } from "react";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Admin",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
