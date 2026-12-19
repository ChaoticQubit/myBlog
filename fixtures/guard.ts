/**
 * Throws when the environment is a production Vercel build.
 * Fixture data must never reach a production deploy.
 */
export function assertNotProduction(env: Record<string, string | undefined>): void {
  if (env.VERCEL_ENV === "production") {
    throw new Error("fixtures/ must not be imported in a production build");
  }
}
