/**
 * Fill each route's dynamic segments with a real record from the database.
 *
 * The audit and the mobile E2E project both read the seeded database directly
 * (Playwright specs already do, for example `control-evidence.spec.ts`): a
 * list page may open its rows with `router.push` rather than a link, so
 * scraping list pages for ids would miss half the detail pages.
 *
 * One resolver per dynamic route, keyed on the route PATTERN, because one
 * parameter name means different records on different routes (`runId` is a
 * workflow run under `agents/` and a test run under `tests/`). A route with no
 * resolver, or whose resolver finds no record, is reported as UNCAPTURED with
 * the reason — it is never silently dropped from the report.
 *
 * When the audit ran its fixture setup (`fixtures.ts`, `--create-records`), a
 * resolver whose record is missing names the fixture that should have made it,
 * and a fixture that FAILED turns the route's reason into "setup failed: <why>".
 * The public token routes are filled from the tokens the setup minted: the
 * product stores only their hashes, so no other source can hold one.
 */
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { existsSync, readFileSync } from 'node:fs';
import { BUSINESS_BOOKING_TOKEN_FILE, BUSINESS_SLUGS, businessSlugOf } from './business';
import type { AppRoute } from './routes';
import { CLIENT_TENANT_SLUG, fillPattern, PM_ORG_SLUG, PM_TENANT_SLUG } from './routes';
import { optionLabels } from './leaks';
import type { SetupOutcome } from './fixtures';

export const SEED_TENANT_SLUG = 'acme-corp';
export const SEED_ORG_SLUG = 'acme-org';

export interface ResolveContext {
    db: PrismaClient;
    tenantId: string;
    tenantSlug: string;
    orgId: string | null;
    orgSlug: string;
    /** The seed's PM workspace, where the `pm` audience's records are. Null: the database holds none. */
    pmTenantId?: string | null;
    /** The workspaces `business-seed.ts` made, id by address. */
    businessTenantIds?: ReadonlyMap<string, string>;
    /** What the fixture setup did, when it ran. */
    setup?: SetupOutcome;
}

type Values = Record<string, string>;
/**
 * The values for a route's non-slug segments; or those values and a query
 * string (a page that takes its token from `?t=`); or the reason there are
 * none, naming the fixture that should have provided the record.
 */
export type ResolverResult = Values | { values: Values; search: string } | { uncaptured: string; fixture?: string };
type Resolver = (c: ResolveContext) => Promise<ResolverResult>;

const T = '/t/[tenantSlug]';

/** `fixture` names the fixture (`fixtures.ts`) that creates the record; by default it is `what`. */
const one = (param: string, what: string, id: string | null | undefined, fixture = what): ResolverResult =>
    id ? { [param]: id } : { uncaptured: `the database holds no ${what}`, fixture };

/** A route opened with a token only the setup's mint ever holds in the clear. */
const minted = (c: ResolveContext, param: string, fixture: string, token: string | undefined): ResolverResult => {
    if (token) return { [param]: token };
    return c.setup
        ? { uncaptured: `the setup minted no ${fixture} token`, fixture }
        : { uncaptured: `${fixture} tokens are stored hashed; only the fixture setup (--create-records) mints one`, fixture };
};

const EXTERNAL_WRITE_PROVIDERS = ['a2a-peer', 'mcp-server'];

/** The connection the setup made, when there is one: every connection page then shows the same record. */
const connectionId = async ({ db, tenantId }: ResolveContext, externalOnly: boolean) =>
    (await db.integrationConnection.findFirst({
        where: externalOnly ? { tenantId, provider: { in: EXTERNAL_WRITE_PROVIDERS } } : { tenantId },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
    }))?.id;

/** The assessment whose link the setup minted, else any. */
const assessmentId = async (c: ResolveContext) =>
    c.setup?.tokens.vendorAssessment?.assessmentId
    ?? (await c.db.vendorAssessment.findFirst({ where: { tenantId: c.tenantId }, orderBy: { createdAt: 'asc' }, select: { id: true } }))?.id;

/**
 * Every dynamic route other than the bare tenant/org slug. A route missing
 * from this table is reported as "no resolver"; add one here when you add a
 * dynamic page.
 */
/**
 * The External auditor's namespace (#6043) admits that role alone, so its
 * pages are measured as the auditor the setup invites (`External auditor` in
 * `fixtures.ts`, the `external-auditor` audience). Without that membership
 * there is nobody to sign in as, and the routes are reported, not dropped.
 */
const externalAuditorMember = async ({ db, tenantId }: ResolveContext) =>
    !!(await db.tenantMembership.findFirst({ where: { tenantId, role: 'EXTERNAL_AUDITOR', status: 'ACTIVE' }, select: { id: true } }));
const NO_EXTERNAL_AUDITOR = { uncaptured: 'the database holds no External auditor', fixture: 'External auditor' } as const;

/**
 * The OPEN request in the seed's audit-firm client workspace that is asked of
 * somebody: the one the `Client request` fixture opens, asked of the seed's
 * Client, who as a client manager reads every such request of the company.
 */
export async function clientRequestId(db: PrismaClient): Promise<string | null> {
    const row = await db.auditEvidenceRequest.findFirst({
        where: { tenant: { slug: CLIENT_TENANT_SLUG }, status: 'OPEN', requestees: { some: {} } },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
    });
    return row?.id ?? null;
}

/** An ACTIVE Client of the seed's audit-firm client workspace. */
export async function clientUserId(db: PrismaClient): Promise<string | null> {
    const row = await db.tenantMembership.findFirst({
        where: { tenant: { slug: CLIENT_TENANT_SLUG }, role: { equals: 'CLIENT' }, status: 'ACTIVE' },
        orderBy: { createdAt: 'asc' },
        select: { userId: true },
    });
    return row?.userId ?? null;
}

const OLDEST = { createdAt: 'asc' } as const;

