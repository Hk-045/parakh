/**
 * Round 14.4: the domains a faculty member can create assignments for: the domains of their own batches (the same
 * /faculty/cohorts list the publish batch picker uses), in the app's domain order. Nothing is hardcoded here but the
 * order, which comes from the caller's list of all domains. No imports, so the unit test runs without the app.
 */
export function domainsFromBatches<D extends string>(batches: { domain: D }[] | undefined | null, order: readonly D[]): D[] | null {
  if (!batches) return null
  const mine = new Set(batches.map((b) => b.domain))
  return order.filter((d) => mine.has(d))
}

/** The options to show: my domains, plus the current value of an older draft from another domain (never changed). */
export function domainOptions<D extends string>(mine: D[] | null, current: D | '' | undefined, order: readonly D[]): D[] {
  const list = mine ?? []
  return current && !list.includes(current as D) ? order.filter((d) => list.includes(d) || d === current) : list
}

/** The domain a new assignment starts with: the first of mine, or none while the batches load or failed to load. */
export function defaultDomain<D extends string>(mine: D[] | null): D | '' {
  return mine?.[0] ?? ''
}
