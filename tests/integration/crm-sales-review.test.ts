/**
 * P11.H — CRM: THE SALES REPORTS, FOLLOW-UP RULES AND RULE TEMPLATES REVIEW
 * (Inflect Business), against the real database with row-level security live.
 *
 * The gate, again, from the outside: the board's fixture drills into €9,450
 * open and €20,500 won, each figure rebuilt from the deals' stage history;
 * the separate €4,800 acceptance contributes no cash by acceptance alone; one
 * eligible idle period creates one follow-up.
 *
 * Around it, attempts to disprove it: reports compared across workspaces,
 * time zones, a reopened win and a late correction; two workers and two
 * sweeps racing for one idle period; a trigger gone stale before it is
 * applied; a follow-up that would wake its own rule; the same template
 * applied and reverted twice; a secret, an e-mail address, a telephone
 * number, another workspace's ids and a destructive overwrite refused.
 *
 * The challenge: one organization's template applied to two workspaces, one
 * of which switches CRM off between the sweep and the dispatch; then an old
 * rule revision's event replayed after the template changed. The unchanged
 * workspace gets one task, the withdrawn run stops, the rollback keeps the
 * local override, and every run id reconciles across the run, its events,
 * the executions, the firing and the audit row, with the scoped dashboard
 * totals moving by exactly the follow-ups made.
 *
 * Then the recovery (rules paused, the brake held, figures rebuilt from the
 * history, a stale balance unavailable, direct views working), a manager who
 * loses the standing between the sweep and the dispatch, a workspace holding
 * CRM alone (GRC, Audit and ERP off) walked route by route with a key, and a
 * workspace without CRM refusing every P11 route, usecase, search, export and
 * job, a forged context included.
 *
 * The two defects this review found. First, a sweep's events named a run id
 * that no run row carried: every rule's events in one sweep shared the
 * sweep's clock reading, and the run row was written afterwards under an id
 * of its own, so no execution, firing or audit row could be traced to the
 * run that caused it. The run's id is now chosen before anything is emitted;
 * every event, execution payload, firing result and audit row names it, and a
 * run that fails part way is recorded with what it sent. Second, a template
 * travels to every workspace of the organization, and its text refused only
 * what the egress scanner knows (keys and tokens): a person's e-mail address
 * or telephone number in a task title went out to every workspace. Both are
 * now refused on writing and on versioning.
 */
