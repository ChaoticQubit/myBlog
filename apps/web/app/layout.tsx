import "@myblog/ui/styles/index.css";
import { Header } from "@myblog/ui/Header";
import { THEME_BOOTSTRAP_SCRIPT } from "@myblog/ui/lib/theme-bootstrap";
import type { ReactNode } from "react";

export const metadata = {
  title: "armansinghal.com",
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
      </body>
    </html>
  );
}
