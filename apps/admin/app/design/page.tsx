import "@myblog/ui/styles/admin/settings.css";
import { TEMPLATES } from "@myblog/templates/registry";
import { BrokenSettings, DesignForm } from "@myblog/ui/admin/SettingsScreens";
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
    <PageFrame>
      <div className="adm-page">
        <div className="adm-head">
          <h1>Design</h1>
          <p>Your content stays the same whichever template you pick.</p>
        </div>
        <Choices />
      </div>
    </PageFrame>
  );
}