/** One record of the seed's PM workspace, by the id its page's address holds. */
const inPm = (param: string, what: string, find: (c: { db: PrismaClient; tenantId: string }) => Promise<{ id: string } | null>): Resolver =>
    async ({ db, pmTenantId }) => one(param, what, pmTenantId ? (await find({ db, tenantId: pmTenantId }))?.id : null);

/** One record of the workspace a CRM, ERP or client-data page is measured in (`business.ts`). */
const inBusiness = (route: string, param: string, what: string, find: (c: { db: PrismaClient; tenantId: string }) => Promise<{ id: string } | null>): Resolver =>
    async ({ db, businessTenantIds }) => {
        const tenantId = businessTenantIds?.get(businessSlugOf(`${T}/${route}`) ?? '');
        return one(param, what, tenantId ? (await find({ db, tenantId }))?.id : null);
    };

/** The seed's PM project, which every record of that workspace hangs on. */
const pmProjectRow = async ({ db, pmTenantId }: ResolveContext) =>
    pmTenantId ? db.project.findFirst({ where: { tenantId: pmTenantId, deletedAt: null, archivedAt: null }, orderBy: OLDEST, select: { id: true, keyPrefix: true } }) : null;
const pmProject: Resolver = async (c) => one('projectKey', 'PM project', (await pmProjectRow(c))?.keyPrefix);

/** A form of that workspace that takes requests; `access` asks for the kind anyone with the link opens. */
export const pmIntakeForm = async ({ db, tenantId }: { db: PrismaClient; tenantId: string }, access: 'MEMBERS' | 'PUBLIC') =>
    db.intakeForm.findFirst({ where: { tenantId, archivedAt: null, publishedAt: { not: null }, access }, orderBy: OLDEST, select: { id: true, publicId: true } });

const pmPage = inPm('pageId', 'PM page', ({ db, tenantId }) => db.page.findFirst({ where: { tenantId, kind: 'TEXT', deletedAt: null }, orderBy: OLDEST, select: { id: true } }));
const pmTeam = inPm('teamId', 'PM team', ({ db, tenantId }) => db.team.findFirst({ where: { tenantId }, orderBy: OLDEST, select: { id: true } }));
const pmType = inPm('typeId', 'PM work item type', ({ db, tenantId }) => db.workItemType.findFirst({ where: { tenantId, archivedAt: null }, orderBy: OLDEST, select: { id: true } }));

