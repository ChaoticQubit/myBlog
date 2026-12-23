export const PREVIEW_VERSIONS = [
  { id: "changes", label: "With your changes" },
  { id: "live", label: "Live now" },
] as const;

export type PreviewVersion = (typeof PREVIEW_VERSIONS)[number]["id"];

export const isPreviewVersion = (value: string): value is PreviewVersion =>
  PREVIEW_VERSIONS.some(({ id }) => id === value);

/** The preview's address for one path of the site. */
export const previewAddress = (version: PreviewVersion, path: string): string =>
  `/preview/${version}${path === "/" ? "" : path}`;

export const PREVIEW_OPEN_EVENT = "admin:preview";

export const PREVIEW_CLOSE_MESSAGE = "preview:close";

/** The path of the site that a preview address shows; "/" for any other address. */
export function sitePathIn(address: string): string {
  const [, root, version = "", ...rest] = address.split("/");
  return root === "preview" && isPreviewVersion(version) ? `/${rest.join("/")}` : "/";
}
