import type { PageData, PageName, SiteFrame } from "@myblog/site/pages";
import type { ReactNode } from "react";
import type { TemplateInfo } from "./registry";

/**
 * One whole design. Frame wraps a page inside the body and owns the skip link,
 * the navigation and the main landmark; each page owns its one h1.
 */
export type Template = TemplateInfo & {
  readonly Frame: (props: { site: SiteFrame; children: ReactNode }) => ReactNode;
  readonly pages: { readonly [P in PageName]: (data: PageData[P]) => ReactNode };
};
