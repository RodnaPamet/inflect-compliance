/**
 * A READ OF AUTOMATION RULES THROUGH THE OWNING CLIENT NAMES THE MODULE
 * (Inflect Business P11.3a).
 *
 * A module's rule is an `AutomationRule` whose `sourceModule` names the
 * module. Its row policy `module_visibility` hides it from a tenant
 * transaction that does not hold the module, but the dispatchers read rules
 * through the owning client, which no row policy binds. Without a
 * `sourceModule` term such a read would fire a module's rule for a legacy
 * event, chain into one, or start a sub-flow at one, in a workspace that no
 * longer holds the module.
 *
 * So every read of `AutomationRule` through the owning client says which
 * module's rules it means: `sourceModule: null` for the legacy product's, or
 * the module that owns the event (`moduleOfAutomationEvent`). There is no
 * allowlist: a new read names the module or moves inside a tenant transaction.
 */
import fs from 'node:fs';
import path from 'node:path';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { owningClientReadsNamingNoModule } from '../helpers/owning-client-module-reads';

const ROOT = path.resolve(__dirname, '../..');
const DELEGATES = ['automationRule'];

const files = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] }).map(repoRelative);

function offenders(rel: string, src: string): string[] {
    return owningClientReadsNamingNoModule(rel, src, DELEGATES);
}

describe('automation rule reads through the owning client name the module', () => {
    it('scanned the source tree', () => {
        expect(files.length).toBeGreaterThan(1000);
    });

    it('every read names `sourceModule`', () => {
        const found = files.flatMap((rel) => offenders(rel, fs.readFileSync(path.join(ROOT, rel), 'utf8')));
        expect(found).toEqual([]);
    });

    it('the dispatchers that load rules are in the population and pass', () => {
        for (const rel of [
            'src/app-layer/jobs/automation-event-dispatch.ts',
            'src/app-layer/jobs/rule-chain-dispatch.ts',
            'src/app-layer/jobs/subflow-dispatcher.ts',
            'src/app-layer/jobs/schedule-trigger-sweep.ts',
        ]) {
            const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
            const reads = src.match(/prisma\.automationRule\.find\w*\(/g) ?? [];
            expect(reads.length).toBeGreaterThan(0);
            expect(offenders(rel, src)).toEqual([]);
        }
    });

    it('the detector flags a read that names no module, and passes one that does', () => {
        expect(offenders('x.ts', `await prisma.automationRule.findMany({ where: { tenantId } });`)).toEqual([
            'x.ts: prisma.automationRule.findMany(…)',
        ]);
        expect(
            offenders('x.ts', `await prisma.automationRule.findFirst({ where: { tenantId, sourceModule: null } });`),
        ).toEqual([]);
        expect(
            offenders('x.ts', `async function scan(db: PrismaClient) { return db.automationRule.count({ where: {} }); }`),
        ).toEqual(['x.ts: db.automationRule.count(…)']);
        // A tenant transaction is not the owning client.
        expect(
            offenders('x.ts', `async function scan(db: PrismaTx) { return db.automationRule.findMany({ where: {} }); }`),
        ).toEqual([]);
    });
});
