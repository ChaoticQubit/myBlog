export type Video = { readonly provider: "youtube" | "vimeo"; readonly videoId: string };

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const YOUTUBE = ["youtube.com", "www.youtube.com", "m.youtube.com"];
const VIMEO = ["vimeo.com", "www.vimeo.com"];

function pick(url: URL): Video | null {
  const parts = url.pathname.split("/").filter(Boolean);
  const [first = "", second = ""] = parts;
  const youtube = (videoId: string): Video | null =>
    ID.test(videoId) ? { provider: "youtube", videoId } : null;
  const vimeo = (videoId: string, rest: number): Video | null =>
    /^\d{1,64}$/.test(videoId) && parts.length === rest ? { provider: "vimeo", videoId } : null;
  if (url.hostname === "youtu.be") return youtube(first);
  if (YOUTUBE.includes(url.hostname)) {
    if (first === "watch") return youtube(url.searchParams.get("v") ?? "");
    return ["embed", "shorts", "live"].includes(first) ? youtube(second) : null;
  }
  if (VIMEO.includes(url.hostname)) return vimeo(first, 1);
  return url.hostname === "player.vimeo.com" && first === "video" ? vimeo(second, 2) : null;
}

/**
 * The video a pasted YouTube or Vimeo address names, or null. A private Vimeo link carries a
 * second code a document cannot hold, so it is refused rather than saved broken.
 */
export function readVideo(address: string): Video | null {
  const typed = address.trim();
  try {
    return pick(new URL(/^https?:\/\//i.test(typed) ? typed : `https://${typed}`));
  } catch {
    return null;
  }
}

export function videoAddress(provider: Video["provider"], videoId: string): string {
  return provider === "youtube"
    ? `https://www.youtube.com/watch?v=${videoId}`
    : `https://vimeo.com/${videoId}`;
}