import { randomUUID } from 'crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { NextRequest } from 'next/server';
import { OrgRole, PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { previewAndCommitHandoff } from '../helpers/crm-invoice-handoff';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { repoRelativeFiles, REPO_ROOT } from '../helpers/repo-files';
import { hashForLookup } from '@/lib/security/encryption';
import { getOrgPermissions } from '@/lib/permissions';
import { resolveTenantContext } from '@/lib/tenant-context';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { readModuleJobAdmission } from '@/lib/server/module-grants.server';
import { MODULE_NOT_GRANTED, MODULE_POLICY_REVISION } from '@/lib/modules/gate';
import { CRM_MANIFEST } from '@/lib/modules/crm/manifest';
import { agentTemplatesFor } from '@/lib/modules/agent-templates';
import { moduleProposalActions } from '@/lib/modules/agent-proposals';
import { moduleReadToolsFor } from '@/lib/mcp/tools/registry';
import { CRM_SALES_METRIC_DICTIONARY, type CrmMetricMoneyTotal } from '@/lib/crm/sales-metrics';
import { defaultTemplateValues, type CrmRuleTemplateValues } from '@/lib/crm/rule-templates';
import type { OrgContext, RequestContext } from '@/app-layer/types';
import { getAutomationBus, resetAutomationBus, toDispatchPayload, type AutomationDomainEvent } from '@/app-layer/automation';
import { runAutomationEventDispatch } from '@/app-layer/jobs/automation-event-dispatch';
import type { AutomationEventDispatchPayload } from '@/app-layer/jobs/types';
import { executorRegistry } from '@/app-layer/jobs/executor-registry';
import { builderToolsFor } from '@/app-layer/usecases/agent-builder';
import { createCrmAccount, getCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmDeal, getCrmDeal, updateCrmDeal } from '@/app-layer/usecases/crm/deals';
import { moveCrmDeal } from '@/app-layer/usecases/crm/deal-moves';
import { createCrmPipeline, listCrmPipelines, type CrmPipelineView } from '@/app-layer/usecases/crm/pipelines';
import { createCrmProduct } from '@/app-layer/usecases/crm/products';
import { getCrmQuoteSettings, updateCrmQuoteSettings } from '@/app-layer/usecases/crm/quote-settings';
import { createCrmQuote } from '@/app-layer/usecases/crm/quotes';
import { decideCrmQuoteRevision } from '@/app-layer/usecases/crm/quote-decisions';
import { getCrmInvoiceIntent, offerCrmInvoiceIntents } from '@/app-layer/usecases/crm/invoice-intents';
import { recordCrmInvoiceReference } from '@/app-layer/usecases/crm/invoice-links';
import { recordCrmInvoiceBalanceCheck } from '@/app-layer/usecases/crm/invoice-status';
import { getCrmTask, listCrmTasks } from '@/app-layer/usecases/crm/tasks';
import { searchCrm } from '@/app-layer/usecases/crm/search';
import {
    exportCrmSalesMetricRecords,
    getCrmSalesMetrics,
    listCrmSalesMetricRecords,
    type CrmMetricDealRecord,
} from '@/app-layer/usecases/crm/sales-metrics';
import {
    createCrmAutomationRule,
    getCrmAutomationRule,
    listCrmAutomationRules,
    previewCrmAutomationRule,
    reviseCrmAutomationRule,
    setCrmAutomationRuleStatus,
} from '@/app-layer/usecases/crm/automation-rules';
import { applyCrmIdleDealFiring } from '@/app-layer/usecases/crm/automation-firings';
import { sweepCrmAutomationRules } from '@/app-layer/usecases/crm/automation-sweep';
import {
    createCrmRuleTemplate,
    getCrmRuleTemplate,
    listCrmRuleTemplates,
    setCrmRuleTemplateStatus,
    versionCrmRuleTemplate,
} from '@/app-layer/usecases/crm/rule-templates';
import {
    applyCrmRuleTemplate,
    listCrmRuleTemplateApplications,
    listCrmRuleTemplatesForWorkspace,
    previewCrmRuleTemplateApply,
    previewCrmRuleTemplateRollback,
    rollbackCrmRuleTemplate,
} from '@/app-layer/usecases/crm/rule-template-apply';
import * as rulesRoute from '@/app/api/t/[tenantSlug]/admin/crm/automation-rules/route';
import * as ruleRoute from '@/app/api/t/[tenantSlug]/admin/crm/automation-rules/[ruleId]/route';
import * as ruleStatusRoute from '@/app/api/t/[tenantSlug]/admin/crm/automation-rules/[ruleId]/status/route';
import * as rulePreviewRoute from '@/app/api/t/[tenantSlug]/admin/crm/automation-rules/preview/route';
import * as templatesRoute from '@/app/api/t/[tenantSlug]/admin/crm/rule-templates/route';
import * as applicationsRoute from '@/app/api/t/[tenantSlug]/admin/crm/rule-templates/[templateId]/applications/route';
import * as applyRoute from '@/app/api/t/[tenantSlug]/admin/crm/rule-templates/[templateId]/apply/route';
import * as rollbackRoute from '@/app/api/t/[tenantSlug]/admin/crm/rule-templates/[templateId]/rollback/route';
import * as metricsRoute from '@/app/api/t/[tenantSlug]/crm/reports/metrics/route';
import * as recordsRoute from '@/app/api/t/[tenantSlug]/crm/reports/metrics/[metricId]/records/route';
import * as exportRoute from '@/app/api/t/[tenantSlug]/crm/reports/metrics/[metricId]/export/route';
import * as searchRoute from '@/app/api/t/[tenantSlug]/crm/search/route';
import * as controlsRoute from '@/app/api/t/[tenantSlug]/controls/route';
import * as auditsRoute from '@/app/api/t/[tenantSlug]/audits/route';

// The brake is a source constant; a getter lets the recovery rehearsal hold it.
let mockAutomationActive = true;
jest.mock('@/lib/crm/automation-brake', () => ({
    get CRM_AUTOMATION_ACTIVE() {
        return mockAutomationActive;
    },
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(600_000);

/** Digits only, so no fixture name can spell a word another suite matches on. */
const SUITE = randomUUID().replace(/[^0-9]/g, '').slice(0, 8).padEnd(8, '0');
/** EXPLICIT mode, CRM granted, nothing else. */
const ORG_X = `cqsr-x-${SUITE}`;
/** Legacy mode, nothing granted. */
const ORG_L = `cqsr-l-${SUITE}`;
/** CRM and the Platform; GRC, Audit and ERP off (flagged for ERP too, so the refusal is the grant's). */
const ALONE = `cqsr-1-${SUITE}`;
/** The second workspace of that organization, which switches CRM off mid-run. */
const TWIN = `cqsr-2-${SUITE}`;
/** A legacy workspace flagged for CRM whose organization holds no grant. */
const LEGACY = `cqsr-3-${SUITE}`;
const TENANTS = [ALONE, TWIN, LEGACY];
const DAY = 86_400_000;

const saved = { crm: process.env.MODULE_PREVIEW_CRM_TENANTS, erp: process.env.MODULE_PREVIEW_ERP_TENANTS };
const orgId: Record<string, string> = {};
type Who = 'owner' | 'manager' | 'seller' | 'seller2' | 'reader';
/** ALONE's people; the other workspaces hold an owner only. */
const staff = {} as Record<Who, string>;
const ownerOf: Record<string, string> = {};
const orgAdminOf: Record<string, string> = {};
/** Each workspace's API key, holding every scope (`*`). */
const key: Record<string, string> = {};

async function ctxOf(tenantId: string, userId: string): Promise<RequestContext> {
    const t = await resolveTenantContext({ tenantId }, userId);
    return makeRequestContext(t.role, {
        requestId: randomUUID(),
        userId,
        tenantId: t.tenant.id,
        tenantSlug: t.tenant.slug,
        role: t.role,
        membershipRole: t.membership.role,
        permissions: t.permissions,
        appPermissions: t.appPermissions,
        heldModules: t.heldModules,
    });
}
const as = (who: Who) => ctxOf(ALONE, staff[who]);
const twin = () => ctxOf(TWIN, ownerOf[TWIN]);

function orgCtx(org: string): OrgContext {
    return {
        requestId: randomUUID(),
        userId: orgAdminOf[org],
        organizationId: orgId[org],
        orgSlug: org,
        orgRole: OrgRole.ORG_ADMIN,
        permissions: getOrgPermissions(OrgRole.ORG_ADMIN, 'COMPLIANCE'),
        edition: 'COMPLIANCE',
    };
}

const command = () => randomUUID();
const eur = (totals: readonly CrmMetricMoneyTotal[]): string => totals.find((t) => t.currency === 'EUR')?.sum ?? '0.00';
const sumMinor = (items: readonly { amountMinor: number }[]) => String(items.reduce((n, d) => n + d.amountMinor, 0));

function stageNamed(pipeline: CrmPipelineView, name: string) {
    const stage = pipeline.stages.find((s) => s.name === name);
    if (!stage) throw new Error(`no stage ${name}`);
    return stage;
}

async function reasonOf(p: Promise<unknown>): Promise<{ status: number; reason: string | undefined }> {
    try {
        await p;
    } catch (err) {
        const e = err as { status?: number; details?: { reason?: string } };
        return { status: e.status ?? 0, reason: e.details?.reason };
    }
    throw new Error('expected a refusal');
}

/** The calendar day an instant falls on in a zone, as the report's `from` / `to` take it. */
function dayIn(at: Date, timeZone: string): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

/** Every event the bus was handed since the last call, as the queue would carry it. */
const captured: AutomationDomainEvent[] = [];
function takeEvents(): AutomationEventDispatchPayload[] {
    return captured.splice(0).map(toDispatchPayload);
}
const eventDeal = (p: AutomationEventDispatchPayload) => String(p.event.data.dealId);
const eventRun = (p: AutomationEventDispatchPayload) => String(p.event.data.runId);

async function setLastChanged(dealId: string, days: number): Promise<Date> {
    const at = new Date(Date.now() - Math.round(days * DAY));
    await prisma.$executeRaw`UPDATE "CrmDeal" SET "updatedAt" = ${at} WHERE "id" = ${dealId}`;
    return at;
}

/** A deal last changed `days` ago, in the given pipeline: the start of an idle period. */
async function idleDeal(ctx: RequestContext, accountId: string, title: string, pipelineId: string, days = 9): Promise<string> {
    const { deal } = await createCrmDeal(ctx, { accountId, title, amount: '1000', pipelineId });
    await setLastChanged(deal.id, days);
    return deal.id;
}

function firingsOf(ruleId: string, dealId?: string) {
    return prisma.crmAutomationFiring.findMany({
        where: { automationRuleId: ruleId, ...(dealId ? { dealId } : {}) },
        orderBy: { createdAt: 'asc' },
    });
}

function executionsOf(ruleId: string) {
    return prisma.automationExecution.findMany({ where: { ruleId }, orderBy: { createdAt: 'asc' } });
}
const summaryOf = (e: { outcomeJson: unknown }) => (e.outcomeJson as { summary?: string } | null)?.summary;

/** A CRM rule's stored name, status and latest revision's settings. */
async function ruleValues(ruleId: string) {
    const row = await prisma.automationRule.findUniqueOrThrow({ where: { id: ruleId } });
    const latest = await prisma.crmAutomationRuleRevision.findFirstOrThrow({
        where: { automationRuleId: ruleId },
        orderBy: { revision: 'desc' },
    });
    return {
        name: row.name,
        status: row.status,
        deletedAt: row.deletedAt,
        revision: latest.revision,
        config: {
            idleDays: latest.idleDays,
            cooldownDays: latest.cooldownDays,
            dailyLimit: latest.dailyLimit,
            pipelineId: latest.pipelineId,
            taskTitle: latest.taskTitle,
            taskDueInDays: latest.taskDueInDays,
        },
    };
}

async function latestAct(tenantId: string, templateId: string) {
    return prisma.crmRuleTemplateApplication.findFirst({ where: { tenantId, templateId }, orderBy: { sequence: 'desc' } });
}

/**
 * The board's open and won figures rebuilt from the source events alone: each
 * deal's latest stage change in the pipeline names its stage, the stage its
 * kind; a private record of another person is left out, as the report leaves
 * it out. The deal row must agree with its own history.
 */
async function rebuildFromHistory(pipelineId: string, viewerUserId: string) {
    const changes = await prisma.crmStageChange.findMany({
        where: { tenantId: ALONE },
        orderBy: [{ dealId: 'asc' }, { toVersion: 'desc' }],
        select: { dealId: true, toStageId: true, toPipelineId: true },
    });
    const latest = new Map<string, (typeof changes)[number]>();
    for (const c of changes) if (!latest.has(c.dealId)) latest.set(c.dealId, c);
    const inPipeline = [...latest.values()].filter((c) => c.toPipelineId === pipelineId);
    const stages = await prisma.crmStage.findMany({ where: { tenantId: ALONE, pipelineId }, select: { id: true, kind: true } });
    const kindOf = new Map(stages.map((s) => [s.id, s.kind]));
    const deals = await prisma.crmDeal.findMany({
        where: { tenantId: ALONE, id: { in: inPipeline.map((c) => c.dealId) } },
        select: { id: true, stageId: true, amountMinor: true, account: { select: { visibility: true, ownerUserId: true } } },
    });
    const byId = new Map(deals.map((d) => [d.id, d]));
    const open = { count: 0, minor: 0 };
    const won = { count: 0, minor: 0 };
    for (const c of inPipeline) {
        const d = byId.get(c.dealId)!;
        expect({ deal: d.id, stageId: d.stageId }).toEqual({ deal: d.id, stageId: c.toStageId });
        if (d.account.visibility === 'PRIVATE' && d.account.ownerUserId !== viewerUserId) continue;
        const into = kindOf.get(c.toStageId) === 'OPEN' ? open : kindOf.get(c.toStageId) === 'WON' ? won : null;
        if (into) {
            into.count += 1;
            into.minor += d.amountMinor;
        }
    }
    return { open: { count: open.count, sumMinor: String(open.minor) }, won: { count: won.count, sumMinor: String(won.minor) } };
}

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

/** One request to a real route handler, as an API client sends it. */
async function call(
    handler: unknown,
    method: string,
    pathname: string,
    params: Record<string, string>,
    opts: { key?: string; body?: unknown } = {},
): Promise<Response> {
    const headers = new Headers();
    if (opts.key) headers.set('authorization', `Bearer ${opts.key}`);
    let body: BodyInit | undefined;
    if (opts.body !== undefined) {
        headers.set('content-type', 'application/json');
        body = JSON.stringify(opts.body);
    }
    const req = new NextRequest(`http://localhost${pathname}`, { method, headers, body });
    return (handler as Handler)(req, { params: Promise.resolve(params) });
}

/** A refusal's reason, wherever the error envelope puts it. */
async function reasonFrom(res: Response): Promise<string | undefined> {
    const text = await res.text();
    if (!text) return undefined;
    try {
        const json = JSON.parse(text) as { reason?: string; details?: { reason?: string }; error?: { details?: { reason?: string } } };
        return json.details?.reason ?? json.error?.details?.reason ?? json.reason;
    } catch {
        return undefined;
    }
}

/** Every P11 route-method, with a body that is valid in shape. */
function p11Routes(ids: { ruleId: string; templateId: string; metricId: string }) {
    const rows: Array<[string, string, unknown, Record<string, string>, unknown?, string?]> = [
        ['admin/crm/automation-rules', 'GET', rulesRoute.GET, {}],
        ['admin/crm/automation-rules', 'POST', rulesRoute.POST, {}, { label: `Walk ${randomUUID().slice(0, 8)}`, taskTitle: 'Walk' }],
        ['admin/crm/automation-rules/[ruleId]', 'GET', ruleRoute.GET, { ruleId: ids.ruleId }],
        ['admin/crm/automation-rules/[ruleId]', 'PATCH', ruleRoute.PATCH, { ruleId: ids.ruleId }, { expectedRevision: 999, idleDays: 8 }],
        ['admin/crm/automation-rules/[ruleId]/status', 'PUT', ruleStatusRoute.PUT, { ruleId: ids.ruleId }, { status: 'PAUSED' }],
        ['admin/crm/automation-rules/preview', 'POST', rulePreviewRoute.POST, {}, { config: {} }],
        ['admin/crm/rule-templates', 'GET', templatesRoute.GET, {}],
        ['admin/crm/rule-templates/[templateId]/applications', 'GET', applicationsRoute.GET, { templateId: ids.templateId }],
        ['admin/crm/rule-templates/[templateId]/apply', 'GET', applyRoute.GET, { templateId: ids.templateId }, undefined, '?version=1'],
        [
            'admin/crm/rule-templates/[templateId]/apply',
            'POST',
            applyRoute.POST,
            { templateId: ids.templateId },
            { version: 1, expectedApplicationId: null, commandId: `walk-${randomUUID()}` },
        ],
        ['admin/crm/rule-templates/[templateId]/rollback', 'GET', rollbackRoute.GET, { templateId: ids.templateId }],
        [
            'admin/crm/rule-templates/[templateId]/rollback',
            'POST',
            rollbackRoute.POST,
            { templateId: ids.templateId },
            { expectedApplicationId: 'cmissingmissingmissing00', commandId: `walk-${randomUUID()}` },
        ],
        ['crm/reports/metrics', 'GET', metricsRoute.GET, {}],
        ['crm/reports/metrics/[metricId]/records', 'GET', recordsRoute.GET, { metricId: ids.metricId }],
        ['crm/reports/metrics/[metricId]/export', 'GET', exportRoute.GET, { metricId: ids.metricId }],
    ];
    return rows.map(([template, method, handler, params, body, query]) => ({
        template,
        method,
        handler,
        params,
        body,
        path: template.replace(/\[(\w+)\]/g, (_m, name: string) => params[name]) + (query ?? ''),
    }));
}

/** The P11 templates of the manifest (P04's pipeline report is not P11's). */
const P11_API = /^(admin\/crm\/(automation-rules|rule-templates)|crm\/reports\/metrics)/;
const P11_PAGES = ['crm/reports', 'admin/crm/automation-rules', 'admin/crm/rule-templates'];

const fixture = {
    /** The default pipeline of ALONE and its five gate deals, by title. */
    pipeline: null as unknown as CrmPipelineView,
    deals: {} as Record<string, string>,
    /** The separate €4,800 case: a second pipeline's deal and its accepted revision. */
    fitOutRevisionId: '',
    intentId: '',
    /** Where every idle deal of this review lives, so the gate's pipeline is never touched. */
    serviceId: '',
    /** A pipeline holding nothing open: a rule bound to it finds nothing to follow up. */
    zonesId: '',
    accountId: '',
    twinPipelineId: '',
    twinAccountId: '',
    twinWonDealId: '',
    /** The challenge's shared template and the rule it made in each workspace. */
    templateId: '',
    aloneRule: '',
    twinRule: '',
    /** The first idle deal of the challenge, and its follow-up. */
    challengeDealId: '',
    followUpTaskId: '',
    /** A manual rule for the key walk, bound to the empty pipeline. */
    walkRule: '',
    /** The second workspace's idle deal, which waits while CRM is switched off there. */
    twinIdleDealId: '',
    fitOutsId: '',
};

/** The idle-deal events among those taken, as the dispatcher would receive them. */
const idleEvents = () => takeEvents().filter((p) => p.event.event === 'CRM_DEAL_IDLE');

/** A refusal's status and its whole details. */
async function refusalOf(p: Promise<unknown>): Promise<{ status: number; details: Record<string, unknown> }> {
    try {
        await p;
    } catch (err) {
        const e = err as { status?: number; details?: Record<string, unknown> };
        return { status: e.status ?? 0, details: e.details ?? {} };
    }
    throw new Error('expected a refusal');
}

/** The open CRM tasks the dashboard's overdue figure counts, for everybody and per seller. */
async function openTaskCounts(ctx: RequestContext) {
    const open = async (ownerUserId?: string) =>
        (await getCrmSalesMetrics(ctx, ownerUserId ? { ownerUserId } : {})).metrics.overdue_tasks.open;
    return { all: await open(), seller: await open(staff.seller), seller2: await open(staff.seller2) };
}

const forDeal = (dealId: string) => (e: { triggerPayloadJson: unknown }) =>
    (e.triggerPayloadJson as { dealId?: string } | null)?.dealId === dealId;

const TV1: CrmRuleTemplateValues = defaultTemplateValues('Idle follow-ups', 'Call the customer');

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    process.env.MODULE_PREVIEW_ERP_TENANTS = TENANTS.join(',');
    getAutomationBus().setDispatcher(async (e) => {
        captured.push(e);
    });
    orgId[ORG_X] = (await prisma.organization.create({ data: { name: ORG_X, slug: ORG_X, modulePolicy: 'EXPLICIT' } })).id;
    orgId[ORG_L] = (await prisma.organization.create({ data: { name: ORG_L, slug: ORG_L } })).id;
    await prisma.organizationModuleGrant.create({ data: { organizationId: orgId[ORG_X], module: 'CRM' } });
    const orgOf: Record<string, string> = { [ALONE]: ORG_X, [TWIN]: ORG_X, [LEGACY]: ORG_L };
    for (const t of TENANTS) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId[orgOf[t]] } });

    for (const k of ['owner', 'manager', 'seller', 'seller2', 'reader'] as const) {
        const email = `${ALONE}-${k}@example.test`;
        staff[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CQSR ${k}` } })).id;
    }
    ownerOf[ALONE] = staff.owner;
    for (const t of [TWIN, LEGACY]) {
        const email = `${t}-owner@example.test`;
        ownerOf[t] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: 'CQSR owner' } })).id;
    }
    for (const org of [ORG_X, ORG_L]) {
        const email = `${org}-admin@example.test`;
        orgAdminOf[org] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: 'CQSR org admin' } })).id;
        await prisma.orgMembership.create({ data: { organizationId: orgId[org], userId: orgAdminOf[org], role: OrgRole.ORG_ADMIN } });
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: ALONE, userId: staff.owner, role: Role.OWNER },
            { tenantId: ALONE, userId: staff.manager, role: Role.ADMIN },
            { tenantId: ALONE, userId: staff.seller, role: Role.EDITOR },
            { tenantId: ALONE, userId: staff.seller2, role: Role.EDITOR },
            { tenantId: ALONE, userId: staff.reader, role: Role.READER },
            { tenantId: TWIN, userId: ownerOf[TWIN], role: Role.OWNER },
            { tenantId: LEGACY, userId: ownerOf[LEGACY], role: Role.OWNER },
        ],
    });
    for (const t of TENANTS) {
        const { plaintext, keyHash, keyPrefix } = generateApiKey();
        await prisma.tenantApiKey.create({ data: { tenantId: t, name: `cqsr-${SUITE}`, keyPrefix, keyHash, scopes: ['*'], createdById: ownerOf[t] } });
        key[t] = plaintext;
    }

    // The board: five deals worth €29,950, all the seller's, two won.
    const seller = await as('seller');
    const accounts: Record<string, string> = {};
    for (const name of ['Albatross Holdings', 'Brightwater Supply', 'Cedar Partners']) {
        accounts[name] = (await createCrmAccount(seller, { name })).id;
    }
    fixture.pipeline = (await listCrmPipelines(seller))[0];
    const seed: Array<[string, string, string, string]> = [
        ['Albatross renewal', 'Albatross Holdings', '1250', 'New'],
        ['Brightwater fit-out', 'Brightwater Supply', '4800.00', 'Quote'],
        ['Cedar support', 'Cedar Partners', '3400', 'Negotiation'],
        ['Albatross licences', 'Albatross Holdings', '12000', 'Negotiation'],
        ['Brightwater rollout', 'Brightwater Supply', '8500', 'Quote'],
    ];
    for (const [title, account, amount, stage] of seed) {
        const { deal } = await createCrmDeal(seller, { accountId: accounts[account], title, amount, stageId: stageNamed(fixture.pipeline, stage).id });
        fixture.deals[title] = deal.id;
    }
    const won = stageNamed(fixture.pipeline, 'Won');
    for (const title of ['Albatross licences', 'Brightwater rollout']) {
        const { deal } = await getCrmDeal(seller, fixture.deals[title]);
        await moveCrmDeal(seller, deal.id, { toStageId: won.id, expectedVersion: deal.version, commandId: command() });
    }
    // A deal at the second seller's PRIVATE account, in the same pipeline.
    const seller2 = await as('seller2');
    const hidden = await createCrmAccount(seller2, { name: 'Hidden Holdings', visibility: 'PRIVATE' });
    await createCrmDeal(seller2, { accountId: hidden.id, title: 'Hidden deal', amount: '700' });

    // The separate €4,800 case, accepted on a deal in a second pipeline.
    const manager = await as('manager');
    const settings = await getCrmQuoteSettings(manager);
    await updateCrmQuoteSettings(manager, {
        expectedVersion: settings.version,
        seller: { legalName: 'Синтетичен Продавач ЕООД', address: 'ул. Примерна 1, София', vatNumber: 'BG000000000' },
    });
    const productId = (await createCrmProduct(manager, { productName: 'Пакет обзавеждане', unitLabel: 'бр.', unitPrice: '2000', taxRatePercent: '20' })).id;
    const fitOuts = await createCrmPipeline(manager, { name: 'Fit-outs' });
    fixture.fitOutsId = fitOuts.id;
    const fitting = await createCrmAccount(seller, { name: 'Fitting Trade Ltd' });
    const fitOutDealId = (await createCrmDeal(seller, { accountId: fitting.id, title: 'Showroom fit-out', amount: '4800', pipelineId: fitOuts.id })).deal.id;
    const { detail } = await createCrmQuote(seller, { dealId: fitOutDealId, lines: [{ productId, quantity: '2' }] });
    for (const action of ['SUBMIT', 'PRESENT', 'ACCEPT'] as const) {
        await decideCrmQuoteRevision(seller, detail.current.id, {
            action,
            expectedHash: detail.current.contentHash,
            commandId: command(),
            ...(action === 'ACCEPT'
                ? { acceptance: { method: 'SIGNED_DOCUMENT' as const, customerAcceptedAt: new Date().toISOString(), signatoryName: 'Maria Customerova', reference: 'PO-2026-0042' } }
                : {}),
        });
    }
    fixture.fitOutRevisionId = detail.current.id;

    fixture.serviceId = (await createCrmPipeline(manager, { name: 'Service' })).id;
    fixture.zonesId = (await createCrmPipeline(manager, { name: 'Zones' })).id;
    fixture.accountId = (await createCrmAccount(seller, { name: 'Пример Трейд ООД' })).id;

    // The twin workspace: one won deal, so its figures could leak into ours.
    const t = await twin();
    fixture.twinPipelineId = (await listCrmPipelines(t))[0].id;
    fixture.twinAccountId = (await createCrmAccount(t, { name: 'Twin Partners' })).id;
    const twinPipeline = (await listCrmPipelines(t))[0];
    const { deal: twinDeal } = await createCrmDeal(t, { accountId: fixture.twinAccountId, title: 'Twin licences', amount: '999' });
    await moveCrmDeal(t, twinDeal.id, { toStageId: stageNamed(twinPipeline, 'Won').id, expectedVersion: twinDeal.version, commandId: command() });
    fixture.twinWonDealId = twinDeal.id;
});

afterEach(() => {
    mockAutomationActive = true;
});

afterAll(async () => {
    resetAutomationBus();
    for (const [name, value] of [
        ['MODULE_PREVIEW_CRM_TENANTS', saved.crm],
        ['MODULE_PREVIEW_ERP_TENANTS', saved.erp],
    ] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    const inOrgs = { where: { organizationId: { in: Object.values(orgId) } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.crmAutomationFiring.deleteMany(inTenants);
    await prisma.crmAutomationRun.deleteMany(inTenants);
    await prisma.crmRuleTemplateApplication.deleteMany(inTenants);
    await prisma.crmAutomationRuleRevision.deleteMany(inTenants);
    await prisma.automationExecution.deleteMany(inTenants);
    await prisma.automationRule.deleteMany(inTenants);
    await prisma.crmRuleTemplateVersion.deleteMany(inOrgs);
    await prisma.crmRuleTemplate.deleteMany(inOrgs);
    await deleteOrgAuditRowsForOrganizations(prisma, Object.values(orgId));
    await prisma.moduleOutboxEvent.deleteMany(inTenants);
    await prisma.notification.deleteMany(inTenants);
    await prisma.taskReminder.deleteMany(inTenants);
    await prisma.taskLink.deleteMany(inTenants);
    await prisma.task.deleteMany(inTenants);
    await prisma.taskKeySequence.deleteMany(inTenants);
    await prisma.crmInvoiceIntentEvent.deleteMany(inTenants);
    await prisma.crmInvoiceBalanceObservation.deleteMany(inTenants);
    await prisma.crmInvoiceStatusFact.deleteMany(inTenants);
    await prisma.crmInvoiceLink.deleteMany(inTenants);
    await prisma.crmInvoiceHandoffRow.deleteMany(inTenants);
    await prisma.crmInvoiceHandoffBatch.deleteMany(inTenants);
    await prisma.crmInvoiceIntent.deleteMany(inTenants);
    await prisma.crmQuotePresentation.deleteMany(inTenants);
    await prisma.crmQuoteDocumentLink.deleteMany(inTenants);
    await prisma.crmQuoteDocument.deleteMany(inTenants);
    await prisma.fileRecord.deleteMany(inTenants);
    await prisma.crmQuoteDecision.deleteMany(inTenants);
    await prisma.crmQuoteLine.deleteMany(inTenants);
    await prisma.crmQuoteRevision.deleteMany(inTenants);
    await prisma.crmQuote.deleteMany(inTenants);
    await prisma.crmProduct.deleteMany(inTenants);
    await prisma.crmQuoteSettings.deleteMany(inTenants);
    await prisma.crmStageChange.deleteMany(inTenants);
    await prisma.crmDeal.deleteMany(inTenants);
    await prisma.crmStage.deleteMany(inTenants);
    await prisma.crmPipeline.deleteMany(inTenants);
    await prisma.crmTimelineEvent.deleteMany(inTenants);
    await prisma.crmAccount.deleteMany(inTenants);
    await prisma.tenantModuleOptOut.deleteMany(inTenants);
    await prisma.tenantApiKey.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.orgMembership.deleteMany(inOrgs);
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    const userIds = [...Object.values(staff), ...Object.values(ownerOf), ...Object.values(orgAdminOf)];
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: [...new Set(userIds)] } } });
    await prisma.$disconnect();
});

// ─── The gate ───────────────────────────────────────────────────────

describe('the review’s gate', () => {
    it('drills into €9,450 open and €20,500 won, each rebuilt from the stage history', async () => {
        const seller = await as('seller');
        const q = { pipelineId: fixture.pipeline.id };
        const { metrics } = await getCrmSalesMetrics(seller, q);
        expect(metrics.open_value.totals).toStrictEqual([{ currency: 'EUR', count: 3, sumMinor: '945000', sum: '9450.00' }]);
        const open = (await listCrmSalesMetricRecords(seller, 'open_value', q)).items as CrmMetricDealRecord[];
        expect(open.map((d) => d.title).sort()).toEqual(['Albatross renewal', 'Brightwater fit-out', 'Cedar support']);
        expect(sumMinor(open)).toBe('945000');
        expect(metrics.closed_win_rate).toMatchObject({ state: 'AVAILABLE', closed: 2, won: 2, lost: 0, rateBp: 10000 });
        expect(metrics.closed_win_rate.wonTotals).toStrictEqual([{ currency: 'EUR', count: 2, sumMinor: '2050000', sum: '20500.00' }]);
        const closed = (await listCrmSalesMetricRecords(seller, 'closed_win_rate', q)).items as CrmMetricDealRecord[];
        expect(closed.map((d) => d.title).sort()).toEqual(['Albatross licences', 'Brightwater rollout']);
        expect(sumMinor(closed)).toBe('2050000');
        expect((await exportCrmSalesMetricRecords(seller, 'open_value', q, { locale: 'en' })).rows).toBe(3);
        expect(await rebuildFromHistory(fixture.pipeline.id, staff.seller)).toEqual({
            open: { count: 3, sumMinor: '945000' },
            won: { count: 2, sumMinor: '2050000' },
        });
        // The private deal is its owner's alone: in their figure and rebuild, in nobody else's.
        const seller2 = await as('seller2');
        expect((await getCrmSalesMetrics(seller2, q)).metrics.open_value.totals).toStrictEqual([
            { currency: 'EUR', count: 4, sumMinor: '1015000', sum: '10150.00' },
        ]);
        expect((await rebuildFromHistory(fixture.pipeline.id, staff.seller2)).open).toEqual({ count: 4, sumMinor: '1015000' });
    });

    it('counts the separate €4,800 acceptance as accepted value, and no cash by acceptance or an invoice alone', async () => {
        const manager = await as('manager');
        const all = (await getCrmSalesMetrics(manager)).metrics;
        expect(all.accepted_value).toMatchObject({ state: 'AVAILABLE', count: 1, late: 0 });
        expect(all.accepted_value.totals).toStrictEqual([{ currency: 'EUR', count: 1, sumMinor: '480000', sum: '4800.00' }]);
        expect(all.outstanding_invoices).toMatchObject({ state: 'AVAILABLE', issued: 0, paid: 0, outstanding: [], settled: [] });
        const named = (await getCrmSalesMetrics(manager, { pipelineId: fixture.fitOutsId })).metrics;
        expect(eur(named.open_value.totals)).toBe('4800.00');
        expect(named.closed_win_rate).toMatchObject({ closed: 0, won: 0, rateBp: null });
        expect(eur(named.accepted_value.totals)).toBe('4800.00');

        // Offered to finance and invoiced by hand: issued, its balance never observed. Still no cash.
        const { rows } = await offerCrmInvoiceIntents(manager, { revisionIds: [fixture.fitOutRevisionId] });
        fixture.intentId = rows[0].intent!.id;
        await previewAndCommitHandoff(manager, { intentIds: [fixture.intentId], commandId: command() });
        const handed = (await getCrmInvoiceIntent(manager, fixture.intentId)).intent;
        await recordCrmInvoiceReference(manager, fixture.intentId, {
            externalIssuer: 'Manual books',
            externalReference: `INV-${SUITE}`,
            sourceTimestamp: new Date(Date.now() - 60_000).toISOString(),
            expectedVersion: handed.version,
            commandId: command(),
        });
        const after = (await getCrmSalesMetrics(manager)).metrics;
        expect(after.outstanding_invoices).toMatchObject({ state: 'UNAVAILABLE', reason: 'BALANCE_NOT_OBSERVED', issued: 1, outstanding: [], settled: [] });
        expect(eur(after.accepted_value.totals)).toBe('4800.00');
    });
});

// ─── Reports compared ───────────────────────────────────────────────

describe('reports compared', () => {
    it('keeps each workspace’s figures, records, exports and search its own', async () => {
        const seller = await as('seller');
        const foreignPipeline = { pipelineId: fixture.twinPipelineId };
        expect(await reasonOf(getCrmSalesMetrics(seller, foreignPipeline))).toEqual({ status: 404, reason: 'CRM_PIPELINE_NOT_FOUND' });
        expect(await reasonOf(listCrmSalesMetricRecords(seller, 'closed_win_rate', foreignPipeline))).toEqual({
            status: 404,
            reason: 'CRM_PIPELINE_NOT_FOUND',
        });
        expect(await reasonOf(exportCrmSalesMetricRecords(seller, 'open_value', foreignPipeline, { locale: 'en' }))).toEqual({
            status: 404,
            reason: 'CRM_PIPELINE_NOT_FOUND',
        });
        const res = await call(metricsRoute.GET, 'GET', `/api/t/${ALONE}/crm/reports/metrics?pipelineId=${fixture.twinPipelineId}`, { tenantSlug: ALONE }, { key: key[ALONE] });
        expect({ status: res.status, reason: await reasonFrom(res) }).toEqual({ status: 404, reason: 'CRM_PIPELINE_NOT_FOUND' });
        // Another workspace's owner, named as the owner filter, owns nothing here.
        const theirs = (await getCrmSalesMetrics(seller, { pipelineId: fixture.pipeline.id, ownerUserId: ownerOf[TWIN] })).metrics;
        expect(theirs.open_value.count).toBe(0);
        expect(theirs.closed_win_rate).toMatchObject({ closed: 0 });
        const found = await searchCrm(seller, 'Twin');
        expect([found.accounts, found.people, found.leads]).toEqual([[], [], []]);
        const csv = (await exportCrmSalesMetricRecords(seller, 'closed_win_rate', {}, { locale: 'en' })).csv;
        expect(csv).not.toContain('Twin');
        expect(csv).not.toContain(fixture.twinWonDealId);
        // And the second workspace reads exactly its own.
        const t = (await getCrmSalesMetrics(await twin())).metrics;
        expect(t.closed_win_rate.wonTotals).toStrictEqual([{ currency: 'EUR', count: 1, sumMinor: '99900', sum: '999.00' }]);
        expect(t.open_value.count).toBe(0);
    });

    it('reads a close on the day it fell in the zone asked, and refuses a zone that does not exist', async () => {
        const manager = await as('manager');
        const seller = await as('seller');
        const zones = (await listCrmPipelines(manager)).find((p) => p.id === fixture.zonesId)!;
        const { deal } = await createCrmDeal(seller, { accountId: fixture.accountId, title: 'Late night order', amount: '640', pipelineId: zones.id });
        await moveCrmDeal(seller, deal.id, { toStageId: stageNamed(zones, 'Won').id, expectedVersion: deal.version, commandId: command() });
        // 22:30 UTC on 14 June is 01:30 on 15 June in Sofia (summer time).
        await prisma.$executeRaw`UPDATE "CrmDeal" SET "closedAt" = ${new Date('2026-06-14T22:30:00.000Z')} WHERE "id" = ${deal.id}`;
        const rate = async (day: string, timeZone?: string) =>
            (await getCrmSalesMetrics(manager, { pipelineId: zones.id, from: day, to: day, ...(timeZone ? { timeZone } : {}) })).metrics.closed_win_rate;
        expect(await rate('2026-06-15', 'Europe/Sofia')).toMatchObject({ closed: 1, won: 1 });
        expect(await rate('2026-06-14', 'Europe/Sofia')).toMatchObject({ closed: 0, won: 0 });
        expect(await rate('2026-06-14', 'UTC')).toMatchObject({ closed: 1, won: 1 });
        expect(await rate('2026-06-15', 'UTC')).toMatchObject({ closed: 0, won: 0 });
        // No zone named: the reader's own, Europe/Sofia until they choose another.
        expect(await rate('2026-06-15')).toMatchObject({ closed: 1, won: 1 });
        const titles = async (timeZone: string) =>
            ((await listCrmSalesMetricRecords(manager, 'closed_win_rate', { pipelineId: zones.id, from: '2026-06-15', to: '2026-06-15', timeZone }))
                .items as CrmMetricDealRecord[]).map((d) => d.title);
        expect(await titles('Europe/Sofia')).toEqual(['Late night order']);
        expect(await titles('UTC')).toEqual([]);
        expect(await reasonOf(getCrmSalesMetrics(manager, { timeZone: 'Mars/Olympus' }))).toEqual({ status: 400, reason: 'CRM_METRIC_TIME_ZONE' });
    });

    it('moves a corrected win off the day it was counted on, and counts the reopening and the correction when they happened', async () => {
        const manager = await as('manager');
        const seller = await as('seller');
        const corrections = await createCrmPipeline(manager, { name: 'Corrections' });
        const { deal } = await createCrmDeal(seller, { accountId: fixture.accountId, title: 'Spring order', amount: '500', pipelineId: corrections.id });
        const won = await moveCrmDeal(seller, deal.id, { toStageId: stageNamed(corrections, 'Won').id, expectedVersion: deal.version, commandId: command() });
        const past = new Date(Date.now() - 40 * DAY);
        await prisma.$executeRaw`UPDATE "CrmDeal" SET "closedAt" = ${past} WHERE "id" = ${deal.id}`;
        const then = dayIn(past, 'Europe/Sofia');
        const today = dayIn(new Date(), 'Europe/Sofia');
        const rate = async (day: string) =>
            (await getCrmSalesMetrics(manager, { pipelineId: corrections.id, from: day, to: day })).metrics.closed_win_rate;
        expect(await rate(then)).toMatchObject({ closed: 1, won: 1 });

        // The late correction undoes the win, with its reason.
        const leftStage = won.change.fromStageId;
        if (!leftStage) throw new Error('the win names the stage it left');
        const undone = await moveCrmDeal(seller, deal.id, {
            toStageId: leftStage,
            expectedVersion: won.deal.version,
            commandId: command(),
            correctsChangeId: won.change.id,
            moveNote: 'Won by mistake',
        });
        expect(undone.deal.closedAt).toBeNull();
        expect(await rate(then)).toMatchObject({ closed: 0, won: 0 });
        expect(await rate(today)).toMatchObject({ closed: 0, reopened: 1, corrections: 1 });

        // Won again today: counted today, never again on the earlier day.
        await moveCrmDeal(seller, deal.id, { toStageId: stageNamed(corrections, 'Won').id, expectedVersion: undone.deal.version, commandId: command() });
        expect(await rate(today)).toMatchObject({ closed: 1, won: 1, reopened: 1, corrections: 1 });
        expect(await rate(then)).toMatchObject({ closed: 0 });
        expect(CRM_SALES_METRIC_DICTIONARY.closed_win_rate).toMatchObject({ reopening: 'LEAVES_UNTIL_CLOSED_AGAIN', lateEvents: 'CLOSE_TIME_IS_THE_MOVE' });
    });
});

// ─── The challenge ──────────────────────────────────────────────────

describe('the challenge', () => {
    it('applies one template to two workspaces; the withdrawn run stops, the other makes one follow-up, and every run id reconciles', async () => {
        const org = orgCtx(ORG_X);
        fixture.templateId = (await createCrmRuleTemplate(org, { name: 'Follow-ups', values: TV1, commandId: command() })).template.id;
        const manager = await as('manager');
        const t = await twin();
        for (const [ctx, slot] of [
            [manager, 'aloneRule'],
            [t, 'twinRule'],
        ] as const) {
            const plan = await previewCrmRuleTemplateApply(ctx, fixture.templateId);
            expect(plan).toMatchObject({ kind: 'CREATE', ruleId: null, nameTaken: false, expectedApplicationId: null });
            const act = await applyCrmRuleTemplate(ctx, fixture.templateId, { version: 1, expectedApplicationId: null, commandId: command() });
            expect(act.application).toMatchObject({ kind: 'APPLY', outcome: 'CREATED', templateVersion: 1 });
            fixture[slot] = act.ruleId;
            expect(await ruleValues(act.ruleId)).toMatchObject({
                name: 'CRM: Idle follow-ups',
                status: 'DISABLED',
                revision: 1,
                config: { idleDays: 7, cooldownDays: 7, dailyLimit: 50, pipelineId: null, taskTitle: 'Call the customer', taskDueInDays: 1 },
            });
        }
        // ALONE scopes its rule to the Service pipeline and shortens the cooldown: two local overrides.
        await reviseCrmAutomationRule(manager, fixture.aloneRule, { expectedRevision: 1, pipelineId: fixture.serviceId, cooldownDays: 3 });
        expect(await ruleValues(fixture.aloneRule)).toMatchObject({ revision: 2, config: { pipelineId: fixture.serviceId, cooldownDays: 3 } });
        await setCrmAutomationRuleStatus(manager, fixture.aloneRule, 'ENABLED');
        await setCrmAutomationRuleStatus(t, fixture.twinRule, 'ENABLED');

        const seller = await as('seller');
        fixture.challengeDealId = await idleDeal(seller, fixture.accountId, 'Service contract', fixture.serviceId);
        fixture.twinIdleDealId = await idleDeal(t, fixture.twinAccountId, 'Twin service', fixture.twinPipelineId);
        const idleSince = (await prisma.crmDeal.findUniqueOrThrow({ where: { id: fixture.challengeDealId } })).updatedAt;
        const before = await openTaskCounts(manager);
        takeEvents();

        // Two sweeps of each workspace at once: each run emits its own event, under its own id.
        const sweeps = await Promise.all([ALONE, ALONE, TWIN, TWIN].map((id) => sweepCrmAutomationRules(id)));
        const runs = sweeps.flatMap((s) => s.rules);
        expect(runs.map((r) => [r.outcome, r.eventsEmitted])).toEqual([
            ['SWEPT', 1],
            ['SWEPT', 1],
            ['SWEPT', 1],
            ['SWEPT', 1],
        ]);
        const runIds = runs.map((r) => r.runId);
        expect(new Set(runIds).size).toBe(4);
        const events = idleEvents();
        expect(events.map(eventRun).sort()).toEqual([...runIds].sort());
        for (const e of events) expect(e.event.stableKey).toContain(eventRun(e));
        expect((await prisma.crmAutomationRun.findMany({ where: { id: { in: runIds } } })).map((r) => r.id).sort()).toEqual([...runIds].sort());
        expect(events.filter((e) => e.tenantId === ALONE).map(eventDeal)).toEqual([fixture.challengeDealId, fixture.challengeDealId]);
        expect(events.filter((e) => e.tenantId === TWIN).map(eventDeal)).toEqual([fixture.twinIdleDealId, fixture.twinIdleDealId]);

        // TWIN switches CRM off between the sweep and the dispatch; a context built before it is stale.
        const twinEarly = await twin();
        await prisma.tenantModuleOptOut.create({ data: { tenantId: TWIN, module: 'CRM' } });
        // Every event dispatched at once, and one of ALONE's twice (two workers on one job).
        const first = events.find((e) => e.tenantId === ALONE)!;
        const results = await Promise.all([...events, first].map((p) => runAutomationEventDispatch(p)));
        const total = (k: 'executionsCreated' | 'executionsFailed' | 'executionsSkippedDuplicate') => results.reduce((n, r) => n + r[k], 0);
        expect({ created: total('executionsCreated'), failed: total('executionsFailed'), duplicate: total('executionsSkippedDuplicate') }).toEqual({
            created: 4,
            failed: 2,
            duplicate: 1,
        });

        const aloneRuns = await executionsOf(fixture.aloneRule);
        expect(aloneRuns.map((e) => [e.status, summaryOf(e)]).sort()).toEqual([
            ['SUCCEEDED', 'CRM follow-up created'],
            ['SUCCEEDED', 'CRM rule skipped: ALREADY_FIRED'],
        ]);
        const firings = await firingsOf(fixture.aloneRule);
        expect(firings).toHaveLength(1);
        expect(firings[0]).toMatchObject({ dealId: fixture.challengeDealId, idleSince });
        expect(await getCrmTask(seller, firings[0].createdTaskId)).toMatchObject({
            title: 'Call the customer',
            dealId: fixture.challengeDealId,
            assigneeUserId: staff.seller,
            status: 'TO_DO',
        });

        // The withdrawn workspace: its run stopped, nothing made, its sweep and job paused, a stale context refused.
        const twinRuns = await executionsOf(fixture.twinRule);
        expect(twinRuns.map((e) => e.status)).toEqual(['FAILED', 'FAILED']);
        for (const e of twinRuns) expect(e.errorMessage).toMatch(/^MODULE_NOT_HELD: /);
        expect(await firingsOf(fixture.twinRule)).toEqual([]);
        expect(await prisma.task.count({ where: { tenantId: TWIN, sourceModule: 'CRM' } })).toBe(0);
        expect((await sweepCrmAutomationRules(TWIN)).rules).toEqual([]);
        expect(await executorRegistry.execute('crm-automation-sweep', { tenantId: TWIN })).toMatchObject({
            success: true,
            pausedFor: { module: 'CRM', reason: 'MODULE_NOT_HELD' },
        });
        expect(await reasonOf(getCrmAutomationRule(twinEarly, fixture.twinRule))).toEqual({ status: 404, reason: MODULE_NOT_GRANTED });
        expect(await reasonOf(getCrmSalesMetrics(twinEarly))).toEqual({ status: 404, reason: MODULE_NOT_GRANTED });

        // The follow-up wakes nothing: no idle event, no execution, the deal untouched, the next sweep quiet.
        const echoes = takeEvents();
        expect(echoes.filter((p) => p.event.event === 'CRM_DEAL_IDLE')).toEqual([]);
        const echoed = await Promise.all(echoes.map((p) => runAutomationEventDispatch(p)));
        expect(echoed.reduce((n, r) => n + r.executionsCreated, 0)).toBe(0);
        expect((await prisma.crmDeal.findUniqueOrThrow({ where: { id: fixture.challengeDealId } })).updatedAt).toEqual(idleSince);
        expect((await sweepCrmAutomationRules(ALONE)).rules.map((r) => r.eventsEmitted)).toEqual([0]);
        expect(idleEvents()).toEqual([]);

        // Reconcile: the run, its event, the execution, the firing and the audit row name one run.
        const made = aloneRuns.find((e) => summaryOf(e) === 'CRM follow-up created')!;
        const skipped = aloneRuns.find((e) => e.id !== made.id)!;
        const madeRun = (made.triggerPayloadJson as { runId: string }).runId;
        expect(runIds).toContain(madeRun);
        expect(made.outcomeJson).toMatchObject({
            runId: madeRun,
            firingId: firings[0].id,
            taskId: firings[0].createdTaskId,
            dealId: fixture.challengeDealId,
            revision: 2,
        });
        expect(firings[0].executionId).toBe(made.id);
        const audit = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: ALONE, action: 'CRM_AUTOMATION_RULE_FIRED', entityId: fixture.aloneRule } });
        expect(audit.detailsJson).toMatchObject({ runId: madeRun, firingId: firings[0].id, taskId: firings[0].createdTaskId, executionId: made.id, revision: 2 });
        const skippedRun = (skipped.triggerPayloadJson as { runId: string }).runId;
        expect(runIds).toContain(skippedRun);
        expect(skippedRun).not.toBe(madeRun);
        expect(skipped.outcomeJson).toMatchObject({ runId: skippedRun, skipped: 'ALREADY_FIRED', firingId: firings[0].id });
        expect(await prisma.crmAutomationRun.findUniqueOrThrow({ where: { id: madeRun } })).toMatchObject({
            automationRuleId: fixture.aloneRule,
            revision: 2,
            outcome: 'SWEPT',
            eventsEmitted: 1,
        });

        // The scoped dashboard totals moved by exactly the one follow-up, and the board not at all.
        expect(await openTaskCounts(manager)).toEqual({ all: before.all + 1, seller: before.seller + 1, seller2: before.seller2 });
        expect(eur((await getCrmSalesMetrics(manager)).metrics.open_value.totals)).toBe('9450.00');
        fixture.followUpTaskId = firings[0].createdTaskId;
    });

    it('refuses an old revision’s event after the template changed and was rolled back, and keeps the local override', async () => {
        const org = orgCtx(ORG_X);
        const manager = await as('manager');
        const seller = await as('seller');
        const renewal = await idleDeal(seller, fixture.accountId, 'Service renewal', fixture.serviceId);
        takeEvents();
        expect((await sweepCrmAutomationRules(ALONE)).rules.map((r) => [r.revision, r.eventsEmitted])).toEqual([[2, 1]]);
        const [old] = idleEvents();
        expect(eventDeal(old)).toBe(renewal);

        const v2 = await versionCrmRuleTemplate(org, fixture.templateId, {
            values: { ...TV1, taskTitle: 'Call the customer today' },
            expectedVersion: 1,
            commandId: command(),
        });
        expect(v2.template.latestVersion).toBe(2);
        // A new version changes no workspace by itself.
        expect((await ruleValues(fixture.aloneRule)).revision).toBe(2);
        expect((await ruleValues(fixture.twinRule)).revision).toBe(1);

        const plan = await previewCrmRuleTemplateApply(manager, fixture.templateId);
        expect(plan).toMatchObject({ kind: 'UPDATE', version: 2, ruleId: fixture.aloneRule, changed: ['taskTitle'], keptLocal: ['cooldownDays'] });
        const applied = await applyCrmRuleTemplate(manager, fixture.templateId, { version: 2, expectedApplicationId: plan.expectedApplicationId, commandId: command() });
        expect(applied.application).toMatchObject({ kind: 'APPLY', outcome: 'UPDATED', templateVersion: 2, fromRuleRevision: 2, toRuleRevision: 3 });
        expect(await ruleValues(fixture.aloneRule)).toMatchObject({
            revision: 3,
            status: 'ENABLED',
            config: { taskTitle: 'Call the customer today', cooldownDays: 3, pipelineId: fixture.serviceId },
        });

        // The event planned under revision 2 is refused; a fresh sweep plans under 3 and follows up.
        expect((await runAutomationEventDispatch(old)).executionsCreated).toBe(1);
        const superseded = () =>
            executionsOf(fixture.aloneRule).then((rows) => rows.filter((e) => summaryOf(e) === 'CRM rule skipped: REVISION_SUPERSEDED'));
        expect(await superseded()).toHaveLength(1);
        expect(await firingsOf(fixture.aloneRule, renewal)).toEqual([]);
        expect((await sweepCrmAutomationRules(ALONE)).rules.map((r) => [r.revision, r.eventsEmitted])).toEqual([[3, 1]]);
        const [current] = idleEvents();
        await runAutomationEventDispatch(current);
        const madeNow = await firingsOf(fixture.aloneRule, renewal);
        expect(madeNow).toHaveLength(1);
        expect((await getCrmTask(seller, madeNow[0].createdTaskId)).title).toBe('Call the customer today');

        // The rollback restores the template's text and keeps the workspace's own cooldown and pipeline.
        const back = await previewCrmRuleTemplateRollback(manager, fixture.templateId);
        expect(back).toMatchObject({ kind: 'REVERT', ruleId: fixture.aloneRule, restoresVersion: 1, changed: ['taskTitle'], expectedApplicationId: applied.application!.id });
        const undone = await rollbackCrmRuleTemplate(manager, fixture.templateId, { expectedApplicationId: back.expectedApplicationId, commandId: command() });
        expect(undone.application).toMatchObject({
            kind: 'ROLLBACK',
            outcome: 'REVERTED',
            templateVersion: 1,
            undoesApplicationId: applied.application!.id,
            fromRuleRevision: 3,
            toRuleRevision: 4,
        });
        expect(await ruleValues(fixture.aloneRule)).toMatchObject({
            revision: 4,
            status: 'ENABLED',
            config: { taskTitle: 'Call the customer', cooldownDays: 3, pipelineId: fixture.serviceId },
        });

        // Both earlier events replayed after the template moved on: each refused, nothing made twice.
        for (const p of [old, current]) {
            const replay = { ...p, event: { ...p.event, stableKey: `${p.event.stableKey}:replay` } };
            expect((await runAutomationEventDispatch(replay)).executionsCreated).toBe(1);
        }
        expect(await superseded()).toHaveLength(3);
        expect(await firingsOf(fixture.aloneRule, renewal)).toHaveLength(1);
        idleEvents();
    });

    it('lets the workspace that switched CRM back on follow its idle deal up, once', async () => {
        await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: TWIN, module: 'CRM' } });
        takeEvents();
        const sweep = await sweepCrmAutomationRules(TWIN);
        expect(sweep.rules.map((r) => [r.revision, r.eventsEmitted])).toEqual([[1, 1]]);
        const [event] = idleEvents();
        expect(eventRun(event)).toBe(sweep.rules[0].runId);
        await runAutomationEventDispatch(event);
        const firings = await firingsOf(fixture.twinRule);
        expect(firings.map((f) => f.dealId)).toEqual([fixture.twinIdleDealId]);
        expect(await getCrmTask(await twin(), firings[0].createdTaskId)).toMatchObject({
            title: 'Call the customer',
            assigneeUserId: ownerOf[TWIN],
            dealId: fixture.twinIdleDealId,
        });
        expect(await prisma.task.count({ where: { tenantId: TWIN, sourceModule: 'CRM' } })).toBe(1);
        idleEvents();
    });
});

// ─── A trigger gone stale ───────────────────────────────────────────

describe('a trigger gone stale', () => {
    it('skips a deal that changed between the sweep and the dispatch, and the change starts a new idle period', async () => {
        const seller = await as('seller');
        const visit = await idleDeal(seller, fixture.accountId, 'Service visit', fixture.serviceId);
        takeEvents();
        await sweepCrmAutomationRules(ALONE);
        const events = idleEvents();
        expect(events.map(eventDeal)).toEqual([visit]);
        const { deal } = await getCrmDeal(seller, visit);
        await updateCrmDeal(seller, visit, { expectedVersion: deal.version, title: 'Service visit (rebooked)' });
        await runAutomationEventDispatch(events[0]);
        expect((await executionsOf(fixture.aloneRule)).filter(forDeal(visit)).map(summaryOf)).toEqual(['CRM rule skipped: NO_LONGER_IDLE']);
        expect(await firingsOf(fixture.aloneRule, visit)).toEqual([]);
        takeEvents();
        await sweepCrmAutomationRules(ALONE);
        expect(idleEvents()).toEqual([]);
    });
});

// ─── Templates ──────────────────────────────────────────────────────

describe('templates', () => {
    it('applies and rolls back the same template twice: two rules, each archived, the name free again', async () => {
        const org = orgCtx(ORG_X);
        const manager = await as('manager');
        const { template } = await createCrmRuleTemplate(org, { name: 'Quiet deals', values: defaultTemplateValues('Quiet deals', 'Check in'), commandId: command() });
        const made: string[] = [];
        for (let round = 0; round < 2; round++) {
            const plan = await previewCrmRuleTemplateApply(manager, template.id);
            expect(plan).toMatchObject({ kind: 'CREATE', nameTaken: false });
            const act = await applyCrmRuleTemplate(manager, template.id, { version: 1, expectedApplicationId: plan.expectedApplicationId, commandId: command() });
            expect(act.application).toMatchObject({ kind: 'APPLY', outcome: 'CREATED' });
            expect(await ruleValues(act.ruleId)).toMatchObject({ name: 'CRM: Quiet deals', status: 'DISABLED', deletedAt: null, config: { pipelineId: null } });
            const back = await previewCrmRuleTemplateRollback(manager, template.id);
            expect(back).toMatchObject({ kind: 'ARCHIVE', ruleId: act.ruleId, restoresVersion: null });
            const undone = await rollbackCrmRuleTemplate(manager, template.id, { expectedApplicationId: back.expectedApplicationId, commandId: command() });
            expect(undone.application).toMatchObject({ kind: 'ROLLBACK', outcome: 'ARCHIVED', undoesApplicationId: act.application!.id });
            const archived = await ruleValues(act.ruleId);
            expect(archived).toMatchObject({ name: `CRM (archived ${act.ruleId}): Quiet deals`, status: 'ARCHIVED' });
            expect(await reasonOf(reviseCrmAutomationRule(manager, act.ruleId, { expectedRevision: archived.revision, idleDays: 9 }))).toEqual({
                status: 409,
                reason: 'CRM_AUTOMATION_RULE_ARCHIVED',
            });
            expect(await reasonOf(setCrmAutomationRuleStatus(manager, act.ruleId, 'ENABLED'))).toEqual({ status: 409, reason: 'CRM_AUTOMATION_RULE_ARCHIVED' });
            made.push(act.ruleId);
        }
        expect(new Set(made).size).toBe(2);
        const { applications } = await listCrmRuleTemplateApplications(manager, template.id);
        expect(applications.map((a) => `${a.kind}:${a.outcome}`)).toEqual(['ROLLBACK:ARCHIVED', 'APPLY:CREATED', 'ROLLBACK:ARCHIVED', 'APPLY:CREATED']);
    });

    it('refuses to overwrite a rule this workspace made by hand under the template’s name', async () => {
        const org = orgCtx(ORG_X);
        const manager = await as('manager');
        const manual = await createCrmAutomationRule(manager, { label: 'Call list', taskTitle: 'Ring them', idleDays: 21, pipelineId: fixture.zonesId });
        const before = await ruleValues(manual.id);
        const { template } = await createCrmRuleTemplate(org, { name: 'Call list', values: defaultTemplateValues('Call list', 'Call them'), commandId: command() });
        expect(await previewCrmRuleTemplateApply(manager, template.id)).toMatchObject({ kind: 'CREATE', nameTaken: true });
        expect(await reasonOf(applyCrmRuleTemplate(manager, template.id, { version: 1, expectedApplicationId: null, commandId: command() }))).toEqual({
            status: 409,
            reason: 'CRM_AUTOMATION_RULE_NAME_TAKEN',
        });
        expect(await ruleValues(manual.id)).toEqual(before);
        expect(await latestAct(ALONE, template.id)).toBeNull();
    });

    it('refuses a secret, an e-mail address or a telephone number in a template, written or versioned', async () => {
        const org = orgCtx(ORG_X);
        // Built at run time, so no key-shaped literal sits in the repository.
        const awsKey = ['AKIA', 'Q'.repeat(16)].join('');
        const { template } = await createCrmRuleTemplate(org, { name: 'Clean', values: defaultTemplateValues('Clean', 'Call'), commandId: command() });
        const templatesBefore = await prisma.crmRuleTemplate.count({ where: { organizationId: orgId[ORG_X] } });
        const cases: Array<[string, string | null]> = [
            [`Use key ${awsKey}`, null],
            ['Write to maria.ivanova@example.bg', 'crm.template.email_address'],
            ['Ring +359 88 123 4567', 'crm.template.telephone_number'],
        ];
        for (const [taskTitle, ruleId] of cases) {
            for (const attempt of [
                () => createCrmRuleTemplate(org, { name: 'Dirty', values: { ...defaultTemplateValues('Dirty', 'Call'), taskTitle }, commandId: command() }),
                () => versionCrmRuleTemplate(org, template.id, { values: { ...defaultTemplateValues('Clean', 'Call'), taskTitle }, expectedVersion: 1, commandId: command() }),
            ]) {
                const r = await refusalOf(attempt());
                expect([taskTitle, r.status, r.details.reason]).toEqual([taskTitle, 400, 'CRM_RULE_TEMPLATE_SECRET']);
                const ids = r.details.ruleIds as string[];
                expect(ids.length).toBeGreaterThan(0);
                if (ruleId) expect(ids).toContain(ruleId);
            }
        }
        expect(await prisma.crmRuleTemplate.count({ where: { organizationId: orgId[ORG_X] } })).toBe(templatesBefore);
        expect((await getCrmRuleTemplate(org, template.id)).latestVersion).toBe(1);
    });

    it('refuses another workspace’s rule, act and pipeline by id', async () => {
        const manager = await as('manager');
        const twinBefore = await ruleValues(fixture.twinRule);
        const aloneNow = await ruleValues(fixture.aloneRule);
        const notFound = { status: 404, reason: 'CRM_AUTOMATION_RULE_NOT_FOUND' };
        expect(await reasonOf(getCrmAutomationRule(manager, fixture.twinRule))).toEqual(notFound);
        expect(await reasonOf(reviseCrmAutomationRule(manager, fixture.twinRule, { expectedRevision: twinBefore.revision, idleDays: 30 }))).toEqual(notFound);
        expect(await reasonOf(setCrmAutomationRuleStatus(manager, fixture.twinRule, 'PAUSED'))).toEqual(notFound);
        expect(await reasonOf(previewCrmAutomationRule(manager, { ruleId: fixture.twinRule }))).toEqual(notFound);
        const twinAct = (await latestAct(TWIN, fixture.templateId))!;
        expect(await reasonOf(rollbackCrmRuleTemplate(manager, fixture.templateId, { expectedApplicationId: twinAct.id, commandId: command() }))).toEqual({
            status: 409,
            reason: 'CRM_STALE_VERSION',
        });
        expect(await reasonOf(applyCrmRuleTemplate(manager, fixture.templateId, { version: 2, expectedApplicationId: twinAct.id, commandId: command() }))).toEqual({
            status: 409,
            reason: 'CRM_STALE_VERSION',
        });
        for (const attempt of [
            () => previewCrmAutomationRule(manager, { config: { pipelineId: fixture.twinPipelineId } }),
            () => createCrmAutomationRule(manager, { label: 'Foreign', taskTitle: 'Foreign', pipelineId: fixture.twinPipelineId }),
            () => reviseCrmAutomationRule(manager, fixture.aloneRule, { expectedRevision: aloneNow.revision, pipelineId: fixture.twinPipelineId }),
        ]) {
            expect(await reasonOf(attempt())).toEqual({ status: 404, reason: 'CRM_PIPELINE_NOT_FOUND' });
        }
        expect(await ruleValues(fixture.twinRule)).toEqual(twinBefore);
        expect(await ruleValues(fixture.aloneRule)).toEqual(aloneNow);
    });
});

// ─── Stale permissions ──────────────────────────────────────────────

describe('stale permissions', () => {
    it('stops a rule whose author lost the standing between the sweep and the dispatch', async () => {
        const seller = await as('seller');
        const audited = await idleDeal(seller, fixture.accountId, 'Service audit', fixture.serviceId);
        takeEvents();
        await sweepCrmAutomationRules(ALONE);
        const [queued] = idleEvents();
        expect(eventDeal(queued)).toBe(audited);
        await prisma.tenantMembership.updateMany({ where: { tenantId: ALONE, userId: staff.manager }, data: { role: Role.READER } });
        try {
            const demoted = await as('manager');
            for (const attempt of [
                () => listCrmAutomationRules(demoted),
                () => listCrmRuleTemplatesForWorkspace(demoted),
                () => applyCrmRuleTemplate(demoted, fixture.templateId, { version: 2, expectedApplicationId: null, commandId: command() }),
            ]) {
                expect(await reasonOf(attempt())).toEqual({ status: 403, reason: 'CRM_TEAM_MANAGE_REQUIRED' });
            }
            await runAutomationEventDispatch(queued);
            const forAudit = (await executionsOf(fixture.aloneRule)).filter(forDeal(audited));
            expect(forAudit.map((e) => e.status)).toEqual(['FAILED']);
            expect(forAudit[0].errorMessage).toMatch(/^AUTHOR_NOT_AUTHORISED/);
            expect(await firingsOf(fixture.aloneRule, audited)).toEqual([]);
            expect((await sweepCrmAutomationRules(ALONE)).rules.map((r) => [r.outcome, r.eventsEmitted])).toEqual([['AUTHOR_NOT_AUTHORISED', 0]]);
            expect(idleEvents()).toEqual([]);
            expect(eur((await getCrmSalesMetrics(demoted)).metrics.open_value.totals)).toBe('9450.00');
        } finally {
            await prisma.tenantMembership.updateMany({ where: { tenantId: ALONE, userId: staff.manager }, data: { role: Role.ADMIN } });
        }
        // Restored, the next sweep picks the period up again and follows it up once.
        await sweepCrmAutomationRules(ALONE);
        const [again] = idleEvents();
        expect(eventDeal(again)).toBe(audited);
        await runAutomationEventDispatch(again);
        expect(await firingsOf(fixture.aloneRule, audited)).toHaveLength(1);
        idleEvents();
    });
});

// ─── The recovery ───────────────────────────────────────────────────

describe('the recovery', () => {
    it('holds the brake, pauses rules, rebuilds totals from the history, marks a stale balance unavailable and keeps direct views working', async () => {
        const manager = await as('manager');
        const seller = await as('seller');
        const backlog = await idleDeal(seller, fixture.accountId, 'Service backlog', fixture.serviceId);
        takeEvents();
        await sweepCrmAutomationRules(ALONE);
        const [queued] = idleEvents();
        expect(eventDeal(queued)).toBe(backlog);

        mockAutomationActive = false;
        expect((await sweepCrmAutomationRules(ALONE)).rules.map((r) => [r.outcome, r.eventsEmitted])).toEqual([['BRAKE', 0]]);
        expect(idleEvents()).toEqual([]);
        await runAutomationEventDispatch(queued);
        expect((await executionsOf(fixture.aloneRule)).filter(forDeal(backlog)).map(summaryOf)).toEqual(['CRM rule skipped: BRAKE']);
        expect(await firingsOf(fixture.aloneRule, backlog)).toEqual([]);
        mockAutomationActive = true;

        const { rules } = await listCrmAutomationRules(manager);
        for (const r of rules.filter((r) => r.status === 'ENABLED')) await setCrmAutomationRuleStatus(manager, r.id, 'PAUSED');
        expect((await sweepCrmAutomationRules(ALONE)).rules).toEqual([]);

        // Derived totals rebuilt from the source events agree with the report.
        const report = (await getCrmSalesMetrics(seller, { pipelineId: fixture.pipeline.id })).metrics;
        const rebuilt = await rebuildFromHistory(fixture.pipeline.id, staff.seller);
        expect(rebuilt).toEqual({
            open: { count: report.open_value.count, sumMinor: report.open_value.totals[0].sumMinor },
            won: { count: report.closed_win_rate.won, sumMinor: report.closed_win_rate.wonTotals[0].sumMinor },
        });
        expect(rebuilt).toEqual({ open: { count: 3, sumMinor: '945000' }, won: { count: 2, sumMinor: '2050000' } });

        // A balance read more than a day ago is stale: the figure says so rather than show it.
        await recordCrmInvoiceBalanceCheck(manager, fixture.intentId, {
            unpaid: '4800',
            sourceTimestamp: new Date(Date.now() - 30 * 3_600_000).toISOString(),
            commandId: command(),
        });
        expect((await getCrmSalesMetrics(manager)).metrics.outstanding_invoices).toMatchObject({ state: 'UNAVAILABLE', reason: 'BALANCE_STALE', issued: 1 });
        // A seller is told the reading is old, and still no amount of it.
        expect((await getCrmSalesMetrics(seller)).metrics.outstanding_invoices).toMatchObject({
            reason: 'BALANCE_STALE', amounts: 'FINANCE_ONLY', outstanding: null, settled: null, stale: { count: 1 }, unpaid: 0, partlyPaid: 0, paid: 0,
        });
        await recordCrmInvoiceBalanceCheck(manager, fixture.intentId, { unpaid: '4800', sourceTimestamp: new Date().toISOString(), commandId: command() });
        const fresh = (await getCrmSalesMetrics(manager)).metrics.outstanding_invoices;
        expect(fresh).toMatchObject({ state: 'AVAILABLE', issued: 1 });
        expect(eur(fresh.outstanding!)).toBe('4800.00');

        // Direct account, deal and task views keep working.
        expect((await getCrmAccount(seller, fixture.accountId)).name).toBe('Пример Трейд ООД');
        expect((await getCrmDeal(seller, fixture.challengeDealId)).deal.title).toBe('Service contract');
        expect((await listCrmTasks(seller, { dealId: fixture.challengeDealId })).items.map((t) => t.id)).toContain(fixture.followUpTaskId);
        expect(await getCrmTask(seller, fixture.followUpTaskId)).toMatchObject({ id: fixture.followUpTaskId, status: 'TO_DO' });
    });
});

// ─── The boundaries ─────────────────────────────────────────────────

/** Every P11 route-method on disk, read from the route files' own exports. */
function p11RoutesOnDisk(): string[] {
    const root = 'src/app/api/t/[tenantSlug]/';
    const found: string[] = [];
    for (const f of repoRelativeFiles()) {
        if (!f.startsWith(root) || !f.endsWith('/route.ts')) continue;
        const template = f.slice(root.length, -'/route.ts'.length);
        if (!P11_API.test(template)) continue;
        const src = fs.readFileSync(path.join(REPO_ROOT, f), 'utf8');
        for (const m of src.matchAll(/^export const (GET|POST|PUT|PATCH|DELETE)\b/gm)) found.push(`${m[1]} ${template}`);
    }
    return found.sort();
}

describe('the boundaries', () => {
    it('declares every P11 route in the manifest and refuses each to every legacy profile in the baseline', () => {
        const walked = p11Routes({ ruleId: 'r', templateId: 't', metricId: 'm' });
        expect(p11RoutesOnDisk()).toEqual(walked.map((r) => `${r.method} ${r.template}`).sort());
        expect([...new Set(walked.map((r) => r.template))].sort()).toEqual(
            [...CRM_MANIFEST.apis, ...CRM_MANIFEST.adminApis].filter((t) => P11_API.test(t)).sort(),
        );
        for (const p of P11_PAGES) {
            expect([...CRM_MANIFEST.pages, ...CRM_MANIFEST.adminPages]).toContain(p);
        }

        const rows = fs
            .readFileSync(path.join(REPO_ROOT, 'docs/inflect-business/legacy-access-baseline.tsv'), 'utf8')
            .split('\n')
            .filter((l) => l && !l.startsWith('#'))
            .map((l) => l.split('\t'));
        const row = (kind: string, name: string, method: string) => rows.find((r) => r[0] === kind && r[1] === name && r[2] === method);
        for (const r of walked) expect(row('api', r.template, r.method)?.slice(3)).toEqual(['REFUSE', 'REFUSE', 'REFUSE']);
        for (const p of P11_PAGES) expect(row('page', p, '-')?.slice(3)).toEqual(['REFUSE', 'REFUSE', 'REFUSE']);
        for (const p of CRM_MANIFEST.orgPages ?? []) expect(row('org-page', p, '-')?.slice(3)).toEqual(['N/A', 'REFUSE', 'REFUSE']);
        const orgApiRows = rows.filter((r) => r[0] === 'org-api' && (CRM_MANIFEST.orgApis ?? []).includes(r[1]));
        expect(orgApiRows.length).toBe(5);
        for (const r of orgApiRows) expect(r.slice(3)).toEqual(['N/A', 'REFUSE', 'REFUSE']);
    });

    it('adds no second app, reads no other module, grants nothing, calls out nowhere and makes no video', () => {
        const files = repoRelativeFiles();
        expect(files.filter((f) => /(^|\/)next\.config\.(js|mjs|ts|cjs)$/.test(f))).toEqual(['next.config.js']);
        const P11 = /^src\/(.*crm.*(sales-metric|automation|rule-template|reports|agent-)|app\/org\/\[orgSlug\]\/\(app\)\/crm\/|.*agent-builder|lib\/modules\/agent-(templates|proposals)\.ts)/i;
        const scanned = files.filter((f) => P11.test(f) && /\.(ts|tsx)$/.test(f));
        expect(scanned.length).toBeGreaterThan(40);
        const findings: string[] = [];
        for (const f of scanned) {
            const src = fs.readFileSync(path.join(REPO_ROOT, f), 'utf8');
            const browserSide = src.includes("'use client'") || (/^src\/app\//.test(f) && !/^src\/app\/api\//.test(f)) || /-ui\.ts$/.test(f);
            if (/from '@\/[^']*\berp\b/i.test(src)) findings.push(`erp ${f}`);
            if (/(organizationModuleGrant|tenantModuleOptOut)\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\b/.test(src)) findings.push(`grant ${f}`);
            if (!browserSide && /\bfetch\(/.test(src)) findings.push(`fetch ${f}`);
            if (/https?:\/\/[a-z0-9.-]+/i.test(src)) findings.push(`url ${f}`);
            if (/\b(video|youtube|vimeo|ffmpeg|webrtc)\b/i.test(src)) findings.push(`video ${f}`);
        }
        expect(findings).toEqual([]);
    });

    it('joins CRM’s agent tools, templates and actions to the one engine only where CRM is held', () => {
        expect(moduleReadToolsFor([]).map((t) => t.name)).toEqual([]);
        expect(builderToolsFor([])).toEqual([]);
        expect(agentTemplatesFor([])).toEqual([]);
        const tools = moduleReadToolsFor(['CRM']).map((t) => t.name);
        for (const name of ['crm_get_sales_metrics', 'crm_list_sales_metric_records', 'crm_list_deals']) expect(tools).toContain(name);
        const builder = builderToolsFor(['CRM']);
        expect(builder.length).toBeGreaterThan(0);
        for (const t of builder) expect(t.module).toBe('CRM');
        expect(agentTemplatesFor(['CRM']).length).toBeGreaterThan(0);
        for (const a of moduleProposalActions()) expect(a.module).toBeTruthy();
    });
});

// ─── A workspace without CRM ────────────────────────────────────────

describe('CRM not held', () => {
    it('refuses every P11 route, search and export to a key of a workspace without CRM', async () => {
        const statuses: string[] = [];
        for (const r of p11Routes({ ruleId: fixture.aloneRule, templateId: fixture.templateId, metricId: 'open_value' })) {
            const res = await call(r.handler, r.method, `/api/t/${LEGACY}/${r.path}`, { tenantSlug: LEGACY, ...r.params }, { key: key[LEGACY], body: r.body });
            statuses.push(`${res.status} ${r.method} ${r.template}`);
        }
        const search = await call(searchRoute.GET, 'GET', `/api/t/${LEGACY}/crm/search?q=Albatross`, { tenantSlug: LEGACY }, { key: key[LEGACY] });
        statuses.push(`${search.status} GET crm/search`);
        expect(statuses.filter((s) => !s.startsWith('404 '))).toEqual([]);
    });

    it('refuses the organization’s templates to an organization that does not hold CRM', async () => {
        const org = orgCtx(ORG_L);
        const missing = 'cmissingmissingmissing00';
        const refusals = [
            await reasonOf(listCrmRuleTemplates(org)),
            await reasonOf(createCrmRuleTemplate(org, { name: 'Not held', values: TV1, commandId: command() })),
            await reasonOf(getCrmRuleTemplate(org, missing)),
            await reasonOf(setCrmRuleTemplateStatus(org, missing, 'RETIRED')),
            await reasonOf(versionCrmRuleTemplate(org, missing, { values: TV1, expectedVersion: 1, commandId: command() })),
        ];
        expect(refusals).toEqual(Array(5).fill({ status: 404, reason: 'MODULE_NOT_HELD' }));
        expect(await prisma.crmRuleTemplate.count({ where: { organizationId: orgId[ORG_L] } })).toBe(0);
    });

    it('refuses every P11 usecase to its member, and to a context forged to name it', async () => {
        const member = await ctxOf(LEGACY, ownerOf[LEGACY]);
        const forged: RequestContext = { ...(await as('owner')), tenantId: LEGACY, tenantSlug: LEGACY, userId: ownerOf[LEGACY] };
        const missing = 'cmissingmissingmissing00';
        for (const c of [member, forged]) {
            const refusals = [
                await reasonOf(getCrmSalesMetrics(c, {})),
                await reasonOf(listCrmSalesMetricRecords(c, 'open_value', {})),
                await reasonOf(exportCrmSalesMetricRecords(c, 'open_value', {}, { locale: 'en' })),
                await reasonOf(listCrmAutomationRules(c)),
                await reasonOf(getCrmAutomationRule(c, fixture.aloneRule)),
                await reasonOf(createCrmAutomationRule(c, { label: 'Not held', taskTitle: 'Nothing' })),
                await reasonOf(reviseCrmAutomationRule(c, fixture.aloneRule, { expectedRevision: 1, idleDays: 8 })),
                await reasonOf(setCrmAutomationRuleStatus(c, fixture.aloneRule, 'PAUSED')),
                await reasonOf(previewCrmAutomationRule(c, { config: {} })),
                await reasonOf(listCrmRuleTemplatesForWorkspace(c)),
                await reasonOf(listCrmRuleTemplateApplications(c, fixture.templateId)),
                await reasonOf(previewCrmRuleTemplateApply(c, fixture.templateId, 1)),
                await reasonOf(applyCrmRuleTemplate(c, fixture.templateId, { version: 1, expectedApplicationId: null, commandId: command() })),
                await reasonOf(previewCrmRuleTemplateRollback(c, fixture.templateId)),
                await reasonOf(rollbackCrmRuleTemplate(c, fixture.templateId, { expectedApplicationId: missing, commandId: command() })),
                await reasonOf(searchCrm(c, 'Albatross', {})),
            ];
            expect(refusals).toEqual(Array(16).fill({ status: 404, reason: MODULE_NOT_GRANTED }));
        }
        const inLegacy = { where: { tenantId: LEGACY } };
        expect([
            await prisma.crmAutomationRuleRevision.count(inLegacy),
            await prisma.crmAutomationRun.count(inLegacy),
            await prisma.crmAutomationFiring.count(inLegacy),
            await prisma.crmRuleTemplateApplication.count(inLegacy),
            await prisma.automationRule.count(inLegacy),
        ]).toEqual([0, 0, 0, 0, 0]);
    });

    it('pauses CRM’s sweep for a workspace without CRM and sweeps nothing there', async () => {
        expect(await readModuleJobAdmission('CRM', { tenantId: LEGACY })).toMatchObject({ admitted: false, reason: 'MODULE_NOT_HELD' });
        expect(await executorRegistry.execute('crm-automation-sweep', { tenantId: LEGACY })).toMatchObject({
            success: true,
            pausedFor: { module: 'CRM', reason: 'MODULE_NOT_HELD' },
        });
        expect((await sweepCrmAutomationRules(LEGACY)).rules).toEqual([]);
        expect(idleEvents()).toEqual([]);
        expect(MODULE_POLICY_REVISION).toBeGreaterThan(0);
    });
});

// ─── A workspace holding CRM alone ──────────────────────────────────

/**
 * What a key holding every scope gets from each P11 route in a workspace
 * holding CRM alone: [status, reason]. The reports answer it; the rules and
 * the templates are a person's to manage, so every one of them refuses a key
 * with the reason it gives (and an AUTHZ_DENIED row), whatever the scopes.
 */
const NEEDS_A_PERSON: [number, string] = [403, 'CRM_AUTOMATION_NEEDS_A_PERSON'];
const EXPECTED_KEY_WALK: Record<string, [number, string | undefined]> = {
    'GET admin/crm/automation-rules': NEEDS_A_PERSON,
    'GET admin/crm/automation-rules/[ruleId]': NEEDS_A_PERSON,
    'GET admin/crm/rule-templates': NEEDS_A_PERSON,
    'GET admin/crm/rule-templates/[templateId]/applications': NEEDS_A_PERSON,
    'GET admin/crm/rule-templates/[templateId]/apply': NEEDS_A_PERSON,
    'GET admin/crm/rule-templates/[templateId]/rollback': NEEDS_A_PERSON,
    'PATCH admin/crm/automation-rules/[ruleId]': NEEDS_A_PERSON,
    'POST admin/crm/automation-rules': NEEDS_A_PERSON,
    'POST admin/crm/automation-rules/preview': NEEDS_A_PERSON,
    'POST admin/crm/rule-templates/[templateId]/apply': NEEDS_A_PERSON,
    'POST admin/crm/rule-templates/[templateId]/rollback': NEEDS_A_PERSON,
    'PUT admin/crm/automation-rules/[ruleId]/status': NEEDS_A_PERSON,
    'GET crm/reports/metrics': [200, undefined],
    'GET crm/reports/metrics/[metricId]/records': [200, undefined],
    'GET crm/reports/metrics/[metricId]/export': [200, undefined],
};

describe('CRM alone', () => {
    it('serves CRM with GRC, Audit and ERP off', async () => {
        const status = async (handler: unknown, t: string, p: string) =>
            (await call(handler, 'GET', `/api/t/${t}/${p}`, { tenantSlug: t }, { key: key[t] })).status;
        expect({
            alone: [await status(controlsRoute.GET, ALONE, 'controls'), await status(auditsRoute.GET, ALONE, 'audits')],
            legacy: [await status(controlsRoute.GET, LEGACY, 'controls'), await status(auditsRoute.GET, LEGACY, 'audits')],
        }).toEqual({ alone: [404, 404], legacy: [200, 200] });
        expect(await readModuleJobAdmission('ERP', { tenantId: ALONE })).toMatchObject({ admitted: false });
        expect(await readModuleJobAdmission('CRM', { tenantId: ALONE })).toMatchObject({ admitted: true });
    });

    it('answers a key on every P11 route as pinned', async () => {
        const manager = await as('manager');
        fixture.walkRule = (await createCrmAutomationRule(manager, { label: 'Walk rule', taskTitle: 'Walk', pipelineId: fixture.zonesId })).id;
        const before = new Date();
        const walk: Record<string, [number, string | undefined]> = {};
        for (const r of p11Routes({ ruleId: fixture.walkRule, templateId: fixture.templateId, metricId: 'open_value' })) {
            const res = await call(r.handler, r.method, `/api/t/${ALONE}/${r.path}`, { tenantSlug: ALONE, ...r.params }, { key: key[ALONE], body: r.body });
            walk[`${r.method} ${r.template}`] = [res.status, res.status >= 400 ? await reasonFrom(res) : undefined];
        }
        expect(walk).toEqual(EXPECTED_KEY_WALK);
        const denials = await prisma.auditLog.findMany({
            where: { tenantId: ALONE, action: 'AUTHZ_DENIED', entity: 'AutomationRule', createdAt: { gte: before } },
            select: { detailsJson: true },
        });
        const refused = Object.values(EXPECTED_KEY_WALK).filter(([status]) => status === 403).length;
        expect(denials.map((d) => (d.detailsJson as { reason?: string }).reason)).toEqual(Array(refused).fill('CRM_AUTOMATION_NEEDS_A_PERSON'));
        expect(await ruleValues(fixture.walkRule)).toMatchObject({ status: 'DISABLED', revision: 1 });
    });
});
