/**
 * Slugs that would collide with fixed routes under a listing page: the first page of a list,
 * the feed and numbered pages. Essays and projects may not take them.
 */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set(["index", "feed", "page"]);
