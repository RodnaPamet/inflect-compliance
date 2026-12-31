/**
 * The expected close windows of the deals page (Inflect Business P04.3), each a
 * range of whole UTC days.
 *
 * Pure and in `lib/` because two readers need the same answer: the page turns a
 * window into the days it asks the server for, and the in-product assistant
 * turns the days a list was read for back into the window whose page shows
 * exactly that list (`src/lib/modules/crm/assistant.ts`).
 */
export const DEAL_CLOSE_VALUES = ['past', 'thisMonth', 'nextMonth', 'thisQuarter'] as const;
export type DealCloseFilter = (typeof DEAL_CLOSE_VALUES)[number];

const day = (d: Date) => d.toISOString().slice(0, 10);
const utcDate = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d));

/** The whole UTC days an expected close window covers, from `today`. */
export function closeWindow(close: DealCloseFilter, today: Date): { from?: string; to?: string } {
    const y = today.getUTCFullYear();
    const m = today.getUTCMonth();
    switch (close) {
        case 'past':
            return { to: day(utcDate(y, m, today.getUTCDate() - 1)) };
        case 'thisMonth':
            return { from: day(utcDate(y, m, 1)), to: day(utcDate(y, m + 1, 0)) };
        case 'nextMonth':
            return { from: day(utcDate(y, m + 1, 1)), to: day(utcDate(y, m + 2, 0)) };
        case 'thisQuarter': {
            const start = m - (m % 3);
            return { from: day(utcDate(y, start, 1)), to: day(utcDate(y, start + 3, 0)) };
        }
    }
}

/** The window that covers exactly these days as of `today`, or `null` where none does. */
export function closeWindowOf(from: string | undefined, to: string | undefined, today: Date): DealCloseFilter | null {
    return (
        DEAL_CLOSE_VALUES.find((close) => {
            const w = closeWindow(close, today);
            return w.from === from && w.to === to;
        }) ?? null
    );
}
