/**
 * Switches ERP on for the one workspace named here (owner decision,
 * 2027-01-01). Run in the `app` container by the `VM apply` actions
 * `erp-on-preflight` and `erp-on` as `node dist/erp-on.mjs`, so it takes an
 * approval and no platform key on anybody's computer.
 *
 * ERP is open in a workspace only when four things hold, and this sets the two
 * that are rows: its organization is granted ERP, and the organization's
 * commercial term for ERP is full (self-hosted billing gives it by itself;
 * otherwise the operator activates the plan, the first customers paying by
 * hand, owner decision 2026-12-22). The third is the release flag,
 * `MODULE_PREVIEW_ERP_TENANTS` in `deploy/docker-compose.prod.yml`, which a
 * `VM apply` `apply` carries to the server. The fourth is the workspace's own
 * switch on the organization's modules page, which is a person's and is never
 * turned here.
 *
 * ## Which workspace
 *
 * `WORKSPACE_SLUG`, in this file and nowhere else: the workflow takes no input.
 * The grant is the organization's, and the release flag holds every other
 * workspace of it back, so naming another one is a pull request that changes
 * both. A plan somebody suspended or ended is never started again from here.
 *
 * ## Output
 *
 * The slug, states and counts, each line starting `[erp-on] `. Never the
 * organization's name, a person or an email address: the log is public.
 *
 * `scripts/erp-on-main.ts` is the entry; this module only exports. Undoing it is
 * described in docs/deployment.md.
 */
import type { ModuleCommercialTerm } from '@/lib/billing/module-plans';
import type { ProductEdition } from '@/lib/edition/edition';

/** The workspace its owner named on 2027-01-01. */
export const WORKSPACE_SLUG = 'inflect-ltd-mo94mi34';

/** The activation's own id: one plan event, however often the action runs. */
export const ACTIVATION_EVENT_ID = `vm-apply:erp-on:${WORKSPACE_SLUG}`;

const TAG = '[erp-on]';

export interface ErpOrganizationFacts {
    slug: string;
    edition: ProductEdition;
    /** Live workspaces of the organization, this one included. */
    workspaces: number;
    granted: boolean;
    billingMode: 'SAAS' | 'SELFHOSTED';
    term: Pick<ModuleCommercialTerm, 'access' | 'phase'>;
}

export interface ErpOnFacts {
    organization: ErpOrganizationFacts | null;
    /** The workspace switched ERP off for itself. */
    switchedOff: boolean;
    /** The running app's release flag names the workspace. */
    flagNamesIt: boolean;
    /** What the module gate answers for the workspace now. */
    open: boolean;
}

export interface ErpOnDeps {
    read(workspaceSlug: string): Promise<ErpOnFacts | null>;
    grant(organizationSlug: string): Promise<void>;
    /** Activate the ERP plan as the operator; the outcome the writer recorded. */
    activate(organizationSlug: string): Promise<string>;
    print(line: string): void;
}

/** Nobody has decided anything about the organization's ERP plan yet. */
const needsPlan = (org: ErpOrganizationFacts): boolean => org.term.phase === 'NO_SUBSCRIPTION';

/** Why ERP may not be switched on here, or null. */
export function refusalOf(facts: ErpOnFacts): string | null {
    const org = facts.organization;
    if (!org) return 'the workspace belongs to no organization, and ERP is given to an organization';
    if (org.edition === 'AUDIT') return 'its organization is an audit firm, which is not offered ERP';
    if (facts.switchedOff) return 'the workspace switched ERP off for itself on the modules page';
    if (org.term.access !== 'FULL' && !needsPlan(org)) return `the organization's ERP plan reads ${org.term.phase}: a person decides that first`;
    return null;
}

function reportOf(facts: ErpOnFacts): string {
    const org = facts.organization;
    const about = org
        ? `organization edition ${org.edition} with ${org.workspaces} workspace(s), billing ${org.billingMode}, ERP granted ${org.granted ? 'yes' : 'no'}, ERP plan ${org.term.access} (${org.term.phase})`
        : 'no organization';
    return `workspace ${WORKSPACE_SLUG}: ${about}, switched off by the workspace ${facts.switchedOff ? 'yes' : 'no'}, release flag names it ${facts.flagNamesIt ? 'yes' : 'no'}, ERP open ${facts.open ? 'yes' : 'no'}`;
}

