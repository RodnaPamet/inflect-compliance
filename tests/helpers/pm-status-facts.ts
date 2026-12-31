/**
 * One project's status with something in every list (Islestone module 7.4b): what
 * a status report is made from, for the tests that need no database.
 */
import type { ProjectStatusFacts, StatusItem } from '@/lib/pm/status/types';

const item = (n: number, title: string): StatusItem => ({ workItemId: `wi-${n}`, key: `PLT-${n}`, title });

/** The week of 10 to 16 March 2031, read on Monday the 17th unless `asOf` says another day. */
export function statusFacts({ asOf = '2031-03-17' }: { asOf?: string } = {}): ProjectStatusFacts {
    return {
        project: { id: 'p1', key: 'PLT', name: 'Platform' },
        period: { from: '2031-03-10', to: '2031-03-16', asOf, timeZone: 'Europe/Sofia' },
        openNow: 7,
        done: { total: 2, items: [{ ...item(1, 'Sign-in page'), on: '2031-03-11' }], more: 1 },
        added: {
            total: 3,
            items: [
                { ...item(2, 'Export to CSV'), how: 'CREATED', on: '2031-03-12' },
                { ...item(5, 'Old request'), how: 'BACK', on: '2031-03-13' },
                { ...item(6, 'From the other team'), how: 'MOVED_IN', on: '2031-03-14' },
            ],
            more: 0,
            byHow: { CREATED: 1, IMPORTED: 0, MOVED_IN: 1, BACK: 1 },
        },
        left: { total: 1, items: [{ ...item(7, 'Not ours'), how: 'MOVED', on: '2031-03-12' }], more: 0, byHow: { MOVED: 1, CANCELLED: 0, DELETED: 0 } },
        slipped: {
            total: 1,
            items: [{ ...item(3, 'Billing'), from: '2031-03-14', to: '2031-03-20', workingDays: 4 }],
            more: 0,
            record: { covers: 'WHOLE' },
            undated: { total: 1, items: [{ ...item(8, 'Some day'), from: '2031-03-13' }], more: 0 },
            earlier: 1,
        },
        blocked: { total: 1, items: [{ ...item(3, 'Billing'), dueDate: '2031-03-20', blockers: [item(4, 'Contract')], moreBlockers: 0, hiddenBlockers: 2 }], more: 0 },
        signals: {
            longStarted: { raised: true, limit: 9, history: { from: '2030-12-24', to: asOf, measured: 24, needed: 10 }, items: { total: 1, items: [{ ...item(9, 'Rewrite'), startedOn: '2031-02-03', age: 30 }], more: 0 } },
            criticalBlockers: { raised: true, schedule: 'KNOWN', items: { total: 1, items: [{ ...item(4, 'Contract'), lateDays: 2, holdsUp: [item(3, 'Billing')], moreHeldUp: 1 }], more: 0 } },
            scopeGrowth: { raised: true, added: 3, done: 2, left: 1 },
        },
    };
}
