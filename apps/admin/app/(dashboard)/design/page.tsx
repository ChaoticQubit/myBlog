import "@myblog/ui/styles/admin/settings.css";
import { TEMPLATES } from "@myblog/templates/registry";
import { PreviewPane } from "@myblog/ui/admin/Preview";
import { PageHead, Sheet } from "@myblog/ui/admin/parts";
import { BrokenSettings, DesignForm } from "@myblog/ui/admin/SettingsScreens";
import { designChoices, readStoredSite } from "../../../lib/settings.ts";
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
    >
      <Sheet className="adm-preview-beside">
        <PreviewPane />
      </Sheet>
    </DesignForm>
  );
}

export default function DesignPage() {
  return (
    <PageFrame>
      <PageHead title="Design" note="Your content stays the same whichever template you pick." />
      <Choices />
    </PageFrame>
  );
}
