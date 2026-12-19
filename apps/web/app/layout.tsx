import "@myblog/ui/styles/index.css";
import { Header } from "@myblog/ui/Header";
import { THEME_BOOTSTRAP_SCRIPT } from "@myblog/ui/lib/theme-bootstrap";
import { PersonaLauncher } from "@myblog/ui/PersonaLauncher";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { absoluteUrl, SITE_NAME, SITE_ORIGIN } from "../lib/site";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_ORIGIN),
  title: { default: SITE_NAME, template: `%s | ${SITE_NAME}` },
  alternates: {
    canonical: "./",
    types: { "application/rss+xml": absoluteUrl("/feed.xml") },
  },
  openGraph: { siteName: SITE_NAME, type: "website", locale: "en_US" },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP_SCRIPT }} />
      </head>
      <body>
        <a className="skip-link" href="#main">
          Skip to content
        </a>
        <Header />
        <main id="main" className="page site-main">
          {children}
        </main>
        <PersonaLauncher />
      </body>
    </html>
  );
}
