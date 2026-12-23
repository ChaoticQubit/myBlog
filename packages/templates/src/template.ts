import type { PageData, PageName, SiteFrame } from "@myblog/site/pages";
import type { ReactNode } from "react";
import type { TemplateInfo } from "./registry";

/**
 * One whole design. Frame is mounted once per document and keeps its state while its children,
 * one page each with one h1, change. It owns the skip link, the navigation and the main landmark,
 * and draws each menu item with CurrentLink from @myblog/ui, which marks the current one.
 */
export type Template = TemplateInfo & {
  readonly Frame: (props: { site: SiteFrame; children: ReactNode }) => ReactNode;
  readonly pages: { readonly [P in PageName]: (data: PageData[P]) => ReactNode };
};
