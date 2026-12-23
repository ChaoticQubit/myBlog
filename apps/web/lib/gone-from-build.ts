import type { FeatureId } from "@myblog/site/features";

const OFF = new Set<string>(JSON.parse(process.env.MYBLOG_OFF ?? "[]") as string[]);

/**
 * A bare 404 for the API of a feature the released site was built without, as for its pages.
 * `next.config.ts` puts the list into the build. A later switch is the database's to answer.
 */
export function goneFromBuild(feature: FeatureId): Response | undefined {
  return OFF.has(feature) ? new Response(null, { status: 404 }) : undefined;
}
