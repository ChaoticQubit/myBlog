import "../.site/accent.css";
import { LateTitle } from "@myblog/ui/LateTitle";
import { THEME_BOOTSTRAP_SCRIPT } from "@myblog/ui/lib/theme-bootstrap";
import type { ReactNode } from "react";
import { documentSettings, framed, siteMetadata } from "../lib/view";

export const generateMetadata = siteMetadata;

export default async function RootLayout({ children }: { children: ReactNode }) {
  const { language, colorMode } = documentSettings();
  return (
    <html
      lang={language}
      data-theme={colorMode}
      data-default-theme={colorMode}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP_SCRIPT }} />
      </head>
      <body>
        {await framed(children)}
        <LateTitle />
      </body>
    </html>
  );
}
