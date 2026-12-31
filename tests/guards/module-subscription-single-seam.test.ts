/**
 * Inflect Business P12.1a — the module subscription tables have one writer.
 *
 * `OrganizationModuleSubscription` is an organization's commercial right to a
 * module offer, and `ModuleBillingEvent` the log of every event that moved
 * it. A second writer would be a second way to buy a module, and one that
 * skipped the event log, the stale-event rule or the organization's lock. This
 * guard holds the shape over the source:
 *
 *   - only `src/app-layer/usecases/module-subscriptions.ts` writes either
 *     table's delegate, through any client, and no raw SQL in `src/` names
 *     either, but the gates' one read (`isGateFactsRead`), whose answer
 *     `module-grants.server.ts` alone weighs;
 *   - the subscriptions are read for ACCESS in one place,
 *     `src/lib/server/module-grants.server.ts` (P12.1b), and only read there:
 *     a second access reader would be a second answer to "may this workspace
 *     use the module", which the module gate exists to give once;
 *   - the event command has exactly one caller, a platform-key route outside
 *     the tenant and organization trees that checks the key before it calls;
 *   - the platform's own schedule (P12.2c) ends a lapsed subscription and
 *     reads the subscriptions for it through two commands of the writer,
 *     called by the lifecycle job alone, and never calls the event command
 *     itself: its `LIFECYCLE` provider is the writer's to name;
 *   - an organization owner's trial (P12.2d, the sandbox checkout) is started
 *     through one command of the writer, called by the owner's trial route
 *     alone, which takes `canManageModules`; the command asks for an owner
 *     before it calls the event command, and names `SANDBOX` and
 *     `TRIAL_STARTED` itself, so the route chooses neither;
 *   - what a card pays for (8.7a) reaches the writer through one command that
 *     names `STRIPE` itself, called by the payment webhook alone, after it has
 *     checked Stripe's signature.
 *
 * The behaviour is in `tests/integration/module-subscriptions.test.ts`.
 */
import { isGateFactsRead } from '../helpers/gate-facts';
import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf, functionBodyOf } from '../helpers/source-blocks';
import * as fs from 'node:fs';

const WRITER = 'src/app-layer/usecases/module-subscriptions.ts';
const PLATFORM_ROUTE = 'src/app/api/admin/organizations/[slug]/module-subscriptions/route.ts';
/** The module gate: the one reader of the subscriptions for access (P12.1b). */
const ACCESS_READER = 'src/lib/server/module-grants.server.ts';
/** The daily lifecycle pass (P12.2c). */
const LIFECYCLE_JOB = 'src/app-layer/jobs/module-subscription-lifecycle.ts';
/** The owner's trial (P12.2d). */
const OWNER_TRIAL_ROUTE = 'src/app/api/org/[orgSlug]/module-plans/trials/route.ts';
/** What an organization pays for by card (8.7a), from Stripe's webhook. */
const CARD_USECASE = 'src/app-layer/usecases/module-card-payments.ts';
const PAYMENT_WEBHOOK = 'src/app/api/stripe/webhook/route.ts';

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

    it('are read by the subscription usecase and the module gate alone', () => {
        const readers = sources.filter((s) => delegateCalls(s.code).length > 0).map((s) => s.rel);
        expect(readers.sort()).toEqual([WRITER, ACCESS_READER].sort());
    });

    it('the module gate reads the subscriptions only, and never the event log', () => {
        const calls = delegateCalls(sources.find((s) => s.rel === ACCESS_READER)?.code ?? '');
        expect(calls).toEqual([{ table: 'organizationModuleSubscription', verb: 'findMany' }]);
    });

    it('no raw SQL in src names either table, but the gates’ one read', () => {
        const offenders = sources
            .filter((s) => /"(OrganizationModuleSubscription|ModuleBillingEvent)"/.test(s.code) && !isGateFactsRead(s))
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

    it('the schedule ends and reads subscriptions through the writer, from the lifecycle job alone', () => {
        for (const command of ['offboardLapsedModuleSubscription', 'readModuleSubscriptionsForLifecycle']) {
            const callers = sources
                .filter((s) => s.rel !== WRITER && new RegExp(`\\b${command}\\b`).test(s.code))
                .map((s) => s.rel);
            expect({ command, callers }).toEqual({ command, callers: [LIFECYCLE_JOB] });
        }
        // The provider the platform route may name stays the operator's two.
        const writer = sources.find((s) => s.rel === WRITER)?.code ?? '';
        expect(writer).toMatch(/OPERATOR_BILLING_PROVIDERS = \['SANDBOX', 'OPERATOR'\] as const/);
    });

    it("an owner's trial goes through the writer, from the owner's trial route alone, an owner asked first", () => {
        const callers = sources
            .filter((s) => s.rel !== WRITER && /\bstartModuleTrialAsOwner\b/.test(s.code))
            .map((s) => s.rel);
        expect(callers).toEqual([OWNER_TRIAL_ROUTE]);
        const route = sources.find((s) => s.rel === OWNER_TRIAL_ROUTE)?.code ?? '';
        expect(route).toContain("requireOrgPermission<{ orgSlug: string }>('canManageModules'");
        const command = functionBodyOf(sources.find((s) => s.rel === WRITER)?.code ?? '', 'startModuleTrialAsOwner');
        const ownerAt = command.indexOf('isOrgOwner(ctx.orgRole)');
        const writeAt = command.indexOf('recordModuleBillingEvent(');
        expect(ownerAt).toBeGreaterThan(-1);
        expect(writeAt).toBeGreaterThan(ownerAt);
        expect(command).toContain("provider: 'SANDBOX'");
        expect(command).toContain("kind: 'TRIAL_STARTED'");
    });

    it('what a card pays for goes through the writer, from the payment webhook, its signature checked first, and the daily comparison', () => {
        const callersOf = (command: string, own: string) =>
            sources.filter((s) => s.rel !== own && new RegExp(`\\b${command}\\b`).test(s.code)).map((s) => s.rel);
        expect(callersOf('applyCardPayments', WRITER)).toEqual([CARD_USECASE]);
        expect(callersOf('applyModuleCardEvent', CARD_USECASE)).toEqual([PAYMENT_WEBHOOK]);
        // The daily comparison reads Stripe itself, so it needs no signature.
        expect(callersOf('compareCardPayments', CARD_USECASE)).toEqual([LIFECYCLE_JOB]);
        expect(callersOf('readCardPayingOrganizations', CARD_USECASE)).toEqual([LIFECYCLE_JOB]);
        const route = sources.find((s) => s.rel === PAYMENT_WEBHOOK)?.code ?? '';
        const post = route.slice(route.indexOf('export async function POST'));
        const signatureAt = post.indexOf('constructWebhookEvent(');
        const applyAt = post.indexOf('applyModuleCardEvent(');
        expect(signatureAt).toBeGreaterThan(-1);
        expect(applyAt).toBeGreaterThan(signatureAt);
        // The one place that names the provider: no other command can write as Stripe.
        const command = functionBodyOf(sources.find((s) => s.rel === WRITER)?.code ?? '', 'applyCardPayments');
        expect(command).toContain("provider: 'STRIPE'");
        const naming = sources.filter((s) => /provider: 'STRIPE'/.test(s.code)).map((s) => s.rel);
        expect(naming).toEqual([WRITER]);
    });
});
