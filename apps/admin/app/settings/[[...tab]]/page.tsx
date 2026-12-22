import "@myblog/ui/styles/admin/settings.css";
import { BrokenSettings, FeaturesForm, SiteForm } from "@myblog/ui/admin/SettingsScreens";
import { notFound } from "next/navigation";
import { readFeatureRows, readStoredSite, SETTINGS_TABS } from "../../../lib/settings.ts";
import { PageFrame } from "../../page-frame.tsx";

export const dynamic = "force-dynamic";

async function Features() {
  const [{ features }, rows] = await Promise.all([readStoredSite(), readFeatureRows()]);
  return (
    <>
      <p className="adm-lead">
        Switch off what you do not need. Its page, menu link, search results and feed entries all
        go, and your content is kept for later. Visitors see the change after you press Make it
        live.
      </p>
      {features.kind === "ok" ? (
        <FeaturesForm
          rows={rows}
          values={features.data}
          version={features.version}
          hidden={features.hidden}
        />
      ) : (
        <BrokenSettings part="features" what="The feature switches" {...features} />
      )}
    </>
  );
}

async function Site() {
  const { identity } = await readStoredSite();
  return (
    <>
      {identity.kind === "ok" ? (
        <SiteForm values={identity.data} version={identity.version} hidden={identity.hidden} />
      ) : (
        <BrokenSettings part="identity" what="The site details" {...identity} />
      )}
    </>
  );
}

const TABS = { "": Features, site: Site };

export default async function Settings({ params }: { params: Promise<{ tab?: string[] }> }) {
  const slug = ((await params).tab ?? []).join("/");
  const current = SETTINGS_TABS.find((tab) => tab.slug === slug);
  if (!current) notFound();
  const Panel = TABS[current.slug];
  return (
    <PageFrame>
      <div className="adm-page">
        <div className="adm-head">
          <h1>Settings</h1>
        </div>
        <nav className="adm-tabs" aria-label="Settings tabs">
          {SETTINGS_TABS.map((tab) => (
            <a key={tab.slug} href={tab.href} aria-current={tab === current ? "page" : undefined}>
              {tab.label}
            </a>
          ))}
        </nav>
        <Panel />
      </div>
    </PageFrame>
  );
}