/** The report, and with `--confirm` the change. Answers the exit code. */
export async function runErpOn(argv: readonly string[], deps: ErpOnDeps): Promise<number> {
    const say = (line: string) => deps.print(`${TAG} ${line}`);
    if (argv.some((a) => a !== '--confirm')) {
        say('usage: erp-on [--confirm]');
        return 2;
    }
    const facts = await deps.read(WORKSPACE_SLUG);
    if (!facts) {
        say(`REFUSED: there is no live workspace with the short name ${WORKSPACE_SLUG}.`);
        return 1;
    }
    say(reportOf(facts));
    const refusal = refusalOf(facts);
    const org = facts.organization;
    if (refusal || !org) {
        say(`REFUSED: ${refusal}. Nothing was changed.`);
        return 1;
    }
    const todo = [...(org.granted ? [] : ['the grant']), ...(needsPlan(org) ? ['the plan'] : [])];
    const flagLine = 'the release flag does not name the workspace on this server yet: ERP opens after `VM apply` with `apply`';
    if (todo.length === 0) {
        say(facts.open ? 'ERP is on already: nothing to do' : `the grant and the plan are in place: nothing to do. ${flagLine}`);
        return 0;
    }
    if (!argv.includes('--confirm')) {
        say(`it can be switched on; still to do: ${todo.join(' and ')}. Nothing was changed.`);
        return 0;
    }
    if (!org.granted) await deps.grant(org.slug);
    if (needsPlan(org)) say(`plan activation recorded: ${await deps.activate(org.slug)}`);
    const after = await deps.read(WORKSPACE_SLUG);
    if (after) say(reportOf(after));
    if (!after?.organization?.granted || after.organization.term.access !== 'FULL') {
        say('FAILED: the grant and a full plan do not both read back after the change');
        return 1;
    }
    if (after.flagNamesIt && !after.open) {
        say('FAILED: everything is in place and ERP still reads closed');
        return 1;
    }
    say(after.open ? 'done: ERP is on for the workspace' : `done: the grant and the plan are in place. ${flagLine}`);
    return 0;
}

/** The command's real reads and writes; exported for its database test. */
export async function productionDeps(): Promise<ErpOnDeps> {
    const { default: prisma } = await import('@/lib/prisma');
    const { coerceEdition } = await import('@/lib/edition/edition');
    const { moduleFlagAdmits } = await import('@/lib/modules/tenant-modules');
    const { readHeldModules, readOrganizationLiveGrants } = await import('@/lib/server/module-grants.server');
    const { setOrganizationModuleGrantAsPlatform } = await import('@/app-layer/usecases/org-module-grants');
    const { getOrganizationModuleSubscriptionsAsPlatform, recordModuleBillingEvent } = await import('@/app-layer/usecases/module-subscriptions');

    const organizationFacts = async (id: string): Promise<ErpOrganizationFacts | null> => {
        const row = await prisma.organization.findUnique({
            where: { id },
            select: { slug: true, productEdition: true, _count: { select: { tenants: { where: { deletedAt: null } } } } },
        });
        if (!row) return null;
        const plans = await getOrganizationModuleSubscriptionsAsPlatform({ organizationSlug: row.slug });
        const term = plans.terms.find((t) => t.module === 'ERP');
        if (!term) throw new Error('no ERP term');
        return {
            slug: row.slug,
            edition: coerceEdition(row.productEdition),
            workspaces: row._count.tenants,
            granted: (await readOrganizationLiveGrants(id)).includes('ERP'),
            billingMode: plans.billingMode,
            term,
        };
    };

    return {
        read: async (slug) => {
            const tenant = await prisma.tenant.findUnique({
                where: { slug },
                select: { id: true, slug: true, organizationId: true, deletedAt: true },
            });
            if (!tenant || tenant.deletedAt) return null;
            const optOut = await prisma.tenantModuleOptOut.findFirst({ where: { tenantId: tenant.id, module: 'ERP' }, select: { id: true } });
            return {
                organization: tenant.organizationId ? await organizationFacts(tenant.organizationId) : null,
                switchedOff: optOut !== null,
                flagNamesIt: moduleFlagAdmits('ERP', tenant.slug),
                open: (await readHeldModules(tenant)).includes('ERP'),
            };
        },
        grant: async (organizationSlug) => {
            await setOrganizationModuleGrantAsPlatform({ organizationSlug, module: 'ERP', granted: true });
        },
        activate: async (organizationSlug) => {
            const result = await recordModuleBillingEvent({
                organizationSlug,
                provider: 'OPERATOR',
                providerEventId: ACTIVATION_EVENT_ID,
                offer: 'ERP',
                kind: 'ACTIVATED',
                occurredAt: new Date(),
            });
            return result.code ? `${result.outcome} ${result.code}` : result.outcome;
        },
        print: (line) => console.log(line),
    };
}

export async function main(argv: readonly string[]): Promise<number> {
    let code = 1;
    try {
        code = await runErpOn(argv, await productionDeps());
    } catch (err) {
        // A message can carry a row's values; the class says enough.
        console.log(`${TAG} FAILED: ${err instanceof Error ? err.constructor.name : 'unknown error'}`);
    } finally {
        const { default: prisma } = await import('@/lib/prisma');
        await prisma.$disconnect().catch(() => undefined);
    }
    return code;
}
