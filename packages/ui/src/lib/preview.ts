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
