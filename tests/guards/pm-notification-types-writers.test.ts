/**
 * Who may name and write the PM module's notification and email types (owner
 * decisions 812 and 842; Islestone module A12b, which replaced the guard that
 * held them unwritten until the module's notifications arrived).
 *
 *   1. No file in `src/` outside the module's own directories names one. A
 *      Platform reader that must word or list a module's bell asks the
 *      registry, `src/lib/modules/notification-sentences.ts`, by prefix.
 *   2. Inside the module, the bell types are named by the sentences file and
 *      by the usecase that says who hears, and written by ONE writer, which
 *      asks the workspace's mute list first and tags the row with the module.
 *      No other module file touches Platform's notification table.
 *   3. A bell type has a sentence, or is on the list of those that wait for
 *      their area: a type is in exactly one of the two, so a new writer adds
 *      its sentence and takes its type off the list.
 */
import * as fs from 'node:fs';

import { PM_BELLS } from '@/lib/modules/pm/notification-sentences';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const SCHEMA = fs.readFileSync('prisma/schema/enums.prisma', 'utf8');
const enumBody = (name: string) => {
    const m = new RegExp(`enum\\s+${name}\\s*\\{([^}]*)\\}`).exec(SCHEMA);
    return m?.[1] ?? '';
};
const pmValues = (name: string) => [...enumBody(name).matchAll(/^\s*(PM_[A-Z_]+)\s*$/gm)].map((m) => m[1]!);

/** The module's own code: its tree as ported, its notifications layer included (A12b). */
const MODULE_DIRS = [
    /^src\/lib\/modules\/pm\//,
    /^src\/lib\/pm\//,
    /^src\/app-layer\/modules\/pm\//,
    /^src\/app-layer\/(?:usecases|repositories|policies|domain|schemas|notifications)\/pm\//,
    /^src\/components\/pm\//,
    /^src\/app\/(?:api\/)?t\/\[tenantSlug\]\/(?:\(app\)\/)?(?:admin\/)?pm\//,
];

const SENTENCES = 'src/lib/modules/pm/notification-sentences.ts';
const RECIPIENTS = 'src/app-layer/usecases/pm/bells.ts';
const WRITER = 'src/app-layer/notifications/pm/bells.ts';

/** The bell types whose area is not ported yet: nothing writes them, so they have no sentence. */
const AWAITING: readonly string[] = [
    'PM_WORK_ITEM_DUE',
    'PM_WORK_ITEM_MENTIONED',
    'PM_WORK_ITEM_REVIEW_REQUESTED',
    'PM_WORK_ITEM_REVIEW_DUE',
    'PM_WORK_ITEM_REVIEW_RETURNED',
    'PM_WORK_ITEM_REVIEW_COMPLETED',
    'PM_CALENDAR_CHANGE_NOT_APPLIED',
    'PM_TIMESHEET_SUBMITTED',
    'PM_TIMESHEET_RETURNED',
    'PM_TIMESHEET_APPROVED',
    'PM_TIMESHEET_REMINDER',
    'PM_TIME_OFF_CHANGED_BY_OTHER',
    'PM_PAGE_MENTIONED',
    'PM_PAGE_COMMENTED',
    'PM_FILE_QUARANTINED',
    'PM_FILE_UNCHECKED',
];

const sources = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] })
    .map(repoRelative)
    .map((rel) => ({ rel, code: codeOf(fs.readFileSync(rel, 'utf8')) }));
const inModule = (rel: string) => MODULE_DIRS.some((d) => d.test(rel));

describe('the PM notification types', () => {
    const bells = pmValues('NotificationType');
    const emails = pmValues('EmailNotificationType');
    const naming = (values: readonly string[]) => new RegExp(`\\b(?:${values.join('|')})\\b`);

    it('are in the enums (the denominator)', () => {
        expect(bells).toContain('PM_WORK_ITEM_ASSIGNED');
        expect(bells.length).toBe(21);
        expect(emails).toContain('PM_NOTIFICATION_DIGEST');
        expect(emails.length).toBe(13);
        expect(sources.length).toBeGreaterThan(3000);
    });

    it('are named by no file in src outside the module', () => {
        const pattern = naming([...bells, ...emails]);
        expect(sources.filter((f) => !inModule(f.rel) && pattern.test(f.code)).map((f) => f.rel)).toEqual([]);
    });

    it('each bell type has a sentence or waits for its area, never both', () => {
        const worded = [...new Set(Object.values(PM_BELLS).map((s) => s.type as string))];
        expect([...worded, ...AWAITING].sort()).toEqual([...bells].sort());
    });

    it('a bell type is named only where its words and its recipients are decided', () => {
        // Four names are email types too; the module's emails name those.
        const only = naming(bells.filter((b) => !emails.includes(b)));
        const namers = sources.filter((f) => inModule(f.rel) && only.test(f.code)).map((f) => f.rel);
        expect(namers.filter((rel) => rel !== SENTENCES && rel !== RECIPIENTS)).toEqual([]);
        expect(namers).toEqual(expect.arrayContaining([SENTENCES, RECIPIENTS]));
    });

    it('one module file writes the notification table, and one file calls it', () => {
        const touches = /\b(?:db|tx|prisma|after)\.notification\b|INSERT\s+INTO\s+(?:"public"\.)?"Notification"/;
        expect(sources.filter((f) => inModule(f.rel) && touches.test(f.code)).map((f) => f.rel)).toEqual([WRITER]);
        expect(sources.filter((f) => /\bwritePmBells\b/.test(f.code)).map((f) => f.rel).sort()).toEqual([WRITER, RECIPIENTS].sort());
    });

    it('the writer asks the mute list before it writes, and tags the row with the module', () => {
        const writer = sources.find((f) => f.rel === WRITER)!.code;
        const asked = writer.indexOf('await isInAppTypeEnabled(');
        const wrote = writer.indexOf('.notification.createMany(');
        expect(asked).toBeGreaterThan(-1);
        expect(wrote).toBeGreaterThan(asked);
        expect(writer).toMatch(/sourceModule: 'PM'/);
        expect(writer).toMatch(/skipDuplicates: true/);
    });
});
