/**
 * Inflect Business P12.1a — the module subscription tables have one writer.
 *
 * `OrganizationModuleSubscription` is an organization's commercial right to a
 * module offer, and `ModuleBillingEvent` the log of every event that moved
 * it. A second writer would be a second way to buy a module, and one that
 * skipped the event log, the stale-event rule or the organization's lock. This
 * guard holds the shape over the source:
 *
 *   - only `src/app-layer/usecases/module-subscriptions.ts` names either
 *     table's delegate, through any client, and no raw SQL in `src/` names
 *     either;
 *   - the event command has exactly one caller, a platform-key route outside
 *     the tenant and organization trees that checks the key before it calls.
 *
 * The behaviour is in `tests/integration/module-subscriptions.test.ts`.
 */
import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';
import * as fs from 'node:fs';

const WRITER = 'src/app-layer/usecases/module-subscriptions.ts';
const PLATFORM_ROUTE = 'src/app/api/admin/organizations/[slug]/module-subscriptions/route.ts';

const sources = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] })
    .map(repoRelative)
    .map((rel) => ({ rel, code: codeOf(fs.readFileSync(rel, 'utf8')) }));

const DELEGATE = /\.(organizationModuleSubscription|moduleBillingEvent)\.(\w+)\s*\(/g;
const WRITE_VERBS = new Set(['create', 'createMany', 'createManyAndReturn', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany']);

function delegateCalls(code: string): Array<{ table: string; verb: string }> {
    return [...code.matchAll(DELEGATE)].map((m) => ({ table: m[1], verb: m[2] }));
}

describe('the module subscription tables', () => {
    it('finds the writer it judges, writing both tables', () => {
        // The denominator: an empty population would pass every check below.
        const writer = sources.find((s) => s.rel === WRITER);
        const writes = delegateCalls(writer?.code ?? '').filter((c) => WRITE_VERBS.has(c.verb));
        expect(new Set(writes.map((w) => w.table))).toEqual(
            new Set(['organizationModuleSubscription', 'moduleBillingEvent']),
        );
    });

    it('are written by the subscription usecase alone', () => {
        const offenders = sources
            .filter((s) => s.rel !== WRITER && delegateCalls(s.code).some((c) => WRITE_VERBS.has(c.verb)))
            .map((s) => s.rel);
        expect(offenders).toEqual([]);
    });

    it('are read by the subscription usecase alone', () => {
        const readers = sources.filter((s) => delegateCalls(s.code).length > 0).map((s) => s.rel);
        expect(readers).toEqual([WRITER]);
    });

    it('no raw SQL in src names either table', () => {
        const offenders = sources
            .filter((s) => /"(OrganizationModuleSubscription|ModuleBillingEvent)"/.test(s.code))
            .map((s) => s.rel);
        expect(offenders).toEqual([]);
    });

    it('the event command is called from the platform route alone, which checks the key first', () => {
        const callers = sources
            .filter((s) => s.rel !== WRITER && /\brecordModuleBillingEvent\b/.test(s.code))
            .map((s) => s.rel);
        expect(callers).toEqual([PLATFORM_ROUTE]);
        const route = sources.find((s) => s.rel === PLATFORM_ROUTE)?.code ?? '';
        const post = route.slice(route.indexOf('export const POST'));
        const keyAt = post.indexOf('guard(req)');
        const writeAt = post.indexOf('recordModuleBillingEvent(');
        expect(keyAt).toBeGreaterThan(-1);
        expect(writeAt).toBeGreaterThan(keyAt);
        expect(route.indexOf('verifyPlatformApiKey(req)')).toBeGreaterThan(-1);
        expect(route).not.toMatch(/\b(getTenantCtx|getLegacyCtx|getOrgCtx|getServerSession|auth\(\))/);
    });
});
