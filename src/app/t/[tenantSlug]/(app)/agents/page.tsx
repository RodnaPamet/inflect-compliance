import { getTranslations } from 'next-intl/server';

import { auth } from '@/auth';
import { getTenantCtx } from '@/app-layer/context';
import { oversightReadsFor } from '@/app-layer/usecases/agent-oversight-settings';
import {
    getAgentGovernanceStatus,
    getAgenticAssuranceSignals,
    listAgentKpiCounts,
    listRegisteredAgents,
    parseAgentListFilters,
} from '@/app-layer/usecases/agent-registry';
import { countAgentProposalsAwaitingReview } from '@/app-layer/usecases/agent-proposals';
import { listAssignableUsers } from '@/app-layer/usecases/tenant-admin';
import { listVendors } from '@/app-layer/usecases/vendor';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { mayReadAgentActivity, mayReadAgentInventory } from '@/lib/permissions';
import {
    agentMemoryAffordances,
    agentRegisterAffordances,
    edgeAdmitsAgentAdminWrite,
} from '@/lib/agentic/agent-register-affordances';
import { AgentsClient, type AgentRow } from './AgentsClient';
import type { OwnerOption, VendorOption } from './NewAgentModal';

export const dynamic = 'force-dynamic';

/** How many agents the register shows at once; a longer register says so. */
const AGENT_REGISTER_PAGE = 200;
/** The supplier picker's first page; typing searches past it. */
const VENDOR_PICKER_INITIAL = 200;

/**
 * THE AGENT REGISTER — Server Component, and a standard list page.
 *
 * `/agents`, a top-level sidebar destination beside `/policies` and `/vendors`
 * (AGENTIC UI 1/4, #2421). It used to live at `/admin/agents` and the whole
 * agentic feature was reachable through exactly one thing: a pill labelled
 * "MCP" on the admin landing page. An acronym on a settings page is not
 * navigation.
 *
 * ── WHY THE FILTERS AND THE COUNTS ARE BOTH SERVER-SIDE ─────────────────────
 *
 * This page used to SSR every agent and let the browser filter the array. That
 * is survivable while the table is the only consumer. It stops being
 * survivable the moment a KPI card quotes a number, because the card's filter
 * resolves against the whole tenant while the array is capped — so the card
 * reads 3 and the click produces 47 (#1905). Both halves therefore moved
 * together: `parseAgentListFilters` turns the query string the FilterProvider
 * writes into the repository's filter shape, `listRegisteredAgents` applies it
 * in SQL, and `listAgentKpiCounts` counts with the SAME predicate builder and
 * one term swapped per card.
 *
 * The client still owns the filter UI. Changing a filter pushes to the URL,
 * which re-runs this component (`force-dynamic`) and hands back rows and counts
 * that agree with each other by construction.
 *
 * ── THE GATE IS HERE AS WELL AS IN THE USECASE ──────────────────────────────
 *
 * `listRegisteredAgents` asserts the inventory read itself (#2433, and since
 * #3710 that read is `admin.agent_registry_view` OR `admin.agent_registry` —
 * `mayReadAgentInventory`), and that is the real boundary. This page ALSO
 * refuses, ahead of it, so a caller without either key gets the ForbiddenPage
 * every other gated surface shows rather than an error boundary — and so no
 * data fetch is started for a caller who is not entitled to any of it.
 *
 * A reader holding only the view key (AUDITOR) gets the same page with every
 * write withheld: no "Agent" button, a read-only concurrency cap, and no link
 * to the assurance surfaces the register key gates.
 *
 * The owner picker is fed from ACTIVE memberships only, because the usecase
 * refuses anything else — offering a name the server will reject is a form that
 * lies. The vendor list is fed for the same reason on the third-party branch.
 */
