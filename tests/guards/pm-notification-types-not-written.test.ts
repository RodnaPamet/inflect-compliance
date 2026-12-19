/**
 * The PM module's notification and email types arrive readers-first (owner
 * decisions 812 and 842; pull request P9): the enums carry them and nothing
 * writes them until the module's Inbox (A12), and then only the module's own
 * code, never a Platform or GRC file.
 *
 * So no file in `src/` outside the module's own directories names one of the
 * values. A Platform reader that must list them reads the enum, not a literal.
 */
import * as fs from 'node:fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const SCHEMA = fs.readFileSync('prisma/schema/enums.prisma', 'utf8');
const enumBody = (name: string) => {
    const m = new RegExp(`enum\\s+${name}\\s*\\{([^}]*)\\}`).exec(SCHEMA);
    return m?.[1] ?? '';
};
const pmValues = (name: string) => [...enumBody(name).matchAll(/^\s*(PM_[A-Z_]+)\s*$/gm)].map((m) => m[1]);

/**
 * The module's own code: its tree as ported (A2 onward put the usecases,
 * repositories, policies, domain and schemas under `src/app-layer/<layer>/pm/`,
 * the client code under `src/components/pm/` and `src/lib/pm/`).
 */
const MODULE_DIRS = [
    /^src\/lib\/modules\/pm\//,
    /^src\/lib\/pm\//,
    /^src\/app-layer\/modules\/pm\//,
    /^src\/app-layer\/(?:usecases|repositories|policies|domain|schemas)\/pm\//,
    /^src\/components\/pm\//,
    /^src\/app\/(?:api\/)?t\/\[tenantSlug\]\/(?:\(app\)\/)?(?:admin\/)?pm\//,
];

describe('the PM notification types', () => {
    const values = [...pmValues('NotificationType'), ...pmValues('EmailNotificationType')];

    it('are in the enums (the denominator)', () => {
        expect(pmValues('NotificationType')).toContain('PM_WORK_ITEM_ASSIGNED');
        expect(pmValues('NotificationType').length).toBe(21);
        expect(pmValues('EmailNotificationType')).toContain('PM_NOTIFICATION_DIGEST');
        expect(pmValues('EmailNotificationType').length).toBe(13);
    });

    it('are named by no file in src outside the module', () => {
        const pattern = new RegExp(`\\b(?:${values.join('|')})\\b`);
        const offenders = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] })
            .map(repoRelative)
            .filter((rel) => !MODULE_DIRS.some((d) => d.test(rel)))
            .filter((rel) => pattern.test(codeOf(fs.readFileSync(rel, 'utf8'))));
        expect(offenders).toEqual([]);
    });
});