export const RESOLVERS: Readonly<Record<string, Resolver>> = {
    // One of the areas the setup shares (`AUDIT_EXTERNAL_AUDITOR_AREAS`).
    [`${T}/external-audit/[area]`]: async (c) => ((await externalAuditorMember(c)) ? { area: 'risks' } : NO_EXTERNAL_AUDITOR),
    // Only an audit pack has a detail page, and only a FROZEN or EXPORTED one
    // is in an External auditor's scope: the audit share link freezes one.
    [`${T}/external-audit/[area]/[id]`]: async (c): Promise<ResolverResult> => {
        if (!(await externalAuditorMember(c))) return NO_EXTERNAL_AUDITOR;
        const pack = await c.db.auditPack.findFirst({
            where: { tenantId: c.tenantId, deletedAt: null, status: { in: ['FROZEN', 'EXPORTED'] } },
            orderBy: { createdAt: 'desc' },
            select: { id: true },
        });
        return pack ? { area: 'audit-packs', id: pack.id } : { uncaptured: 'the database holds no frozen audit pack', fixture: 'audit share link' };
    },
    // The Client's request page (#6237), measured as the seed's Client in the
    // audit firm's client workspace (`client` audience): the request the
    // `Client request` fixture opens there, asked of that Client.
    [`${T}/client/requests/[requestId]`]: async ({ db }) =>
        one('requestId', 'evidence request asked of the seed Client', await clientRequestId(db), 'Client request'),
    // The PM module's record pages (Islestone module A3) open only in a
    // workspace that holds PM: the seed's own (`pm` audience).
    [`${T}/pm/cycles/[cycleId]`]: inPm('cycleId', 'PM cycle', ({ db, tenantId }) => db.cycle.findFirst({ where: { tenantId }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/pm/projects/[projectKey]`]: pmProject,
    [`${T}/pm/projects/[projectKey]/people`]: pmProject,
    [`${T}/pm/projects/[projectKey]/recipient-lists`]: pmProject,
    [`${T}/pm/projects/[projectKey]/status`]: pmProject,
    [`${T}/pm/projects/[projectKey]/status/reports`]: pmProject,
    [`${T}/pm/projects/[projectKey]/status/reports/[reportId]`]: async (c): Promise<ResolverResult> => {
        const project = await pmProjectRow(c);
        const report = project && (await c.db.statusReport.findFirst({ where: { tenantId: c.pmTenantId ?? '', projectId: project.id }, orderBy: OLDEST, select: { id: true } }));
        return project && report ? { projectKey: project.keyPrefix, reportId: report.id } : { uncaptured: 'the database holds no PM status report', fixture: 'PM status report' };
    },
    [`${T}/pm/projects/[projectKey]/milestones`]: pmProject,
    [`${T}/pm/projects/[projectKey]/milestones/[milestoneId]`]: async (c): Promise<ResolverResult> => {
        const project = await pmProjectRow(c);
        const milestone = project && (await c.db.milestone.findFirst({ where: { tenantId: c.pmTenantId ?? '', projectId: project.id }, orderBy: OLDEST, select: { id: true } }));
        return project && milestone ? { projectKey: project.keyPrefix, milestoneId: milestone.id } : { uncaptured: 'the database holds no PM milestone' };
    },
    [`${T}/pm/projects/[projectKey]/intake`]: pmProject,
    [`${T}/pm/work-items/[workItemKey]`]: async (c): Promise<ResolverResult> => {
        const project = await pmProjectRow(c);
        // The oldest: the seed's has a description, a comment and a goal.
        const item = project && (await c.db.workItem.findFirst({ where: { tenantId: c.pmTenantId ?? '', projectId: project.id, deletedAt: null }, orderBy: { number: 'asc' }, select: { number: true } }));
        return project && item ? { workItemKey: `${project.keyPrefix}-${item.number}` } : { uncaptured: 'the database holds no PM work item' };
    },
    [`${T}/pm/forms/[formId]`]: inPm('formId', 'PM intake form', (c) => pmIntakeForm(c, 'MEMBERS')),
    // The one the setup publishes to anyone with its link, as a stranger opens it.
    ['/pm-forms/[publicId]']: async (c) => one('publicId', 'PM public intake form', c.pmTenantId ? (await pmIntakeForm({ db: c.db, tenantId: c.pmTenantId }, 'PUBLIC'))?.publicId : null),
    // A confirmation token is stored hashed and sent by email, which the audit
    // reads none of: what a link that is used or too old shows is measured.
    ['/pm-forms/confirm/[token]']: async () => ({ token: 'mobile-audit-no-such-link' }),
    // A project's roadmap shown to anyone with a link (8.4e): its address is said once, to the setup that made it.
    ['/pm-share/[token]']: async (c) => minted(c, 'token', 'PM public link', c.setup?.tokens.pmPublicLink),
    [`${T}/pm/pages/[pageId]`]: pmPage,
    [`${T}/pm/analytics/dashboards/[dashboardId]`]: inPm('dashboardId', 'PM dashboard', ({ db, tenantId }) => db.dashboard.findFirst({ where: { tenantId, visibility: 'SHARED' }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/pm/pages/[pageId]/print`]: pmPage,
    [`${T}/pm/pages/[pageId]/versions`]: pmPage,
    [`${T}/pm/roadmap/goals/[goalId]`]: inPm('goalId', 'PM goal', ({ db, tenantId }) => db.goal.findFirst({ where: { tenantId, deletedAt: null }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/pm/roadmap/initiatives/[initiativeId]`]: inPm('initiativeId', 'PM initiative', ({ db, tenantId }) => db.initiative.findFirst({ where: { tenantId, deletedAt: null }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/pm/projects/[projectKey]/pages`]: pmProject,
    [`${T}/pm/checklists/[checklistId]`]: inPm('checklistId', 'PM checklist', ({ db, tenantId }) => db.checklist.findFirst({ where: { tenantId, archivedAt: null }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/pm/checklists/records/[recordId]`]: inPm('recordId', 'PM checklist record', ({ db, tenantId }) => db.checklistRecord.findFirst({ where: { tenantId }, orderBy: { id: 'asc' }, select: { id: true } })),
    [`${T}/pm/projects/[projectKey]/checklists`]: pmProject,
    [`${T}/pm/projects/[projectKey]/checklists/new`]: pmProject,
    [`${T}/pm/projects/[projectKey]/checklists/records`]: pmProject,
    [`${T}/admin/pm/import/[importId]`]: inPm('importId', 'PM import', ({ db, tenantId }) => db.workImport.findFirst({ where: { tenantId }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/admin/pm/teams/[teamId]`]: pmTeam,
    [`${T}/admin/pm/work-item-types/[typeId]`]: pmType,
    [`${T}/admin/pm/work-item-types/[typeId]/review-steps`]: pmType,
    [`${T}/admin/pm/working-calendars/[teamId]`]: pmTeam,
    [`${T}/admin/pm/webhooks/[webhookId]`]: inPm('webhookId', 'PM webhook', ({ db, tenantId }) => db.webhook.findFirst({ where: { tenantId, deletedAt: null }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/access-reviews/[reviewId]`]: async ({ db, tenantId }) =>
        one('reviewId', 'access review', (await db.accessReview.findFirst({ where: { tenantId, deletedAt: null }, select: { id: true } }))?.id),
    [`${T}/admin/agents/[agentId]`]: async ({ db, tenantId }) =>
        one('agentId', 'registered agent', (await db.registeredAgent.findFirst({ where: { tenantId, deletedAt: null }, select: { id: true } }))?.id),
    [`${T}/agents/[agentId]`]: async ({ db, tenantId }) =>
        one('agentId', 'registered agent', (await db.registeredAgent.findFirst({ where: { tenantId, deletedAt: null }, select: { id: true } }))?.id),
    [`${T}/processes/agents/[agentId]`]: async ({ db, tenantId }) =>
        one('agentId', 'registered agent', (await db.registeredAgent.findFirst({ where: { tenantId, deletedAt: null }, select: { id: true } }))?.id),
    [`${T}/processes/agents/[agentId]/flow`]: async ({ db, tenantId }) =>
        one('agentId', 'registered agent', (await db.registeredAgent.findFirst({ where: { tenantId, deletedAt: null }, select: { id: true } }))?.id),
    // The ladder is a page of the connections that write outside: an MCP server or an A2A peer.
    [`${T}/admin/external-write-policy/[connectionId]`]: async (c) =>
        one('connectionId', 'integration connection', await connectionId(c, true)),
    [`${T}/admin/integrations/[connectionId]`]: async (c) =>
        one('connectionId', 'integration connection', (await connectionId(c, true)) ?? (await connectionId(c, false))),
    [`${T}/admin/integrations/[connectionId]/reconciliation`]: async (c) =>
        one('connectionId', 'integration connection', (await connectionId(c, true)) ?? (await connectionId(c, false))),
    [`${T}/admin/vendor-assessment-reviews/[assessmentId]`]: async (c) =>
        one('assessmentId', 'vendor assessment', await assessmentId(c)),
    [`${T}/admin/vendor-templates/[templateId]`]: async ({ db, tenantId }) =>
        one('templateId', 'vendor assessment template', (await db.vendorAssessmentTemplate.findFirst({ where: { tenantId }, orderBy: { createdAt: 'asc' }, select: { id: true } }))?.id),
    [`${T}/agents/peers/[peerId]`]: async ({ db, tenantId }) =>
        one('peerId', 'A2A peer', (await db.peerAgent.findFirst({ where: { tenantId }, select: { id: true } }))?.id),
    [`${T}/agents/runs/[runId]`]: async ({ db, tenantId }) =>
        one('runId', 'workflow run', (await db.workflowRun.findFirst({ where: { tenantId }, orderBy: { createdAt: 'desc' }, select: { id: true } }))?.id),
    [`${T}/assets/[id]`]: async ({ db, tenantId }) =>
        one('id', 'asset', (await db.asset.findFirst({ where: { tenantId, deletedAt: null }, orderBy: { createdAt: 'asc' }, select: { id: true } }))?.id),
    [`${T}/audits/business-continuity/[id]`]: async ({ db, tenantId }) =>
        one('id', 'business impact analysis', (await db.businessImpactAnalysis.findFirst({ where: { tenantId }, select: { id: true } }))?.id),
    [`${T}/audits/cycles/[cycleId]`]: async ({ db, tenantId }) =>
        one('cycleId', 'audit cycle', (await db.auditCycle.findFirst({ where: { tenantId, deletedAt: null }, select: { id: true } }))?.id),
    [`${T}/audits/cycles/[cycleId]/readiness`]: async ({ db, tenantId }) =>
        one('cycleId', 'audit cycle', (await db.auditCycle.findFirst({ where: { tenantId, deletedAt: null }, select: { id: true } }))?.id),
    // Infleqt Audit 6b, 7b to 7e: only an audit firm's client workspace holds these.
    [`${T}/audits/datasets/[datasetId]`]: inBusiness('audits/datasets/[datasetId]', 'datasetId', 'imported client data', ({ db, tenantId }) => db.auditDataset.findFirst({ where: { tenantId, datasetKind: 'STOCK_LIST' }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/audits/inventory/counts/[countId]`]: inBusiness('audits/inventory/counts/[countId]', 'countId', 'test count', ({ db, tenantId }) => db.auditInventoryCount.findFirst({ where: { tenantId }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/audits/inventory/counts/[countId]/enter`]: inBusiness('audits/inventory/counts/[countId]/enter', 'countId', 'test count', ({ db, tenantId }) => db.auditInventoryCount.findFirst({ where: { tenantId }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/audits/inventory/valuation/[runId]`]: inBusiness('audits/inventory/valuation/[runId]', 'runId', 'valuation', ({ db, tenantId }) => db.auditInventoryRun.findFirst({ where: { tenantId, procedure: 'VALUATION' }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/audits/inventory/ageing/[runId]`]: inBusiness('audits/inventory/ageing/[runId]', 'runId', 'ageing', ({ db, tenantId }) => db.auditInventoryRun.findFirst({ where: { tenantId, procedure: 'AGEING' }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/audits/inventory/cut-off/[testId]`]: inBusiness('audits/inventory/cut-off/[testId]', 'testId', 'cut-off test', ({ db, tenantId }) => db.auditInventoryCutoffTest.findFirst({ where: { tenantId }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/audits/profitability/[runId]`]: inBusiness('audits/profitability/[runId]', 'runId', 'margin', ({ db, tenantId }) => db.auditInventoryRun.findFirst({ where: { tenantId, procedure: 'MARGIN' }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/audits/inventory/comparison/[runId]`]: inBusiness('audits/inventory/comparison/[runId]', 'runId', 'comparison', ({ db, tenantId }) => db.auditInventoryRun.findFirst({ where: { tenantId, procedure: 'COUNT_COMPARISON' }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/crm/accounts/[accountId]`]: inBusiness('crm/accounts/[accountId]', 'accountId', 'CRM account', ({ db, tenantId }) => db.crmAccount.findFirst({ where: { tenantId }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/crm/imports/[importId]`]: inBusiness('crm/imports/[importId]', 'importId', 'CRM import', ({ db, tenantId }) => db.crmImportBatch.findFirst({ where: { tenantId }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/crm/leads/[leadId]`]: inBusiness('crm/leads/[leadId]', 'leadId', 'CRM lead', ({ db, tenantId }) => db.crmLead.findFirst({ where: { tenantId }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/crm/marketing/campaigns/[campaignId]`]: inBusiness('crm/marketing/campaigns/[campaignId]', 'campaignId', 'CRM campaign', ({ db, tenantId }) => db.crmCampaign.findFirst({ where: { tenantId }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/crm/marketing/lists/[listId]`]: inBusiness('crm/marketing/lists/[listId]', 'listId', 'CRM marketing list', ({ db, tenantId }) => db.crmMarketingList.findFirst({ where: { tenantId }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/crm/people/[personId]`]: inBusiness('crm/people/[personId]', 'personId', 'CRM person', ({ db, tenantId }) => db.crmPerson.findFirst({ where: { tenantId }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/crm/quotes/[quoteId]`]: inBusiness('crm/quotes/[quoteId]', 'quoteId', 'CRM quote', ({ db, tenantId }) => db.crmQuote.findFirst({ where: { tenantId }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/erp/assets/[assetId]`]: inBusiness('erp/assets/[assetId]', 'assetId', 'fixed asset', ({ db, tenantId }) => db.fixedAsset.findFirst({ where: { tenantId }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/erp/bank/accounts/[bankAccountId]`]: inBusiness('erp/bank/accounts/[bankAccountId]', 'bankAccountId', 'bank account', ({ db, tenantId }) => db.erpBankAccount.findFirst({ where: { tenantId }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/erp/close/[runId]`]: inBusiness('erp/close/[runId]', 'runId', 'month close', ({ db, tenantId }) => db.erpCloseRun.findFirst({ where: { tenantId }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/erp/cutover/[cutoverId]`]: inBusiness('erp/cutover/[cutoverId]', 'cutoverId', 'ERP cutover', ({ db, tenantId }) => db.erpCutover.findFirst({ where: { tenantId }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/erp/filings/packets/[packetId]`]: inBusiness('erp/filings/packets/[packetId]', 'packetId', 'filing packet', ({ db, tenantId }) => db.erpFilingPacket.findFirst({ where: { tenantId }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/erp/financial-statements/[setId]`]: inBusiness('erp/financial-statements/[setId]', 'setId', 'statement set', ({ db, tenantId }) => db.erpStatementSet.findFirst({ where: { tenantId }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/erp/hr/[employmentId]`]: inBusiness('erp/hr/[employmentId]', 'employmentId', 'employment', ({ db, tenantId }) => db.erpEmployment.findFirst({ where: { tenantId }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/erp/hr/benefits/[documentId]`]: inBusiness('erp/hr/benefits/[documentId]', 'documentId', 'sickness document', ({ db, tenantId }) => db.erpSickDocument.findFirst({ where: { tenantId }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/erp/hr/declarations/[declarationId]`]: inBusiness('erp/hr/declarations/[declarationId]', 'declarationId', 'payroll declaration', ({ db, tenantId }) => db.erpDeclaration.findFirst({ where: { tenantId }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/erp/hr/payroll/[runId]`]: inBusiness('erp/hr/payroll/[runId]', 'runId', 'pay run', ({ db, tenantId }) => db.erpPayRun.findFirst({ where: { tenantId }, orderBy: { runNumber: 'asc' }, select: { id: true } })),
    [`${T}/erp/bills/[billId]`]: inBusiness('erp/bills/[billId]', 'billId', 'supplier bill', ({ db, tenantId }) => db.erpSupplierBill.findFirst({ where: { tenantId }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/erp/invoices/[invoiceId]`]: inBusiness('erp/invoices/[invoiceId]', 'invoiceId', 'sales document', ({ db, tenantId }) => db.erpSalesDocument.findFirst({ where: { tenantId }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/erp/journals/[journalId]`]: inBusiness('erp/journals/[journalId]', 'journalId', 'journal', ({ db, tenantId }) => db.erpJournal.findFirst({ where: { tenantId }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/erp/ledger/accounts/[accountId]`]: inBusiness('erp/ledger/accounts/[accountId]', 'accountId', 'ledger account', ({ db, tenantId }) => db.erpAccount.findFirst({ where: { tenantId }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/erp/migration/[packId]`]: inBusiness('erp/migration/[packId]', 'packId', 'set of migrated records', ({ db, tenantId }) => db.erpMigrationPack.findFirst({ where: { tenantId }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/erp/parallel/[runId]`]: inBusiness('erp/parallel/[runId]', 'runId', 'parallel month', ({ db, tenantId }) => db.erpParallelRun.findFirst({ where: { tenantId }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/erp/payments/[batchId]`]: inBusiness('erp/payments/[batchId]', 'batchId', 'payment batch', ({ db, tenantId }) => db.erpPaymentBatch.findFirst({ where: { tenantId }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/erp/tax/packages/[packageId]`]: inBusiness('erp/tax/packages/[packageId]', 'packageId', 'tax package', ({ db, tenantId }) => db.erpTaxPackage.findFirst({ where: { tenantId }, orderBy: OLDEST, select: { id: true } })),
    [`${T}/audits/nis2-gap/external/[assessmentId]`]: async ({ db, tenantId }) =>
        one('assessmentId', 'external NIS2 assessment', (await db.nis2ExternalAssessment.findFirst({ where: { tenantId }, orderBy: { createdAt: 'desc' }, select: { id: true } }))?.id),
    [`${T}/audits/nis2-gap/respond/[assignmentId]`]: async ({ db, tenantId }) =>
        one('assignmentId', 'NIS2 gap assignment', (await db.nis2GapAssignment.findFirst({ where: { tenantId }, select: { id: true } }))?.id),
    [`${T}/audits/packs/[packId]`]: async ({ db, tenantId }) =>
        one('packId', 'audit pack', (await db.auditPack.findFirst({ where: { tenantId, deletedAt: null }, select: { id: true } }))?.id),
    [`${T}/audits/requests/[requestId]`]: async ({ db, tenantId }) =>
        one('requestId', 'evidence request', (await db.auditEvidenceRequest.findFirst({ where: { tenantId, status: { not: 'DRAFT' } }, orderBy: { createdAt: 'desc' }, select: { id: true } }))?.id),
    // Infleqt Audit 4Uc: the request form, filled in; only a draft, open or
    // returned request can still be edited.
    [`${T}/audits/requests/[requestId]/edit`]: async ({ db, tenantId }) =>
        one('requestId', 'editable evidence request', (await db.auditEvidenceRequest.findFirst({ where: { tenantId, status: { in: ['DRAFT', 'OPEN', 'RETURNED'] } }, orderBy: { createdAt: 'desc' }, select: { id: true } }))?.id, 'evidence request'),
    [`${T}/audits/workpapers/[workpaperId]`]: async ({ db, tenantId }) =>
        one('workpaperId', 'audit workpaper', (await db.auditWorkpaper.findFirst({ where: { tenantId }, orderBy: { createdAt: 'desc' }, select: { id: true } }))?.id),
    [`${T}/controls/[controlId]`]: async ({ db, tenantId }) =>
        one('controlId', 'control', (await db.control.findFirst({ where: { tenantId, deletedAt: null }, orderBy: { createdAt: 'asc' }, select: { id: true } }))?.id),
    [`${T}/controls/[controlId]/tests/[planId]`]: async ({ db, tenantId }): Promise<ResolverResult> => {
        const plan = await db.controlTestPlan.findFirst({ where: { tenantId, deletedAt: null }, select: { id: true, controlId: true } });
        return plan ? { controlId: plan.controlId, planId: plan.id } : { uncaptured: 'the database holds no control test plan', fixture: 'control test plan and run' };
    },
    [`${T}/tests/plans/[planId]`]: async ({ db, tenantId }) =>
        one('planId', 'control test plan', (await db.controlTestPlan.findFirst({ where: { tenantId, deletedAt: null }, select: { id: true } }))?.id, 'control test plan and run'),
    [`${T}/tests/runs/[runId]`]: async ({ db, tenantId }) =>
        one('runId', 'control test run', (await db.controlTestRun.findFirst({ where: { tenantId }, select: { id: true } }))?.id, 'control test plan and run'),
    [`${T}/frameworks/[frameworkKey]`]: async () => ({ frameworkKey: 'ISO27001' }),
    [`${T}/frameworks/[frameworkKey]/diff`]: async () => ({ frameworkKey: 'ISO27001' }),
    [`${T}/frameworks/[frameworkKey]/install`]: async () => ({ frameworkKey: 'ISO27001' }),
    [`${T}/frameworks/[frameworkKey]/readiness`]: async () => ({ frameworkKey: 'ISO27001' }),
    [`${T}/frameworks/[frameworkKey]/self-assessment`]: async () => ({ frameworkKey: 'NIS2' }),
    [`${T}/frameworks/[frameworkKey]/templates`]: async () => ({ frameworkKey: 'ISO27001' }),
    [`${T}/incidents/[incidentId]`]: async ({ db, tenantId }) =>
        one('incidentId', 'incident', (await db.incident.findFirst({ where: { tenantId }, select: { id: true } }))?.id),
    [`${T}/issues/[issueId]`]: async ({ db, tenantId }) =>
        one('issueId', 'task', (await db.task.findFirst({ where: { tenantId, deletedAt: null }, orderBy: { createdAt: 'asc' }, select: { id: true } }))?.id),
    [`${T}/tasks/[taskId]`]: async ({ db, tenantId }) =>
        one('taskId', 'task', (await db.task.findFirst({ where: { tenantId, deletedAt: null }, orderBy: { createdAt: 'asc' }, select: { id: true } }))?.id),
    [`${T}/policies/[policyId]`]: async ({ db, tenantId }) =>
        one('policyId', 'policy', (await db.policy.findFirst({ where: { tenantId, deletedAt: null }, orderBy: { createdAt: 'asc' }, select: { id: true } }))?.id),
    [`${T}/risks/[riskId]`]: async ({ db, tenantId }) =>
        one('riskId', 'risk', (await db.risk.findFirst({ where: { tenantId, deletedAt: null }, orderBy: { createdAt: 'asc' }, select: { id: true } }))?.id),
    [`${T}/risks/ai-systems/[systemId]`]: async ({ db, tenantId }) =>
        one('systemId', 'AI system', (await db.aiSystem.findFirst({ where: { tenantId, deletedAt: null }, select: { id: true } }))?.id),
    [`${T}/vendors/[vendorId]`]: async ({ db, tenantId }) =>
        one('vendorId', 'vendor', (await db.vendor.findFirst({ where: { tenantId, deletedAt: null }, select: { id: true } }))?.id),
    ['/org/[orgSlug]/initiatives/[initiativeId]']: async ({ db, orgId }) =>
        one('initiativeId', 'org security initiative', orgId ? (await db.orgSecurityInitiative.findFirst({ where: { organizationId: orgId }, select: { id: true } }))?.id : null),
    // Published: an unpublished trust center is not a public page.
    ['/trust/[slug]']: async ({ db, tenantId }) =>
        one('slug', 'trust center', (await db.trustCenter.findFirst({ where: { tenantId, enabled: true }, select: { slug: true } }))?.slug),
    // The respondent's page takes its token from `?t=`; without one it shows only an error.
    ['/vendor-assessment/[assessmentId]']: async (c): Promise<ResolverResult> => {
        const link = c.setup?.tokens.vendorAssessment;
        if (link) return { values: { assessmentId: link.assessmentId }, search: `?t=${encodeURIComponent(link.token)}` };
        return minted(c, 'assessmentId', 'vendor assessment', undefined);
    },
    // Shown once, when the booking is held: the seed that held it leaves it in a file.
    ['/crm-booking/[token]']: async (): Promise<ResolverResult> =>
        existsSync(BUSINESS_BOOKING_TOKEN_FILE)
            ? { token: readFileSync(BUSINESS_BOOKING_TOKEN_FILE, 'utf8').trim() }
            : { uncaptured: 'no customer booking link: run scripts/mobile-audit/business-seed.ts first' },
    ['/audit/shared/[token]']: async (c) => minted(c, 'token', 'audit share link', c.setup?.tokens.auditShare),
    ['/invite/[token]']: async (c) => minted(c, 'token', 'tenant invite', c.setup?.tokens.tenantInvite),
    ['/invite/org/[token]']: async (c) => minted(c, 'token', 'org invite', c.setup?.tokens.orgInvite),
};

export function connectDb(databaseUrl: string): PrismaClient {
    return new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
}

export async function resolveContext(
    db: PrismaClient,
    tenantSlug = SEED_TENANT_SLUG,
    orgSlug = SEED_ORG_SLUG,
): Promise<ResolveContext> {
    const tenant = await db.tenant.findUnique({ where: { slug: tenantSlug }, select: { id: true } });
    if (!tenant) throw new Error(`no tenant with slug ${tenantSlug} — is the database seeded?`);
    const org = await db.organization.findUnique({ where: { slug: orgSlug }, select: { id: true } });
    const pm = await db.tenant.findUnique({ where: { slug: PM_TENANT_SLUG }, select: { id: true } });
    const business = await db.tenant.findMany({ where: { slug: { in: Object.values(BUSINESS_SLUGS) } }, select: { id: true, slug: true }, take: 10 });
    const businessTenantIds = new Map(business.map((t) => [t.slug, t.id]));
    return { db, tenantId: tenant.id, tenantSlug, orgId: org?.id ?? null, orgSlug, pmTenantId: pm?.id ?? null, businessTenantIds };
}

/**
 * Names of records that appear on pages as data, not UI text: every tenant's
 * and organisation's name, and every control's. The leak detector skips them
 * ("Acme Corp" is the seeded tenant AND an English placeholder in the catalog).
 *
 * Controls are here because a phone renders each list card's title as the
 * card's own label, which the detector reads as chrome. A tenant's controls
 * are its own record, often copied from an English library ("Return of
 * assets", "Segregation of duties"), and which of them a tenant holds depends
 * on what else ran against the database first, so without them the count
 * moved between a fresh seed and the E2E run.
 *
 * A risk's legacy `treatmentOwner` is free text a person typed (the seed's
 * "Infrastructure"), and the risks list shows it in the Owner column when no
 * owner account is linked. It is the tenant's words, not the product's; that
 * it happens to equal a catalog value ("Infrastructure", an asset type) made
 * the detector call it a leak (#5828).
 *
 * An AI system's `provider` is the same: free text a person typed (the audit
 * records' "Internal", a system built in-house), shown on the AI-systems list
 * and detail, and equal to a catalog value (a finding source) by coincidence
 * (#5924).
 */
export async function dataNames(db: PrismaClient): Promise<Set<string>> {
    const [tenants, orgs, controls, riskOwners, aiProviders] = await Promise.all([
        db.tenant.findMany({ select: { name: true }, take: 1000 }),
        db.organization.findMany({ select: { name: true }, take: 1000 }),
        db.control.findMany({ select: { name: true }, distinct: ['name'], take: 5000 }),
        db.risk.findMany({
            where: { treatmentOwner: { not: null } },
            select: { treatmentOwner: true },
            distinct: ['treatmentOwner'],
            take: 1000,
        }),
        db.aiSystem.findMany({
            where: { provider: { not: null } },
            select: { provider: true },
            distinct: ['provider'],
            take: 1000,
        }),
    ]);
    return new Set(
        [
            ...[...tenants, ...orgs, ...controls].map((r) => r.name),
            ...riskOwners.map((r) => r.treatmentOwner ?? ''),
            ...aiProviders.map((r) => r.provider ?? ''),
        ]
            .map((n) => n.trim())
            .filter(Boolean),
    );
}

/**
 * What a PM workspace named in its own words, which its pages show whatever
 * the reader's language: a team's workflow states ("In progress"), its types,
 * a checklist's sections and checks, a dashboard widget's title. Several equal
 * a catalogue value, so they count as data on the module's own pages only.
 */
export async function pmDataNames(db: PrismaClient, pmTenantId: ResolveContext['pmTenantId']): Promise<string[]> {
    if (!pmTenantId) return [];
    const where = { tenantId: pmTenantId };
    const [states, types, sections, checks, widgets] = await Promise.all([
        db.workflowState.findMany({ where, select: { name: true }, distinct: ['name'], take: 1000 }),
        db.workItemType.findMany({ where, select: { name: true }, take: 1000 }),
        db.checklistSection.findMany({ where, select: { title: true }, distinct: ['title'], take: 1000 }),
        db.checklistCheck.findMany({ where, select: { title: true }, distinct: ['title'], take: 5000 }),
        db.dashboardWidget.findMany({ where: { ...where, title: { not: null } }, select: { title: true }, take: 1000 }),
    ]);
    return [...[...states, ...types].map((r) => r.name), ...[...sections, ...checks, ...widgets].map((r) => r.title ?? '')].map((n) => n.trim()).filter(Boolean);
}

/** What the CRM workspace named in its own words: its pipelines, their stages ("Quote") and its deals. As above, data on the business pages only. */
export async function businessDataNames(db: PrismaClient, businessTenantIds: ResolveContext['businessTenantIds']): Promise<string[]> {
    const where = { tenantId: { in: [...(businessTenantIds?.values() ?? [])] } };
    const [pipelines, stages, deals] = await Promise.all([
        db.crmPipeline.findMany({ where, select: { name: true }, take: 100 }),
        db.crmStage.findMany({ where, select: { name: true }, take: 1000 }),
        db.crmDeal.findMany({ where, select: { title: true }, take: 1000 }),
    ]);
    return [...[...pipelines, ...stages].map((r) => r.name), ...deals.map((r) => r.title)].map((n) => n.trim()).filter(Boolean);
}

/**
 * Every value of the English LIBRARY the product ships, which the leak
 * detector treats as content rather than interface text (owner decision,
 * 2026-11-23; see `leaks.ts`): framework names and descriptions, requirement
 * titles, categories, sections and themes, ISO clause names, control and
 * policy templates, and the seeded vendor questionnaires — the global
 * `QuestionnaireTemplate` and every `VendorAssessmentTemplate` seeded as a
 * global (`isGlobal`), with their sections, prompts and option labels.
 *
 * Only the library tables are read. A record a tenant created or edited is
 * not library content: tenant data is `dataNames`' business, and a tenant's
 * own questionnaire (not `isGlobal`) is judged like any other text.
 */
/**
 * The audited workspace's OWN default language (`Tenant.defaultLocale`, #5932).
 *
 * Text the server writes into a record — a NIS2 gap task title, a
 * task-assigned e-mail, a calendar event — is written in this language and is
 * never re-worded on read, so it decides which locale's `workspaceText.*`
 * renderings are the record's correct text rather than an interface leak
 * (#5972, `buildWorkspaceTextMatcher`). No workspace row falls back to the
 * column's own default rather than guessing the reader's language.
 */
export async function workspaceLocale(db: PrismaClient): Promise<string> {
    const tenant = await db.tenant.findFirst({ where: { slug: SEED_TENANT_SLUG }, select: { defaultLocale: true } });
    return tenant?.defaultLocale ?? 'en';
}

export async function libraryTexts(db: PrismaClient): Promise<Set<string>> {
    const [frameworks, requirements, clauses, controlTemplates, templateTasks, policyTemplates, questionnaires, questions, vendorTemplates, vendorSections, vendorQuestions] =
        await Promise.all([
            db.framework.findMany({ select: { name: true, description: true }, take: 1000 }),
            db.frameworkRequirement.findMany({ select: { title: true, description: true, category: true, section: true, theme: true }, take: 50_000 }),
            db.clause.findMany({ select: { title: true, description: true }, take: 1000 }),
            db.controlTemplate.findMany({ select: { title: true, description: true, category: true, defaultOwnerHint: true }, take: 10_000 }),
            db.controlTemplateTask.findMany({ select: { title: true }, distinct: ['title'], take: 10_000 }),
            db.policyTemplate.findMany({ select: { title: true, category: true }, take: 5000 }),
            db.questionnaireTemplate.findMany({ select: { name: true, description: true }, take: 1000 }),
            db.questionnaireQuestion.findMany({ select: { section: true, prompt: true, optionsJson: true }, take: 10_000 }),
            db.vendorAssessmentTemplate.findMany({ where: { isGlobal: true }, select: { name: true, description: true }, take: 1000 }),
            db.vendorAssessmentTemplateSection.findMany({ where: { template: { isGlobal: true } }, select: { title: true, description: true }, take: 10_000 }),
            db.vendorAssessmentTemplateQuestion.findMany({
                where: { template: { isGlobal: true } },
                select: { prompt: true, optionsJson: true, scaleConfigJson: true },
                take: 20_000,
            }),
        ]);
    const values: Array<string | null | undefined> = [
        ...frameworks.flatMap((r) => [r.name, r.description]),
        ...requirements.flatMap((r) => [r.title, r.description, r.category, r.section, r.theme]),
        ...clauses.flatMap((r) => [r.title, r.description]),
        ...controlTemplates.flatMap((r) => [r.title, r.description, r.category, r.defaultOwnerHint]),
        ...templateTasks.map((r) => r.title),
        ...policyTemplates.flatMap((r) => [r.title, r.category]),
        ...questionnaires.flatMap((r) => [r.name, r.description]),
        ...questions.flatMap((r) => [r.section, r.prompt, ...optionLabels(r.optionsJson)]),
        ...vendorTemplates.flatMap((r) => [r.name, r.description]),
        ...vendorSections.flatMap((r) => [r.title, r.description]),
        ...vendorQuestions.flatMap((r) => [r.prompt, ...optionLabels(r.optionsJson), ...optionLabels(r.scaleConfigJson)]),
    ];
    return new Set(values.map((v) => (v ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean));
}

/**
 * Every questionnaire's answer options, keyed by the prompt they answer:
 * the vendor questionnaires (a tenant's own and the seeded globals) and the
 * inbound questionnaire library. An option is data on a page that shows its
 * question (`pageDataNames` in `leaks.ts`): a tenant's "Yes / Partial / No"
 * is its own content, in whatever language it wrote it, and only the page
 * that renders the question renders its options (#5924).
 */
export async function questionOptions(db: PrismaClient): Promise<Map<string, string[]>> {
    const [vendorQuestions, questions] = await Promise.all([
        db.vendorAssessmentTemplateQuestion.findMany({ select: { prompt: true, optionsJson: true, scaleConfigJson: true }, take: 20_000 }),
        db.questionnaireQuestion.findMany({ select: { prompt: true, optionsJson: true }, take: 10_000 }),
    ]);
    const byPrompt = new Map<string, string[]>();
    const add = (prompt: string | null, options: string[]) => {
        const key = (prompt ?? '').replace(/\s+/g, ' ').trim();
        if (!key || !options.length) return;
        byPrompt.set(key, [...(byPrompt.get(key) ?? []), ...options]);
    };
    for (const q of vendorQuestions) add(q.prompt, [...optionLabels(q.optionsJson), ...optionLabels(q.scaleConfigJson)]);
    for (const q of questions) add(q.prompt, optionLabels(q.optionsJson));
    return byPrompt;
}

export type ResolvedRoute =
    | { route: AppRoute; url: string }
    | { route: AppRoute; uncaptured: string };

/** The concrete URL for `route`, or why there is none. */
export async function resolveRoute(route: AppRoute, c: ResolveContext): Promise<ResolvedRoute> {
    // The Client's namespace exists only in an audit firm's client workspace.
    // The PM module opens only in the seed's PM workspace.
    const pm = route.audience === 'pm';
    if (pm && !c.pmTenantId) return { route, uncaptured: `the database holds no ${PM_TENANT_SLUG} workspace, the one the seed gives the PM module` };
    // CRM, ERP and a client's data open only in the workspaces made for them.
    const business = businessSlugOf(route.pattern);
    if (business && !c.businessTenantIds?.has(business)) return { route, uncaptured: `the database holds no ${business} workspace: run scripts/mobile-audit/business-seed.ts first` };
    const tenantSlug = business ?? (pm ? PM_TENANT_SLUG : route.audience === 'client' ? CLIENT_TENANT_SLUG : c.tenantSlug);
    const base: Record<string, string> = { tenantSlug, orgSlug: business ?? (pm ? PM_ORG_SLUG : c.orgSlug) };
    const rest = route.params.filter((p) => !(p in base));
    let values: Record<string, string> = base;
    let search = '';
    if (rest.length) {
        const resolver = RESOLVERS[route.pattern];
        if (!resolver) return { route, uncaptured: `no resolver for [${rest.join('], [')}] in scripts/mobile-audit/resolve.ts` };
        const r = await resolver(c);
        if ('uncaptured' in r) {
            const why = r.fixture ? c.setup?.failed.get(r.fixture) : undefined;
            return { route, uncaptured: why ? `setup failed: ${why}` : r.uncaptured };
        }
        if ('search' in r && typeof r.search === 'string') {
            values = { ...base, ...(r as { values: Values }).values };
            search = r.search;
        } else {
            values = { ...base, ...(r as Values) };
        }
    }
    const url = fillPattern(route.pattern, values);
    return url ? { route, url: `${url}${search}` } : { route, uncaptured: 'a segment could not be filled' };
}