export default async function AgentRegisterPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const resolved = await params;
    const ctx = await getTenantCtx(resolved);

    if (!mayReadAgentInventory(ctx.appPermissions?.admin)) {
        const t = await getTranslations('agents');
        return (
            <ForbiddenPage
                title={t('register.accessTitle')}
                message={t('register.accessMessage')}
            />
        );
    }

    const filters = parseAgentListFilters(await searchParams);
    // Whether this reader may list suppliers at all. Asked rather than caught:
    // a role that may read the agent inventory need not read vendors (a custom
    // role can hold the one without the other), and `listVendors` refuses it.
    // An unguarded call inside the `Promise.all` took the whole register down
    // for that role (#4471); the picker is disabled for it instead.
    const canListVendors = ctx.appPermissions?.vendors?.view === true;

    const [agentPage, kpiCounts, governance, assurance, proposalsAwaitingReview, members, vendors] =
        await Promise.all([
            // One past the page, so a register longer than the page is a fact
            // this page holds rather than one it cannot see (#4471).
            listRegisteredAgents(ctx, { filters, take: AGENT_REGISTER_PAGE + 1 }),
            listAgentKpiCounts(ctx, filters),
            getAgentGovernanceStatus(ctx),
            // Best-effort, like the proposal badge beside it: a reader who may
            // see the register but not the audit trail still gets the register,
            // and an absent panel is the honest rendering of "this page cannot
            // tell you" — a zeroed one would not be.
            getAgenticAssuranceSignals(ctx).catch(() => null),
            // The ViewsMenu badge. Best-effort: a reader who may read the
            // register but not the proposal queue still gets the register
            // rather than an error, and an absent badge is the honest
            // rendering of "this page cannot tell you".
            countAgentProposalsAwaitingReview(ctx).catch(() => null),
            listAssignableUsers(ctx),
            // The picker's FIRST page. The modal searches every vendor by name
            // as the operator types, so a supplier past this page is still
            // reachable (#4471).
            canListVendors
                ? listVendors(ctx, {}, { take: VENDOR_PICKER_INITIAL })
                : Promise.resolve([] as { id: string; name: string }[]),
        ]);
    const truncated = agentPage.length > AGENT_REGISTER_PAGE;
    const agents = truncated ? agentPage.slice(0, AGENT_REGISTER_PAGE) : agentPage;

    // The register writes this reader is offered, asked of the same three gates
    // a write passes — the edge, the route key and the usecase floor — so a
    // control is shown exactly where the server takes it. See the module.
    const session = await auth();
    const affordances = agentRegisterAffordances(
        ctx,
        edgeAdmitsAgentAdminWrite(resolved.tenantSlug, session?.user),
    );

    // `listAssignableUsers`, not `listTenantMembers`: it is ACTIVE-only by
    // construction, which is exactly the population the usecase will accept as
    // an owner. Offering a name the server is going to reject is a form that
    // lies about what it can do.
    const owners: OwnerOption[] = members.map((m) => ({
        id: m.id,
        label: m.name ?? m.email,
    }));

    const vendorOptions: VendorOption[] = vendors.map((v: { id: string; name: string }) => ({
        id: v.id,
        name: v.name,
    }));

    return (
        <AgentsClient
            initialRows={JSON.parse(JSON.stringify(agents)) as AgentRow[]}
            tenantSlug={resolved.tenantSlug}
            owners={owners}
            vendors={vendorOptions}
            kpiCounts={kpiCounts}
            governance={governance}
            assurance={assurance}
            proposalsAwaitingReview={proposalsAwaitingReview}
            truncated={truncated}
            truncationCap={AGENT_REGISTER_PAGE}
            canListVendors={canListVendors}
            canWrite={affordances.canManage}
            canSetCapacity={affordances.canAdminister}
            // The setup's two gates (#5014): the register write the route
            // takes, and the test-plan key both of its writes take.
            canScheduleChecks={affordances.canManage && ctx.appPermissions?.tests?.create === true}
            // The assurance views gate themselves on the register KEY alone —
            // they are pages, not admin API writes — so the menu entry asks
            // the key, not the write affordance above.
            canInvestigate={ctx.appPermissions?.admin?.agent_registry === true}
            oversightReads={await oversightReadsFor(ctx)}
            // The proposal queue is gated at its own page on `admin.view` OR the
            // view key (`mayReadAgentActivity`, #3710), NOT on the register key
            // — see the note there. The menu entry has to ask the same question
            // the destination asks, or it offers a link that renders a
            // ForbiddenPage.
            canReviewProposals={mayReadAgentActivity(ctx.appPermissions?.admin)}
            canCompose={Boolean(ctx.appPermissions?.admin?.view)}
            canSetOrphanPass={Boolean(ctx.appPermissions?.admin?.tenant_lifecycle)}
            // The Memory page's own two gates (agent memory, Step 9).
            canReadMemories={agentMemoryAffordances(ctx, resolved.tenantSlug, session?.user).canRead}
        />
    );
}
