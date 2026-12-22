import "@myblog/ui/styles/admin/settings.css";
import { TEMPLATES } from "@myblog/templates/registry";
import { PageHead } from "@myblog/ui/admin/parts";
import { BrokenSettings, DesignForm, SaveSlot } from "@myblog/ui/admin/SettingsScreens";
import { designChoices, readStoredSite } from "../../lib/settings.ts";
import { PageFrame } from "../page-frame.tsx";

export const dynamic = "force-dynamic";

async function Choices() {
  const { design } = await readStoredSite();
  if (design.kind !== "ok") {
    return <BrokenSettings part="design" what="The design" {...design} />;
  }
  return (
    <DesignForm
      choices={designChoices(TEMPLATES, design.data.templateId)}
      values={design.data}
      version={design.version}
      hidden={design.hidden}
    />
  );
}

export default function DesignPage() {
  return (
    <PageFrame actions={<SaveSlot />}>
      <PageHead title="Design" note="Your content stays the same whichever template you pick." />
      <Choices />
    </PageFrame>
  );
}
