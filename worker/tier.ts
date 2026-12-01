/**
 * Production safeguards stay on unless DEPLOYMENT_TIER is exactly "staging" or "local". A missing,
 * misspelled or unknown value counts as production.
 */
export function isProductionTier(env: { DEPLOYMENT_TIER?: string }): boolean {
  return env.DEPLOYMENT_TIER !== "staging" && env.DEPLOYMENT_TIER !== "local";
}
