/**
 * The ids of an import's jobs (Islestone module A39a; Islestone's
 * `importJobId` in `jobs/fan-out.ts`, sub-phase 5.5a, same licensor): one per
 * import and step, so a step asked for twice is one job, and the watchdog's
 * second ask finds the first. No colon: BullMQ refuses one.
 */
export function importJobId(importId: string, step: string | number): string {
    return ['pm-import', importId, step].join('-');
}
