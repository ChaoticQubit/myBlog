import "./preview.css";
import { template } from "@myblog/active-template";
import { unreleasedFrame } from "@myblog/site/pages/unreleased";
import { frame } from "@myblog/site/pages/views";
import { DEFAULT_SITE_DESIGN, DEFAULT_SITE_IDENTITY } from "@myblog/site/settings";
import { accentCss } from "@myblog/templates/registry";
import { THEME_BOOTSTRAP_SCRIPT } from "@myblog/ui/lib/theme-bootstrap";
import { headers } from "next/headers";
import type { ReactNode } from "react";
import { previewScript } from "../../../../lib/preview-script.ts";
import type { Preview } from "../../../../lib/preview-site.ts";
import { loadPreview, versionOf } from "./load.ts";
import { MarkCurrent } from "./MarkCurrent.tsx";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Preview",
  robots: { index: false, follow: false },
};

function Plain({ preview }: { preview: Preview }) {
  return (
    <main className="preview-plain">
      {preview.state === "refused" ? (
        <>
          <h1>Your changes cannot be shown yet</h1>
          <p>Make it live would refuse them too.</p>
          <ul>
            {preview.reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        </>
      ) : (
        <>
          <h1>The preview could not be read</h1>
          <p>Check Health in the dashboard, then open the preview again.</p>
        </>
      )}
    </main>
  );
}

export default async function PreviewLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ version: string }>;
}) {
  const version = await versionOf(params);
  const preview = await loadPreview(version);
  const policy = (await headers()).get("content-security-policy") ?? "";
  const nonce = /'nonce-([^']+)'/.exec(policy)?.[1];
  const settings = preview.state === "site" ? preview.site.index.settings : undefined;
  const language = settings?.language ?? DEFAULT_SITE_IDENTITY.language;
  const colorMode = settings?.colorMode ?? DEFAULT_SITE_DESIGN.colorMode;
  const accent = accentCss(
    process.env.PREVIEW_TEMPLATE ?? "",
    settings?.accent ?? DEFAULT_SITE_DESIGN.accent,
  );
  const drawn = preview.state === "site" || preview.state === "unreleased";
  const { Frame } = template;
  return (
    <html
      lang={language}
      data-theme={colorMode}
      data-default-theme={colorMode}
      suppressHydrationWarning
    >
      <head>
        <script nonce={nonce} suppressHydrationWarning>
          {previewScript(version) + THEME_BOOTSTRAP_SCRIPT}
        </script>
      </head>
      <body>
        <style nonce={nonce} suppressHydrationWarning>
          {accent}
        </style>
        {drawn ? (
          <Frame site={preview.state === "site" ? frame(preview.site) : unreleasedFrame()}>
            {children}
          </Frame>
        ) : (
          <Plain preview={preview} />
        )}
        <p id="preview-notice" className="preview-notice" popover="manual" role="status" />
        <MarkCurrent base={`/preview/${version}`} />
      </body>
    </html>
  );
}
