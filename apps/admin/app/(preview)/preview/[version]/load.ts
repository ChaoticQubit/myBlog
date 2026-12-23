import { activeTemplateId } from "@myblog/templates/registry";
import { isPreviewVersion, type PreviewVersion } from "@myblog/ui/lib/preview";
import { notFound } from "next/navigation";
import { cache } from "react";
import { type Preview, readPreview } from "../../../../lib/preview-site.ts";

/** One read for the whole document, so its frame and its page show the same moment. */
export const loadPreview = cache(async (version: PreviewVersion): Promise<Preview> => {
  const preview = await readPreview(version);
  if (preview.state !== "site") return preview;
  const chosen = activeTemplateId(preview.site.index.settings.templateId, process.env);
  if (chosen === process.env.PREVIEW_TEMPLATE) return preview;
  const reason = `The preview cannot draw the "${chosen}" design yet. Restart the dashboard.`;
  return { state: "refused", reasons: [reason] };
});

export async function versionOf(params: Promise<{ version: string }>): Promise<PreviewVersion> {
  const { version } = await params;
  if (!isPreviewVersion(version)) notFound();
  return version;
}
