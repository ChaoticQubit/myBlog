import "@myblog/ui/styles/admin/settings.css";
import { ConnectionsPanel } from "@myblog/ui/admin/ConnectionsScreen";
import { DataPanel } from "@myblog/ui/admin/DataScreen";
import { PageHead, TabLinks } from "@myblog/ui/admin/parts";
import { BrokenSettings, FeaturesForm, SiteForm } from "@myblog/ui/admin/SettingsScreens";
import { notFound } from "next/navigation";
import { lastBackupAt } from "../../../../lib/backup.ts";
import { readConnections } from "../../../../lib/connections.ts";
import { readFeatureRows, readStoredSite, SETTINGS_TABS } from "../../../../lib/settings.ts";
import { lastBuild } from "../../../../lib/vercel.ts";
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

async function Connections() {
  const [view, vercel] = await Promise.all([readConnections(), lastBuild()]);
  return <ConnectionsPanel view={{ ...view, vercel }} />;
}

type Query = { backup?: string; download?: string };

function Data({ query }: { query: Query }) {
  return <DataPanel lastBackup={lastBackupAt()} {...query} />;
}

const TABS = { "": Features, connections: Connections, site: Site, data: Data };

export default async function Settings({
  params,
  searchParams,
}: {
  params: Promise<{ tab?: string[] }>;
  searchParams: Promise<Query>;
}) {
  const slug = ((await params).tab ?? []).join("/");
  const current = SETTINGS_TABS.find((tab) => tab.slug === slug);
  if (!current) notFound();
  const Panel = TABS[current.slug];
  return (
    <PageFrame>
      <PageHead title="Settings" />
      <TabLinks
        label="Settings tabs"
        tabs={SETTINGS_TABS.map(({ slug, href, label }) => ({ value: slug, href, label }))}
        value={current.slug}
      />
      <Panel query={await searchParams} />
    </PageFrame>
  );
}
