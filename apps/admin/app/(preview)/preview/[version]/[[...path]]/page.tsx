import { template } from "@myblog/active-template";
import type { PageData, PageName } from "@myblog/site/pages";
import { pageAt } from "@myblog/site/pages/route";
import { UNRELEASED_HOME } from "@myblog/site/pages/unreleased";
import type { ReactNode } from "react";
import { loadPreview, versionOf } from "../load.ts";

const draw = <P extends PageName>(name: P, data: PageData[P]): ReactNode =>
  (template.pages[name] as (data: PageData[P]) => ReactNode)(data);

export default async function PreviewPage({
  params,
}: {
  params: Promise<{ version: string; path?: string[] }>;
}) {
  const preview = await loadPreview(await versionOf(params));
  const path = `/${((await params).path ?? []).join("/")}`;
  if (preview.state === "unreleased") {
    return path === "/" ? draw("home", UNRELEASED_HOME) : draw("notFound", {});
  }
  if (preview.state !== "site") return null;
  const { name, data } = pageAt(preview.site, path);
  return draw(name, data);
}
