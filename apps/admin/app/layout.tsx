import "@myblog/ui/styles/index.css";
import "@myblog/ui/styles/admin.css";
import { AdminFrame } from "@myblog/ui/AdminFrame";
import type { ReactNode } from "react";
import { SECTIONS } from "../lib/sections.ts";
import { resolveTarget } from "../lib/target.ts";
import { switchTarget } from "./actions.ts";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Admin",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  const { target } = resolveTarget();
  return (
    <html lang="en" data-theme="dark">
      <body>
        <AdminFrame target={target} sections={SECTIONS} switchAction={switchTarget}>
          {children}
        </AdminFrame>
      </body>
    </html>
  );
}
