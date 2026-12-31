/**
 * Stands in for `src/lib/audit-datasets/quiet-hours.ts` while `business-seed.ts`
 * runs (`tsconfig.seed.json`): the nightly audit starts inside those hours, and
 * its database is a throwaway one that nothing else works on.
 */
export const quietUntil = (): Date | null => null;
export const isQuietEnd = (): boolean => false;
