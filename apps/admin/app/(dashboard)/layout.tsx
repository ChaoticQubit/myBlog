import "@myblog/ui/styles/index.css";
import "@myblog/ui/styles/admin.css";
import "@myblog/ui/styles/admin/frame.css";
import "@myblog/ui/styles/admin/make-live.css";
import "@myblog/ui/styles/admin/preview.css";
import type { ReactNode } from "react";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Admin",
  robots: { index: false, follow: false },
};

const PRELOADED = ["hanken-grotesk-latin", "newsreader-latin"];

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        {PRELOADED.map((name) => (
          <link
            key={name}
            rel="preload"
            href={`/fonts/${name}.woff2`}
            as="font"
            type="font/woff2"
            crossOrigin="anonymous"
          />
        ))}
      </head>
      <body>{children}</body>
    </html>
  );
}
