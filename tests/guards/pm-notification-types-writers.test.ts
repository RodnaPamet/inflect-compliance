/**
 * Who may name and write the PM module's notification and email types (owner
 * decisions 812 and 842; Islestone module A12b, which replaced the guard that
 * held them unwritten until the module's notifications arrived).
 *
 *   1. No file in `src/` outside the module's own directories names one. A
 *      Platform reader that must word or list a module's bell asks the
 *      registry, `src/lib/modules/notification-sentences.ts`, by prefix.
 *   2. Inside the module, the bell types are named by the sentences file, by
 *      the usecase that says who hears, and since A12e by the table of what
 *      members may choose and by the file of the rows' keys. They are written
 *      by ONE writer, which asks each person's choice under the workspace's
 *      mute list first and tags the row with the module. One other module file
 *      reads Platform's notification table, and it creates no row.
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
/** What a member may choose per type, and the keys that say what a row is about (A12e). */
const PREFERENCES = 'src/lib/modules/pm/notification-preferences.ts';
const KEYS = 'src/app-layer/domain/pm/bell-key.ts';
/** Reads the module's rows; never creates one (A12e). */
const READER = 'src/app-layer/repositories/pm/PmInboxRepository.ts';
/** The one read of the workspace's mute list and of members' choices. */
const DELIVERIES = 'src/app-layer/notifications/pm/deliveries.ts';

/**
 * The bell types nothing writes yet, so they have no sentence. They landed a release
 * before their writers (A31): a running version that does not know a value cannot read
 * a row that holds it, and a bell is read by every part of the product.
 */
const AWAITING: readonly string[] = [
    'PM_AUTOMATION_AUTHOR_LEFT',
    'PM_AUTOMATION_LIMIT_REACHED',
    'PM_AUTOMATION_NOTICE',
    'PM_AUTOMATION_RULE_HELD',
    'PM_CHAT_CHANNEL_REMOVED',
    'PM_CHAT_CONNECTION_STOPPED',
    'PM_CHECKLIST_RECORD_COMPLETED',
    'PM_CHECKLIST_SIGN_OFF_REQUESTED',
    'PM_EMAIL_COMMENT_NOT_POSTED',
    'PM_IMPORT_COMPLETED',
    'PM_IMPORT_FAILED',
    'PM_WEBHOOK_HELD',
    'PM_WORK_ITEM_COMMENTED',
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
        expect(bells.length).toBe(34);
        expect(emails).toContain('PM_NOTIFICATION_DIGEST');
        expect(emails.length).toBe(17);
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
        expect(namers.sort()).toEqual([SENTENCES, RECIPIENTS, PREFERENCES, KEYS].sort());
    });

    it('one module file writes the notification table, and one file calls it', () => {
        const touches = /\b(?:db|tx|prisma|after)\.notification\b|INSERT\s+INTO\s+(?:"public"\.)?"Notification"/;
        expect(sources.filter((f) => inModule(f.rel) && touches.test(f.code)).map((f) => f.rel).sort()).toEqual([WRITER, READER].sort());
        const creates = /\.notification\s*\.\s*(?:create|createMany|createManyAndReturn|upsert)\b|INSERT\s+INTO\s+(?:"public"\.)?"Notification"/;
        expect(sources.filter((f) => inModule(f.rel) && creates.test(f.code)).map((f) => f.rel)).toEqual([WRITER]);
        expect(sources.filter((f) => /\bwritePmBells\b/.test(f.code)).map((f) => f.rel).sort()).toEqual([WRITER, RECIPIENTS].sort());
    });

    it("the writer asks each person's choice, under the mute list, before it writes, and tags the row with the module", () => {
        const deliveries = sources.find((f) => f.rel === DELIVERIES)!.code;
        expect(deliveries).toMatch(/tenantNotificationSettings\.findUnique\([^;]*mutedInAppTypes: true/);
        expect(deliveries).toMatch(/resolveDelivery\(type, [^;]*, ceiling\)/);
        const writer = sources.find((f) => f.rel === WRITER)!.code;
        expect(writer).toMatch(/\.filter\(\(b\) => deliveryOf\(b\.userId, [^)]*\)\.inApp\)/);
        const asked = writer.indexOf('await readDeliveries(');
        const wrote = writer.indexOf('.notification.createMany(');
        expect(asked).toBeGreaterThan(-1);
        expect(wrote).toBeGreaterThan(asked);
        expect(writer).toMatch(/sourceModule: 'PM'/);
        expect(writer).toMatch(/skipDuplicates: true/);
    });
});
