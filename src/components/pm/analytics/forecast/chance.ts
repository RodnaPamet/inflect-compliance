/**
 * The likely dates a forecast shows and the percent its chances read
 * (Islestone module A23c; Islestone's `forecast/ForecastPanel.tsx`,
 * sub-phase 3.6c, same licensor).
 */
export const LIKELY = ['p50', 'p85', 'p95'] as const;

/** A whole percent of the trials that never reads 0 or 100 unless none or all finished. */
export function chancePercent(finished: number, trials: number): number {
    if (finished <= 0) return 0;
    if (finished >= trials) return 100;
    return Math.min(99, Math.max(1, Math.round((finished / trials) * 100)));
}
