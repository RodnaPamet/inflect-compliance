/**
 * P09.H — CRM: THE MARKETING CAMPAIGN REVIEW (Inflect Business), against the
 * real database with row-level security live, to the simulated mail sink.
 *
 * The review's exercise, end to end: ten frozen test addresses, two of them
 * suppressed and a third withdrawing after the freeze; a bounce reported,
 * replayed and read by two runs at once; CRM restored from a backup taken
 * before the withdrawal and the bounce, and the restored queue resumed. The
 * gate: exactly seven recipients remain eligible, the sink sees at most seven
 * unique sends, none to a stopped address and none twice, and the report
 * reconciles to the frozen ten.
 *
 * Around it: a cancellation racing two runs of one queued batch; the brake
 * pausing a campaign mid-send while its suppressions stay in force; a changed
 * draft losing its approval; a re-import that keeps every exclusion and can
 * only add a withdrawal; each workspace reading only its own rows; no video
 * SDK, route, job or secret anywhere in CRM; a workspace holding CRM alone
 * (GRC, Audit and ERP off); a workspace without CRM refusing every marketing
 * route, usecase, search, export and job; and the defect this review found:
 * an opt-out whose push to the sink was held back, paused or lost while a
 * workspace switched CRM off was never pushed again, so a later restore lost
 * it in CRM and the sink alike and the address was mailed. Dispatch now hands
 * the sink every opt-out not yet applied before each batch.
 */
import { randomUUID } from 'crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { NextRequest } from 'next/server';
import { PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { repoRelativeFiles, REPO_ROOT } from '../helpers/repo-files';
import { moduleOfPath } from '../helpers/module-boundaries';
import { codeOf } from '../helpers/source-blocks';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { readModuleJobAdmission } from '@/lib/server/module-grants.server';
import { MODULE_NOT_GRANTED, MODULE_POLICY_REVISION } from '@/lib/modules/gate';
import { CRM_MANIFEST } from '@/lib/modules/crm/manifest';
import type { RequestContext } from '@/app-layer/types';
import { crmEmailHash } from '@/app-layer/usecases/crm/records';
import { createCrmIntakeForm, publishCrmIntakeForm } from '@/app-layer/usecases/crm/intake-forms';
import { submitCrmIntake } from '@/app-layer/usecases/crm/intake-public';
import { readCrmConsentEligibility, recordCrmConsentWithdrawal } from '@/app-layer/usecases/crm/consent';
import { createCrmPerson } from '@/app-layer/usecases/crm/people';
import { searchCrm } from '@/app-layer/usecases/crm/search';
import { exportCrmImportRejects, getCrmImport, mapCrmImport, stageCrmImport } from '@/app-layer/usecases/crm/imports';
import { commitCrmImport, reverseCrmImport } from '@/app-layer/usecases/crm/import-commit';
import { downloadCrmInvoiceHandoff } from '@/app-layer/usecases/crm/invoice-handoffs';
import {
    addConsentedCrmListSubscriptions,
    addCrmListSubscriptions,
    createCrmMarketingList,
    getCrmMarketingList,
    listCrmListSubscriptions,
    listCrmMarketingLists,
    removeCrmListSubscription,
    updateCrmMarketingList,
} from '@/app-layer/usecases/crm/marketing-lists';
import { createCrmSegment, getCrmSegment, listCrmSegments, updateCrmSegment } from '@/app-layer/usecases/crm/marketing-segments';
import { checkCrmSuppression, liftCrmSuppression, listCrmSuppressions, recordCrmSuppression } from '@/app-layer/usecases/crm/marketing-suppressions';
import { createCrmCampaign, getCrmCampaign, listCrmCampaigns, updateCrmCampaign } from '@/app-layer/usecases/crm/marketing-campaigns';
import { readCrmCampaignAudience, readCrmListAudience } from '@/app-layer/usecases/crm/marketing-audience';
import { previewCrmCampaign, reviseCrmCampaign, sendCrmCampaignTest } from '@/app-layer/usecases/crm/campaign-revisions';
import { campaignHashOf, submitCampaignMessageToSinkInTx } from '@/app-layer/usecases/crm/marketing-sink';
import {
    decideCrmCampaign,
    freezeCrmCampaignAudience,
    getCrmCampaignDetail,
    listCrmCampaignRecipients,
} from '@/app-layer/usecases/crm/campaign-decisions';
import {
    campaignDeliveryKey,
    readCrmMarketingDispatchState,
    releaseCrmMarketingDispatchHold,
    runCrmCampaignDispatch,
    type CrmCampaignDispatchRun,
} from '@/app-layer/usecases/crm/campaign-dispatch';
import {
    deliveryEventFactId,
    getCrmCampaignDeliveryReport,
    ingestMarketingSinkEvents,
    reportMarketingSinkEvents,
} from '@/app-layer/usecases/crm/campaign-outcomes';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { dispatchModuleOutbox } from '@/app-layer/jobs/module-outbox-dispatch';
import { executorRegistry } from '@/app-layer/jobs/executor-registry';
import type { ModuleEventJobPayload } from '@/app-layer/automation/module-outbox';
import * as campaignAudienceRoute from '@/app/api/t/[tenantSlug]/crm/marketing/campaigns/[campaignId]/audience/route';
import * as campaignDecisionsRoute from '@/app/api/t/[tenantSlug]/crm/marketing/campaigns/[campaignId]/decisions/route';
import * as campaignDetailRoute from '@/app/api/t/[tenantSlug]/crm/marketing/campaigns/[campaignId]/detail/route';
import * as campaignFreezeRoute from '@/app/api/t/[tenantSlug]/crm/marketing/campaigns/[campaignId]/freeze/route';
import * as campaignPreviewRoute from '@/app/api/t/[tenantSlug]/crm/marketing/campaigns/[campaignId]/preview/route';
import * as campaignRecipientsRoute from '@/app/api/t/[tenantSlug]/crm/marketing/campaigns/[campaignId]/recipients/route';
import * as campaignReportRoute from '@/app/api/t/[tenantSlug]/crm/marketing/campaigns/[campaignId]/report/route';
import * as campaignRevisionsRoute from '@/app/api/t/[tenantSlug]/crm/marketing/campaigns/[campaignId]/revisions/route';
import * as campaignRoute from '@/app/api/t/[tenantSlug]/crm/marketing/campaigns/[campaignId]/route';
import * as campaignTestSendsRoute from '@/app/api/t/[tenantSlug]/crm/marketing/campaigns/[campaignId]/test-sends/route';
import * as campaignsRoute from '@/app/api/t/[tenantSlug]/crm/marketing/campaigns/route';
import * as holdReleaseRoute from '@/app/api/t/[tenantSlug]/crm/marketing/dispatch-hold/release/route';
import * as holdRoute from '@/app/api/t/[tenantSlug]/crm/marketing/dispatch-hold/route';
import * as listAudienceRoute from '@/app/api/t/[tenantSlug]/crm/marketing/lists/[listId]/audience/route';
import * as listRoute from '@/app/api/t/[tenantSlug]/crm/marketing/lists/[listId]/route';
import * as listSegmentsRoute from '@/app/api/t/[tenantSlug]/crm/marketing/lists/[listId]/segments/route';
import * as consentedRoute from '@/app/api/t/[tenantSlug]/crm/marketing/lists/[listId]/subscriptions/consented/route';
import * as subscriptionsRoute from '@/app/api/t/[tenantSlug]/crm/marketing/lists/[listId]/subscriptions/route';
import * as listsRoute from '@/app/api/t/[tenantSlug]/crm/marketing/lists/route';
import * as segmentRoute from '@/app/api/t/[tenantSlug]/crm/marketing/segments/[segmentId]/route';
import * as subscriptionRemoveRoute from '@/app/api/t/[tenantSlug]/crm/marketing/subscriptions/[subscriptionId]/remove/route';
import * as suppressionLiftRoute from '@/app/api/t/[tenantSlug]/crm/marketing/suppressions/[suppressionId]/lift/route';
import * as suppressionCheckRoute from '@/app/api/t/[tenantSlug]/crm/marketing/suppressions/check/route';
import * as suppressionsRoute from '@/app/api/t/[tenantSlug]/crm/marketing/suppressions/route';
import * as searchRoute from '@/app/api/t/[tenantSlug]/crm/search/route';
import * as rejectsRoute from '@/app/api/t/[tenantSlug]/crm/imports/[importId]/rejects/route';
import * as handoffDownloadRoute from '@/app/api/t/[tenantSlug]/crm/finance/handoffs/[batchId]/download/route';
import * as controlsRoute from '@/app/api/t/[tenantSlug]/controls/route';
import * as auditsRoute from '@/app/api/t/[tenantSlug]/audits/route';

let mockDispatchActive = true;
jest.mock('@/lib/crm/campaign-brake', () => ({
    get CRM_CAMPAIGN_DISPATCH_ACTIVE() {
        return mockDispatchActive;
    },
}));

/** How many owed opt-out pushes dispatch hands the sink before a batch; the job keeps its own default. */
let mockOwedMax = 200;
jest.mock('@/app-layer/usecases/crm/marketing-optout-push', () => {
    const mocked = { ...jest.requireActual('@/app-layer/usecases/crm/marketing-optout-push') };
    // A getter, read when dispatch runs: a spread would copy the value once.
    Object.defineProperty(mocked, 'CRM_OWED_PUSH_RUN_MAX', {
        enumerable: true,
        get: () => mockOwedMax,
    });
    return mocked;
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(600_000);

/** Digits only, so no fixture name can spell a word another suite matches on. */
const SUITE = randomUUID().replace(/[^0-9]/g, '').slice(0, 8).padEnd(8, '0');
/** EXPLICIT mode, CRM granted, nothing else. */
const ORG_X = `cqcr-x-${SUITE}`;
/** Legacy mode, nothing granted. */
const ORG_L = `cqcr-l-${SUITE}`;
/** CRM and the Platform; GRC, Audit and ERP off (flagged for ERP too, so the refusal is the grant's). */
const ALONE = `cqcr-1-${SUITE}`;
/** A second workspace of that organization, which switches CRM off part way through a campaign and back on. */
const SWITCHED = `cqcr-2-${SUITE}`;
/** A legacy workspace flagged for CRM whose organization holds no grant. */
const LEGACY = `cqcr-3-${SUITE}`;
const TENANTS = [ALONE, SWITCHED, LEGACY];

const saved = { crm: process.env.MODULE_PREVIEW_CRM_TENANTS, erp: process.env.MODULE_PREVIEW_ERP_TENANTS };
const orgId: Record<string, string> = {};
type Staff = { owner: string; manager: string; seller: string };
/** Each workspace's people: the OWNER approves, the ADMIN prepares, starts and releases, the EDITOR sells. */
const staff: Record<string, Staff> = {};
/** Each workspace's API key, holding every scope (`*`). */
const key: Record<string, string> = {};

async function ctxOf(tenantId: string, userId: string, crm: Record<string, boolean> = {}): Promise<RequestContext> {
    const t = await resolveTenantContext({ tenantId }, userId);
    return makeRequestContext(t.role, {
        requestId: randomUUID(),
        userId,
        tenantId: t.tenant.id,
        tenantSlug: t.tenant.slug,
        role: t.role,
        membershipRole: t.membership.role,
        permissions: t.permissions,
        appPermissions: { ...t.appPermissions, crm: { ...t.appPermissions.crm, ...crm } },
        heldModules: t.heldModules,
    });
}

const owner = (t: string) => ctxOf(t, staff[t].owner);
const marketer = (t: string) => ctxOf(t, staff[t].manager);
/** The OWNER approves, here holding only the approval key, as a custom role would give it. */
const approver = (t: string) => ctxOf(t, staff[t].owner, { campaigns_manage: false });
const seller = (t: string) => ctxOf(t, staff[t].seller);

async function reasonOf(p: Promise<unknown>): Promise<{ status: number; reason: string | undefined }> {
    try {
        await p;
    } catch (err) {
        const e = err as { status?: number; details?: { reason?: string } };
        return { status: e.status ?? 0, reason: e.details?.reason };
    }
    throw new Error('expected a refusal');
}

let seq = 0;
const cmd = (label: string) => `${label}-${SUITE}-${++seq}`;
const purpose = () => `promo_${SUITE}_${++seq}`;
const address = (n: number) => `buyer${n}-${SUITE}@review.example.test`;
const hashOf = (n: number) => crmEmailHash(address(n))!;

const MESSAGE = {
    subjectBg: 'Новини за {{first_name|приятели}}',
    subjectEn: 'News for {{first_name|friends}}',
    bodyBg: 'Здравейте, {{full_name|приятели}}.\n\nОтписване: {{unsubscribe_link}}',
    bodyEn: 'Hello, {{full_name|friends}}.\n\nUnsubscribe: {{unsubscribe_link}}',
};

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

async function consentForm(t: string, purposeKey: string): Promise<{ publicId: string; purposeKey: string }> {
    const form = await createCrmIntakeForm(await owner(t), { title: `Абонамент ${SUITE} ${++seq}` });
    const published = await publishCrmIntakeForm(await owner(t), form.id, {
        expectedVersion: form.version,
        definition: {
            fields: [
                { field: 'personName', required: true },
                { field: 'email', required: true },
            ],
            consents: [{ key: purposeKey, channel: 'EMAIL', label: 'Send me offers by e-mail.' }],
            sourceCode: 'website-offers',
            assigneeUserIds: [staff[t].seller],
        } as never,
    });
    return { publicId: published.form.publicId, purposeKey };
}

async function grant(form: { publicId: string; purposeKey: string }, at: string): Promise<void> {
    expect(
        await submitCrmIntake(form.publicId, {
            submissionKey: `sub-${randomUUID()}`,
            formVersion: 1,
            fields: { personName: 'Купувач Тестов', email: at },
            consents: { [form.purposeKey]: true },
        }),
    ).toEqual({ status: 'RECEIVED' });
}

type Queued = { jobName: string; payload: ModuleEventJobPayload };

/** Publish one workspace's outbox, as the every-minute dispatcher does. */
async function publish(tenantId: string): Promise<Queued[]> {
    const queued: Queued[] = [];
    await dispatchModuleOutbox(
        { tenantId },
        {
            isConsumer: async (jobName: string) => executorRegistry.has(jobName),
            publish: async (jobName: string, payload: ModuleEventJobPayload) => {
                queued.push({ jobName, payload });
            },
        },
    );
    return queued;
}

/**
 * Publish the outbox and run what it holds, as the worker would: the
 * sink-event reads, then every opt-out push (those the reads asked for
 * included), then each campaign's dispatch batch.
 */
async function pump(tenantId: string, options: { batchSize?: number } = {}): Promise<CrmCampaignDispatchRun[]> {
    const queued = await publish(tenantId);
    for (const q of queued.filter((x) => x.jobName === 'crm-marketing-sink-events')) {
        expect(await executorRegistry.execute('crm-marketing-sink-events', q.payload)).toMatchObject({ success: true });
    }
    queued.push(...(await publish(tenantId)));
    for (const q of queued.filter((x) => x.jobName === 'crm-marketing-optout-push')) {
        expect(await executorRegistry.execute('crm-marketing-optout-push', q.payload)).toMatchObject({ success: true });
    }
    const runs: CrmCampaignDispatchRun[] = [];
    for (const q of queued.filter((x) => x.jobName === 'crm-campaign-dispatch')) {
        runs.push(await runCrmCampaignDispatch(q.payload, { batchSize: options.batchSize ?? 3 }));
    }
    return runs;
}

/** Pump until no campaign asks for another batch. */
async function drain(tenantId: string, options: { batchSize?: number } = {}): Promise<CrmCampaignDispatchRun[]> {
    const all: CrmCampaignDispatchRun[] = [];
    for (let i = 0; i < 30; i += 1) {
        const runs = await pump(tenantId, options);
        all.push(...runs);
        if (runs.length === 0) return all;
    }
    throw new Error('dispatch never settled');
}

/** An approved campaign over `count` consented people numbered from `first`, `stopped` of them suppressed before the freeze. */
async function approvedCampaign(t: string, first: number, count: number, stopped: number[] = []) {
    const purposeKey = purpose();
    const form = await consentForm(t, purposeKey);
    const people: Array<{ id: string; n: number }> = [];
    for (let n = first; n < first + count; n += 1) {
        const p = await createCrmPerson(await seller(t), { fullName: `Купувач ${n}`, email: address(n), visibility: 'TEAM' });
        people.push({ id: p.id, n });
        await grant(form, address(n));
    }
    const list = await createCrmMarketingList(await marketer(t), { label: `Оферти ${SUITE} ${++seq}`, purposeKey, defaultLanguage: 'bg' });
    expect((await addConsentedCrmListSubscriptions(await marketer(t), list.id)).added).toBe(count);
    for (const n of stopped) await recordCrmSuppression(await marketer(t), { address: address(n), code: 'REQUESTED' });
    const c = await createCrmCampaign(await marketer(t), { label: `Кампания ${SUITE} ${++seq}`, listId: list.id });
    const r = await reviseCrmCampaign(await marketer(t), c.id, { ...MESSAGE, expectedVersion: c.version, commandId: cmd('rev') });
    const f = await freezeCrmCampaignAudience(await marketer(t), c.id, { expectedVersion: r.campaign.version, commandId: cmd('frz') });
    await sendCrmCampaignTest(await marketer(t), c.id, { language: 'bg', commandId: cmd('tst') });
    await sendCrmCampaignTest(await marketer(t), c.id, { language: 'en', commandId: cmd('tst') });
    const s = await decideCrmCampaign(await marketer(t), c.id, { kind: 'SUBMIT', expectedVersion: f.campaign.version, commandId: cmd('sub') });
    const a = await decideCrmCampaign(await approver(t), c.id, { kind: 'APPROVE', expectedVersion: s.campaign.version, commandId: cmd('apr') });
    // The sink hears of every grant and stop before anything is sent.
    await pump(t);
    return { purposeKey, listId: list.id, people, campaign: a.campaign, revisionId: r.revision.id };
}

const start = async (t: string, campaignId: string, expectedVersion: number) =>
    (await decideCrmCampaign(await marketer(t), campaignId, { kind: 'START', expectedVersion, commandId: cmd('go') })).campaign;

const versionOf = async (campaignId: string) => (await prisma.crmCampaign.findUniqueOrThrow({ where: { id: campaignId } })).version;
const statusOf = async (campaignId: string) => (await prisma.crmCampaign.findUniqueOrThrow({ where: { id: campaignId } })).status;

/** The campaign's messages the sink accepted for recipients (tests apart). */
const sunk = (t: string, campaignId: string) =>
    prisma.crmMarketingSinkMessage.findMany({ where: { tenantId: t, campaignId, testUserId: null }, orderBy: { acceptedAt: 'asc' } });

const deliveriesOf = (t: string, campaignId: string) =>
    prisma.crmCampaignDelivery.findMany({ where: { tenantId: t, campaignId }, orderBy: { claimedAt: 'asc' } });

/** The stops the sink itself holds for an address. */
const sinkStops = (t: string, contactHash: string) =>
    prisma.crmMarketingSinkEntry.findMany({ where: { tenantId: t, contactHash, kind: { in: ['SUPPRESSED', 'WITHDRAWN'] } } });

const recordOf = (t: string, providerEventId: string) =>
    prisma.crmCampaignDeliveryEvent.findFirstOrThrow({ where: { tenantId: t, providerEventId } });

/** Which of the numbered addresses a hash is. */
function numberOf(contactHash: string | null, among: number[]): number {
    const n = among.find((x) => hashOf(x) === contactHash);
    if (n === undefined) throw new Error('an address outside the fixture');
    return n;
}

/** Run raw SQL as the application role, inside one tenant, so the triggers and RLS both apply. */
async function asAppUser<T>(tenantId: string, fn: (tx: Parameters<Parameters<PrismaClient['$transaction']>[0]>[0]) => Promise<T>): Promise<T> {
    return prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL ROLE app_user`);
        await tx.$executeRawUnsafe(`SELECT set_config('app.tenant_id', $1, true)`, tenantId);
        await tx.$executeRawUnsafe(`SELECT set_config('app.held_modules', 'CRM', true)`);
        return fn(tx);
    });
}

// ─── A restore from an older backup, for CRM's tables only ───────────────

/** Tables whose rows written after the backup a restore takes away. The sink is the provider's: never restored. */
const RESTORED_TABLES = [
    'CrmCampaignDeliveryEvent',
    'CrmCampaignDelivery',
    'CrmConsentEvent',
    'CrmSuppression',
    'CrmCampaignDecision',
    'ModuleOutboxEvent',
    'CrmTimelineEvent',
] as const;

async function backup(tenantId: string) {
    const ids: Record<string, string[]> = {};
    for (const table of RESTORED_TABLES) {
        ids[table] = (await prisma.$queryRawUnsafe<Array<{ id: string }>>(`SELECT "id" FROM "${table}" WHERE "tenantId" = $1`, tenantId)).map((r) => r.id);
    }
    const state = await prisma.crmMarketingDispatchState.findFirstOrThrow({ where: { tenantId } });
    const outbox = await prisma.moduleOutboxEvent.findMany({
        where: { tenantId },
        select: { id: true, publishedAt: true, consumedAt: true, heldBackAt: true, heldBackCode: true },
    });
    const campaigns = await prisma.crmCampaign.findMany({ where: { tenantId }, select: { id: true, status: true, version: true } });
    return { ids, state, outbox, campaigns };
}

/** Put CRM's rows back as they stood at the backup, as restoring the database would; the triggers do not run. */
async function restore(tenantId: string, b: Awaited<ReturnType<typeof backup>>): Promise<void> {
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        for (const table of RESTORED_TABLES) {
            await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = $1 AND NOT ("id" = ANY($2::text[]))`, tenantId, b.ids[table]);
        }
        for (const o of b.outbox) {
            await tx.moduleOutboxEvent.updateMany({
                where: { id: o.id },
                data: { publishedAt: o.publishedAt, consumedAt: o.consumedAt, heldBackAt: o.heldBackAt, heldBackCode: o.heldBackCode },
            });
        }
        for (const c of b.campaigns) await tx.crmCampaign.updateMany({ where: { id: c.id }, data: { status: c.status, version: c.version } });
        await tx.crmMarketingDispatchState.updateMany({
            where: { tenantId },
            data: {
                feedCursor: b.state.feedCursor,
                lastSyncedAt: b.state.lastSyncedAt,
                holdCode: b.state.holdCode,
                heldAt: b.state.heldAt,
                releasedAt: b.state.releasedAt,
                releasedByUserId: b.state.releasedByUserId,
                version: b.state.version,
            },
        });
    });
}

/** What the review's gate leaves for the later checks. */
const gate = {
    campaignId: '',
    listId: '',
    purposeKey: '',
    revisionId: '',
    numbers: [] as number[],
    leaver: 0,
    bounced: 0,
    delivered: 0,
    segmentId: '',
};

/** Every table P09 added; each carries the workspace. */
const P09_TABLES = [
    'CrmMarketingList',
    'CrmListSubscription',
    'CrmSegment',
    'CrmSuppression',
    'CrmCampaign',
    'CrmCampaignRevision',
    'CrmCampaignDecision',
    'CrmCampaignRecipient',
    'CrmCampaignTestSend',
    'CrmCampaignDelivery',
    'CrmCampaignDeliveryEvent',
    'CrmMarketingSinkMessage',
    'CrmMarketingSinkEntry',
    'CrmMarketingSinkAccount',
    'CrmMarketingSinkEvent',
    'CrmMarketingDispatchState',
] as const;

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    process.env.MODULE_PREVIEW_ERP_TENANTS = TENANTS.join(',');
    orgId[ORG_X] = (await prisma.organization.create({ data: { name: ORG_X, slug: ORG_X, modulePolicy: 'EXPLICIT' } })).id;
    orgId[ORG_L] = (await prisma.organization.create({ data: { name: ORG_L, slug: ORG_L } })).id;
    await prisma.organizationModuleGrant.create({ data: { organizationId: orgId[ORG_X], module: 'CRM' } });
    const orgOf: Record<string, string> = { [ALONE]: ORG_X, [SWITCHED]: ORG_X, [LEGACY]: ORG_L };
    for (const t of TENANTS) {
        await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId[orgOf[t]] } });
        const people: Record<string, string> = {};
        for (const k of ['owner', 'manager', 'seller'] as const) {
            const email = `${t}-${k}@example.test`;
            people[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CQCR ${k}` } })).id;
        }
        staff[t] = people as Staff;
        await prisma.tenantMembership.createMany({
            data: [
                { tenantId: t, userId: staff[t].owner, role: Role.OWNER },
                { tenantId: t, userId: staff[t].manager, role: Role.ADMIN },
                { tenantId: t, userId: staff[t].seller, role: Role.EDITOR },
            ],
        });
        const { plaintext, keyHash, keyPrefix } = generateApiKey();
        await prisma.tenantApiKey.create({ data: { tenantId: t, name: `cqcr-${SUITE}`, keyPrefix, keyHash, scopes: ['*'], createdById: staff[t].owner } });
        key[t] = plaintext;
    }
});

afterEach(() => {
    mockDispatchActive = true;
    mockOwedMax = 200;
});

afterAll(async () => {
    for (const [name, value] of [
        ['MODULE_PREVIEW_CRM_TENANTS', saved.crm],
        ['MODULE_PREVIEW_ERP_TENANTS', saved.erp],
    ] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.crmCampaignDeliveryEvent.deleteMany(inTenants);
    await prisma.crmMarketingSinkEvent.deleteMany(inTenants);
    await prisma.crmCampaignDelivery.deleteMany(inTenants);
    await prisma.crmMarketingSinkMessage.deleteMany(inTenants);
    await prisma.crmMarketingSinkEntry.deleteMany(inTenants);
    await prisma.crmMarketingSinkAccount.deleteMany(inTenants);
    await prisma.crmMarketingDispatchState.deleteMany(inTenants);
    await prisma.moduleOutboxEvent.deleteMany(inTenants);
    await prisma.crmCampaignTestSend.deleteMany(inTenants);
    await prisma.crmCampaignRecipient.deleteMany(inTenants);
    await prisma.crmCampaignDecision.deleteMany(inTenants);
    await prisma.crmCampaignRevision.deleteMany(inTenants);
    await prisma.crmCampaign.deleteMany(inTenants);
    await prisma.crmSegment.deleteMany(inTenants);
    await prisma.crmListSubscription.deleteMany(inTenants);
    await prisma.crmMarketingList.deleteMany(inTenants);
    await prisma.crmSuppression.deleteMany({ where: { tenantId: { in: TENANTS }, liftsId: { not: null } } });
    await prisma.crmSuppression.deleteMany(inTenants);
    await prisma.crmImportJournalEntry.deleteMany(inTenants);
    await prisma.crmImportAlias.deleteMany(inTenants);
    await prisma.crmImportRow.deleteMany(inTenants);
    await prisma.crmImportBatch.deleteMany(inTenants);
    await prisma.crmConsentEvent.deleteMany(inTenants);
    await prisma.crmIntakeSubmission.deleteMany(inTenants);
    await prisma.crmIntakeFormVersion.deleteMany(inTenants);
    await prisma.crmIntakeForm.deleteMany(inTenants);
    await prisma.crmTimelineEvent.deleteMany(inTenants);
    await prisma.crmLead.deleteMany(inTenants);
    await prisma.crmAccountPerson.deleteMany(inTenants);
    await prisma.crmIdentifier.deleteMany(inTenants);
    await prisma.crmPerson.deleteMany(inTenants);
    await prisma.crmAccount.deleteMany(inTenants);
    await prisma.tenantApiKey.deleteMany(inTenants);
    await prisma.tenantModuleOptOut.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    const userIds = Object.values(staff).flatMap((s) => [s.owner, s.manager, s.seller]);
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

describe('the review’s gate', () => {
    it('ten frozen, two suppressed and one withdrawing: seven sends at most, none stopped and none twice, through a bounce, its replay and a restore, and a report that reconciles to the ten', async () => {
        const ctx = await marketer(ALONE);
        expect(ctx.heldModules).toEqual(['CRM']);
        const { purposeKey, listId, people, campaign, revisionId } = await approvedCampaign(ALONE, 1, 10, [1, 2]);
        const numbers = people.map((p) => p.n);
        const recipientsAtFreeze = await prisma.crmCampaignRecipient.findMany({
            where: { tenantId: ALONE, campaignId: campaign.id },
            orderBy: { position: 'asc' },
            select: { id: true, personId: true, contactHash: true, decision: true, position: true },
        });
        expect(recipientsAtFreeze).toHaveLength(10);
        expect(recipientsAtFreeze.filter((r) => r.decision === 'SUPPRESSED').map((r) => numberOf(r.contactHash, numbers)).sort()).toEqual([1, 2]);
        const eligible = recipientsAtFreeze.filter((r) => r.decision === 'ELIGIBLE');
        expect(eligible).toHaveLength(8);
        // The last eligible recipient withdraws after the freeze, before dispatch reaches them.
        const leaver = numberOf(eligible[eligible.length - 1].contactHash, numbers);

        await start(ALONE, campaign.id, campaign.version);
        expect(await pump(ALONE)).toEqual([expect.objectContaining({ outcome: 'BATCH_SENT', accepted: 3, refused: 0, skipped: 0, more: true })]);
        const firstBatch = await sunk(ALONE, campaign.id);
        expect(firstBatch).toHaveLength(3);
        const bounced = numberOf(firstBatch[0].contactHash, numbers);
        const delivered = numberOf(firstBatch[1].contactHash, numbers);

        // The backup: CRM as it stood before the withdrawal and the bounce.
        const before = await backup(ALONE);

        await recordCrmConsentWithdrawal(await seller(ALONE), { channel: 'EMAIL', value: address(leaver), purposeKey, code: 'UNSUBSCRIBED' });
        // Seven remain eligible: ten frozen, two suppressed, one withdrawn.
        const audience = await readCrmListAudience(ctx, listId, {});
        expect(audience).toMatchObject({ candidates: 10, eligible: 7 });
        expect(audience.excluded.filter((e) => e.count > 0)).toEqual([
            { reason: 'SUPPRESSED', count: 2 },
            { reason: 'WITHDRAWN_FOR_PURPOSE', count: 1 },
        ]);

        // The sink reports a hard bounce and a delivery; two runs read them at once, and each is recorded once.
        const ids = await reportMarketingSinkEvents(ctx, [
            { sinkMessageId: firstBatch[0].id, kind: 'HARD_BOUNCE', occurredAt: new Date() },
            { sinkMessageId: firstBatch[1].id, kind: 'DELIVERED', occurredAt: new Date() },
        ]);
        const both = await Promise.all([ingestMarketingSinkEvents(await marketer(ALONE)), ingestMarketingSinkEvents(await marketer(ALONE))]);
        expect(both[0].recorded + both[1].recorded).toBe(2);
        // The bounce, replayed, stops nobody twice.
        const [replay] = await reportMarketingSinkEvents(ctx, [{ sinkMessageId: firstBatch[0].id, kind: 'HARD_BOUNCE', occurredAt: new Date() }]);
        expect((await ingestMarketingSinkEvents(ctx)).effects.ALREADY_STOPPED).toBe(1);
        const stops = await prisma.crmSuppression.findMany({ where: { tenantId: ALONE, contactHash: hashOf(bounced) } });
        expect(stops).toEqual([
            expect.objectContaining({ id: deliveryEventFactId(ALONE, ids[0]), kind: 'SUPPRESSED', source: 'DELIVERY_EVENT', suppressionCode: 'HARD_BOUNCE' }),
        ]);

        // The next batch goes out; the sink now holds the withdrawal and the bounce's stop itself.
        expect(await pump(ALONE)).toEqual([expect.objectContaining({ outcome: 'BATCH_SENT', accepted: 3, more: true })]);
        expect(await sunk(ALONE, campaign.id)).toHaveLength(6);
        expect((await sinkStops(ALONE, hashOf(leaver))).map((e) => e.kind)).toEqual(['WITHDRAWN']);
        expect((await sinkStops(ALONE, hashOf(bounced))).map((e) => e.kind)).toEqual(['SUPPRESSED']);

        // CRM is restored from the backup; the sink, the provider's own, is not.
        await restore(ALONE, before);
        expect(await prisma.crmSuppression.count({ where: { tenantId: ALONE, contactHash: hashOf(bounced) } })).toBe(0);
        expect(await prisma.crmConsentEvent.count({ where: { tenantId: ALONE, contactHash: hashOf(leaver), kind: 'WITHDRAWN' } })).toBe(0);
        expect(await prisma.crmCampaignDeliveryEvent.count({ where: { tenantId: ALONE, campaignId: campaign.id } })).toBe(0);
        expect(await deliveriesOf(ALONE, campaign.id)).toHaveLength(3);
        expect(await sunk(ALONE, campaign.id)).toHaveLength(6);
        // The sink refuses both stopped addresses whatever CRM now says.
        for (const [n, code] of [
            [leaver, 'WITHDRAWN_AT_PROVIDER'],
            [bounced, 'SUPPRESSED_AT_PROVIDER'],
        ] as const) {
            const asked = await runInTenantContext(ctx, (db) =>
                submitCampaignMessageToSinkInTx(db, ALONE, {
                    deliveryKey: `probe-${SUITE}-${n}`,
                    campaignId: campaign.id,
                    revisionId,
                    purposeKey,
                    language: 'bg',
                    contactHash: hashOf(n),
                    testUserId: null,
                    renderedHash: campaignHashOf('probe'),
                }),
            );
            expect(asked).toEqual({ kind: 'REFUSED', code });
        }

        // The restored queue resumes: CRM reads the sink back first, finds itself behind it, writes the stops back and holds.
        expect(await pump(ALONE)).toEqual([expect.objectContaining({ outcome: 'PAUSED', pauseCode: 'WORKSPACE_HELD', accepted: 0 })]);
        expect(await prisma.crmSuppression.findMany({ where: { tenantId: ALONE, contactHash: hashOf(bounced) } })).toEqual([
            expect.objectContaining({ id: deliveryEventFactId(ALONE, ids[0]), kind: 'SUPPRESSED', source: 'PROVIDER_RECORD' }),
        ]);
        expect(await prisma.crmConsentEvent.findMany({ where: { tenantId: ALONE, contactHash: hashOf(leaver), kind: 'WITHDRAWN' } })).toEqual([
            expect.objectContaining({ source: 'PROVIDER_RECORD', purposeKey }),
        ]);
        expect((await deliveriesOf(ALONE, campaign.id)).map((d) => [d.status, d.reconciled])).toEqual([
            ['ACCEPTED', false],
            ['ACCEPTED', false],
            ['ACCEPTED', false],
            ['ACCEPTED', true],
            ['ACCEPTED', true],
            ['ACCEPTED', true],
        ]);
        const held = await readCrmMarketingDispatchState(ctx);
        expect(held).toMatchObject({ held: true, holdCode: 'RESTORE_SUSPECTED' });
        expect(
            await reasonOf(decideCrmCampaign(ctx, campaign.id, { kind: 'RESUME', expectedVersion: await versionOf(campaign.id), commandId: cmd('res') })),
        ).toEqual({ status: 409, reason: 'CRM_MARKETING_DISPATCH_HELD' });

        // A person releases the hold and resumes; the queue finishes without resending anything.
        // The release names the version as the person reads it now: each read-back moves it.
        const latest = await readCrmMarketingDispatchState(ctx);
        expect(latest).toMatchObject({ held: true, holdCode: 'RESTORE_SUSPECTED', heldAt: held.heldAt });
        await releaseCrmMarketingDispatchHold(ctx, { expectedVersion: latest.version! });
        await decideCrmCampaign(ctx, campaign.id, { kind: 'RESUME', expectedVersion: await versionOf(campaign.id), commandId: cmd('res') });
        const runs = await drain(ALONE);
        expect(runs[runs.length - 1]).toMatchObject({ outcome: 'COMPLETED' });
        // The events CRM forgot are recorded again: the bounce and its replay stop nobody twice.
        expect([(await recordOf(ALONE, ids[0])).effect, (await recordOf(ALONE, ids[1])).effect, (await recordOf(ALONE, replay)).effect]).toEqual([
            'ALREADY_STOPPED',
            'RECORDED',
            'ALREADY_STOPPED',
        ]);
        expect(await prisma.crmSuppression.count({ where: { tenantId: ALONE, contactHash: hashOf(bounced), kind: 'SUPPRESSED' } })).toBe(1);

        // THE GATE. At most seven unique sends, none to a stopped address, none twice.
        const sent = await sunk(ALONE, campaign.id);
        expect(sent).toHaveLength(7);
        expect(new Set(sent.map((m) => m.contactHash)).size).toBe(7);
        expect(new Set(sent.map((m) => m.deliveryKey)).size).toBe(7);
        const stopped = [hashOf(1), hashOf(2), hashOf(leaver)];
        expect(sent.filter((m) => stopped.includes(m.contactHash!))).toEqual([]);
        const settled = await deliveriesOf(ALONE, campaign.id);
        expect(settled).toHaveLength(8);
        expect(settled.filter((d) => d.status !== 'ACCEPTED').map((d) => [d.status, d.outcomeCode, d.contactHash])).toEqual([
            ['SKIPPED', 'WITHDRAWN_FOR_PURPOSE', hashOf(leaver)],
        ]);
        for (const d of settled) expect(d.deliveryKey).toBe(campaignDeliveryKey(ALONE, campaign.id, d.recipientId, revisionId));
        expect(sent.map((m) => m.deliveryKey).sort()).toEqual(
            settled
                .filter((d) => d.status === 'ACCEPTED')
                .map((d) => d.deliveryKey)
                .sort(),
        );

        // The report: every frozen recipient once, adding up to ten, aggregates only.
        const report = await getCrmCampaignDeliveryReport(ctx, campaign.id);
        expect(report.buckets).toEqual({ excluded: 2, queued: 0, sending: 0, awaitingResult: 5, delivered: 1, failed: 1, notSent: 1 });
        expect(Object.values(report.buckets).reduce((a, b) => a + b, 0)).toBe(10);
        expect(report).toMatchObject({ frozen: 10, eligible: 8, accepted: 7, reconciles: true });
        expect(JSON.stringify(report)).not.toMatch(/review\.example\.test|contactHash|personId|sinkMessageId/);
        expect((await getCrmCampaignDetail(ctx, campaign.id)).campaign.status).toBe('SENT');

        // The recipient decisions are kept as frozen, and a retried event, after the fact, sends nothing.
        const recipientsNow = await prisma.crmCampaignRecipient.findMany({
            where: { tenantId: ALONE, campaignId: campaign.id },
            orderBy: { position: 'asc' },
            select: { id: true, personId: true, contactHash: true, decision: true, position: true },
        });
        expect(recipientsNow).toEqual(recipientsAtFreeze);
        const last = await prisma.moduleOutboxEvent.findFirstOrThrow({
            where: { tenantId: ALONE, jobName: 'crm-campaign-dispatch', entityId: campaign.id },
            orderBy: { createdAt: 'desc' },
        });
        expect(
            await runCrmCampaignDispatch(
                { tenantId: ALONE, outboxEventId: last.id, entityType: last.entityType, entityId: last.entityId, policyRevision: last.policyRevision },
                { batchSize: 10 },
            ),
        ).toMatchObject({ outcome: 'ALREADY_CONSUMED', accepted: 0 });
        expect(await sunk(ALONE, campaign.id)).toHaveLength(7);

        Object.assign(gate, { campaignId: campaign.id, listId, purposeKey, revisionId, numbers, leaver, bounced, delivered });
    });
});

describe('the rollback, by its parts', () => {
    it('a cancellation racing two runs of one queued batch leaves every message the sink holds an accepted delivery, once', async () => {
        const c = await approvedCampaign(ALONE, 21, 6);
        const started = await start(ALONE, c.campaign.id, c.campaign.version);
        const queued = (await publish(ALONE)).filter((q) => q.jobName === 'crm-campaign-dispatch' && q.payload.entityId === c.campaign.id);
        expect(queued).toHaveLength(1);
        const ctx = await marketer(ALONE);
        // The queue delivers the job twice while a person cancels.
        const [cancel, ...runs] = await Promise.allSettled([
            decideCrmCampaign(ctx, c.campaign.id, { kind: 'CANCEL', expectedVersion: started.version, commandId: cmd('cnl'), code: 'OTHER' }),
            runCrmCampaignDispatch(queued[0].payload, { batchSize: 2 }),
            runCrmCampaignDispatch(queued[0].payload, { batchSize: 2 }),
        ]);
        expect(runs.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
        if (cancel.status === 'rejected') {
            // The batch moved the campaign first: the person cancels the version they now read.
            expect(await reasonOf(Promise.reject(cancel.reason))).toEqual({ status: 409, reason: 'CRM_STALE_VERSION' });
            await decideCrmCampaign(ctx, c.campaign.id, { kind: 'CANCEL', expectedVersion: await versionOf(c.campaign.id), commandId: cmd('cnl'), code: 'OTHER' });
        }
        expect(await statusOf(c.campaign.id)).toBe('CANCELLED');
        const after = await drain(ALONE);
        expect(after.every((r) => ['CANCELLED_SETTLED', 'ALREADY_CONSUMED'].includes(r.outcome))).toBe(true);
        const settled = await deliveriesOf(ALONE, c.campaign.id);
        expect(settled.filter((d) => d.status === 'SUBMITTING')).toEqual([]);
        expect(settled.filter((d) => d.status === 'SKIPPED').every((d) => d.outcomeCode === 'CAMPAIGN_CANCELLED')).toBe(true);
        const sent = await sunk(ALONE, c.campaign.id);
        expect(sent.length).toBeLessThanOrEqual(4);
        expect(new Set(sent.map((m) => m.deliveryKey)).size).toBe(sent.length);
        expect(new Set(sent.map((m) => m.contactHash)).size).toBe(sent.length);
        expect(sent.map((m) => m.deliveryKey).sort()).toEqual(
            settled
                .filter((d) => d.status === 'ACCEPTED')
                .map((d) => d.deliveryKey)
                .sort(),
        );
        expect(await drain(ALONE)).toEqual([]);
        expect(await sunk(ALONE, c.campaign.id)).toHaveLength(sent.length);
    });

    it('the brake pauses a campaign mid-send at once; its suppressions stay in force, its content stays locked, and resuming sends nobody twice', async () => {
        const c = await approvedCampaign(ALONE, 31, 4, [32]);
        await start(ALONE, c.campaign.id, c.campaign.version);
        expect(await pump(ALONE, { batchSize: 1 })).toEqual([expect.objectContaining({ outcome: 'BATCH_SENT', accepted: 1, more: true })]);
        const first = await sunk(ALONE, c.campaign.id);

        mockDispatchActive = false;
        expect(await pump(ALONE, { batchSize: 1 })).toEqual([expect.objectContaining({ outcome: 'PAUSED', pauseCode: 'DISPATCH_STOPPED', accepted: 0 })]);
        const ctx = await marketer(ALONE);
        expect(await checkCrmSuppression(ctx, { address: address(32) })).toMatchObject({ suppressed: true });
        expect(
            await reasonOf(decideCrmCampaign(ctx, c.campaign.id, { kind: 'RESUME', expectedVersion: await versionOf(c.campaign.id), commandId: cmd('res') })),
        ).toEqual({ status: 409, reason: 'CRM_CAMPAIGN_DISPATCH_STOPPED' });
        expect(
            await reasonOf(
                reviseCrmCampaign(ctx, c.campaign.id, {
                    ...MESSAGE,
                    bodyBg: `${MESSAGE.bodyBg}\n\nПоправка.`,
                    expectedVersion: await versionOf(c.campaign.id),
                    commandId: cmd('rev'),
                }),
            ),
        ).toEqual({ status: 409, reason: 'CRM_CAMPAIGN_CONTENT_LOCKED' });
        expect(await sunk(ALONE, c.campaign.id)).toHaveLength(1);

        mockDispatchActive = true;
        await decideCrmCampaign(ctx, c.campaign.id, { kind: 'RESUME', expectedVersion: await versionOf(c.campaign.id), commandId: cmd('res') });
        const runs = await drain(ALONE, { batchSize: 1 });
        expect(runs[runs.length - 1]).toMatchObject({ outcome: 'COMPLETED' });
        const sent = await sunk(ALONE, c.campaign.id);
        expect(sent).toHaveLength(3);
        expect(new Set(sent.map((m) => m.contactHash)).size).toBe(3);
        expect(new Set(sent.map((m) => m.deliveryKey)).size).toBe(3);
        expect(sent.filter((m) => m.contactHash === hashOf(32))).toEqual([]);
        expect(sent.filter((m) => m.deliveryKey === first[0].deliveryKey)).toHaveLength(1);
    });

    it('a changed draft loses its approval, and nothing starts until it is approved again', async () => {
        const c = await approvedCampaign(ALONE, 41, 2);
        expect(c.campaign.status).toBe('APPROVED');
        const ctx = await marketer(ALONE);
        const revised = await reviseCrmCampaign(ctx, c.campaign.id, {
            ...MESSAGE,
            bodyBg: `${MESSAGE.bodyBg}\n\nНова цена.`,
            expectedVersion: c.campaign.version,
            commandId: cmd('rev'),
        });
        expect(revised.unchanged).toBe(false);
        expect(revised.campaign).toMatchObject({ status: 'READY', approvedRevisionId: null });
        expect(await reasonOf(start(ALONE, c.campaign.id, revised.campaign.version))).toEqual({ status: 409, reason: 'CRM_CAMPAIGN_STEP_NOT_ALLOWED' });
        expect(await drain(ALONE)).toEqual([]);
        expect(await sunk(ALONE, c.campaign.id)).toEqual([]);
    });
});

/** Stage, map and commit a CSV of people, as the screens do after a person confirms the mapping. */
async function reimport(ctx: RequestContext, importKey: string, lines: string[], mapping: Record<string, number>) {
    const staged = await stageCrmImport(ctx, { importKey, kind: 'PEOPLE', sourceCode: 'legacy-export', bytes: new TextEncoder().encode(lines.join('\n') + '\n') });
    const mapped = await mapCrmImport(ctx, staged.batch.id, { expectedVersion: staged.batch.version, mapping: mapping as never });
    return mapped.batch;
}

describe('a re-import', () => {
    it('keeps every exclusion: it can add a withdrawal and never grant, lift or forget one', async () => {
        const ctx = await owner(ALONE);
        const { numbers, delivered, leaver, bounced, purposeKey, listId } = gate;
        const lines = ['име,имейл,отписан', ...numbers.map((n) => `Купувач ${n},${address(n)},${n === delivered ? 'да' : 'не'}`)];
        const batch = await reimport(ctx, `reimport-${SUITE}`, lines, { fullName: 0, email: 1, optOut: 2 });
        expect(batch.counts).toMatchObject({ toMatch: 10, toCreate: 0 });
        let done = await commitCrmImport(ctx, batch.id);
        let matched = done.matched;
        for (let i = 0; i < 10 && done.remaining > 0; i += 1) {
            done = await commitCrmImport(ctx, batch.id);
            matched += done.matched;
        }
        expect(matched).toBe(10);
        expect(done.batch.status).toBe('COMMITTED');

        // The import granted nothing, and wrote one withdrawal, from every purpose, for the one opted out.
        expect(await prisma.crmConsentEvent.count({ where: { tenantId: ALONE, source: 'IMPORT', kind: 'GRANTED' } })).toBe(0);
        const imported = await prisma.crmConsentEvent.findMany({ where: { tenantId: ALONE, source: 'IMPORT' } });
        expect(imported).toEqual([
            expect.objectContaining({ kind: 'WITHDRAWN', purposeKey: '*', withdrawalCode: 'IMPORTED_OPT_OUT', contactHash: hashOf(delivered) }),
        ]);
        // Every earlier stop stands, and the sink hears of the new one.
        for (const n of [1, 2, bounced]) expect(await checkCrmSuppression(ctx, { address: address(n) })).toMatchObject({ suppressed: true });
        expect(await readCrmConsentEligibility(ctx, { channel: 'EMAIL', value: address(leaver), purposeKey })).toMatchObject({ eligible: false });
        await pump(ALONE);
        expect(await prisma.crmMarketingSinkEntry.count({ where: { tenantId: ALONE, originFactId: imported[0].id, kind: 'WITHDRAWN' } })).toBe(1);

        // Five remain on the list now, and a campaign frozen over it decides exactly so.
        const audience = await readCrmListAudience(await marketer(ALONE), listId, {});
        expect(audience).toMatchObject({ candidates: 10, eligible: 5 });
        expect(audience.excluded.filter((e) => e.count > 0)).toEqual([
            { reason: 'SUPPRESSED', count: 3 },
            { reason: 'WITHDRAWN_FOR_PURPOSE', count: 1 },
            { reason: 'WITHDRAWN_FROM_EVERY_PURPOSE', count: 1 },
        ]);
        const m = await marketer(ALONE);
        const c = await createCrmCampaign(m, { label: `После внос ${SUITE}`, listId });
        const r = await reviseCrmCampaign(m, c.id, { ...MESSAGE, expectedVersion: c.version, commandId: cmd('rev') });
        await freezeCrmCampaignAudience(m, c.id, { expectedVersion: r.campaign.version, commandId: cmd('frz') });
        const decisions = await prisma.crmCampaignRecipient.groupBy({ by: ['decision'], where: { tenantId: ALONE, campaignId: c.id }, _count: true });
        expect(Object.fromEntries(decisions.map((d) => [d.decision, d._count]))).toEqual({
            ELIGIBLE: 5,
            SUPPRESSED: 3,
            WITHDRAWN_FOR_PURPOSE: 1,
            WITHDRAWN_FROM_EVERY_PURPOSE: 1,
        });

        // A column that reads as consent is refused: an import can only ever withdraw.
        const staged = await stageCrmImport(ctx, {
            importKey: `reimport-consent-${SUITE}`,
            kind: 'PEOPLE',
            sourceCode: 'legacy-export',
            bytes: new TextEncoder().encode(`name,email,marketing_consent\nКупувач 1,${address(1)},yes\n`),
        });
        expect(
            await reasonOf(mapCrmImport(ctx, staged.batch.id, { expectedVersion: staged.batch.version, mapping: { fullName: 0, email: 1, optOut: 2 } as never })),
        ).toEqual({ status: 400, reason: 'CRM_IMPORT_CONSENT_COLUMN' });

        // Reversing the import keeps its withdrawal.
        let reversed = await reverseCrmImport(ctx, batch.id, { expectedVersion: (await getCrmImport(ctx, batch.id)).version });
        for (let i = 0; i < 10 && reversed.batch.reversing; i += 1) {
            reversed = await reverseCrmImport(ctx, batch.id, { expectedVersion: (await getCrmImport(ctx, batch.id)).version });
        }
        expect(reversed.batch.status).toBe('REVERSED');
        expect(reversed.counts).toMatchObject({ keptSuppression: 1, pending: 0 });
        expect(await readCrmConsentEligibility(ctx, { channel: 'EMAIL', value: address(delivered), purposeKey })).toMatchObject({
            eligible: false,
            reason: 'WITHDRAWN_FROM_EVERY_PURPOSE',
        });
    });
});

describe('tenant boundaries', () => {
    it('each workspace reads, changes and dispatches only its own campaigns, lists, stops and sink', async () => {
        const seg = await createCrmSegment(await marketer(ALONE), gate.listId, { label: `Български ${SUITE}`, rules: { languages: ['bg'] } });
        gate.segmentId = seg.id;

        // Row-level security: as another workspace, even one claiming CRM, every P09 table shows none of ALONE's rows.
        const countAs = (as: string) =>
            asAppUser(as, async (tx) => {
                const out: Record<string, number> = {};
                for (const table of P09_TABLES) {
                    const rows = await tx.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM "${table}" WHERE "tenantId" = $1`, ALONE);
                    out[table] = rows[0].n;
                }
                return out;
            });
        const none = Object.fromEntries(P09_TABLES.map((t) => [t, 0]));
        expect(await countAs(SWITCHED)).toEqual(none);
        expect(await countAs(LEGACY)).toEqual(none);
        const own = await countAs(ALONE);
        expect(P09_TABLES.filter((t) => own[t] === 0)).toEqual([]);

        // Another workspace holding CRM finds none of ALONE's records, by any id.
        const other = await marketer(SWITCHED);
        const suppression = await prisma.crmSuppression.findFirstOrThrow({ where: { tenantId: ALONE, liftsId: null } });
        const refusals: Array<[string, () => Promise<unknown>]> = [
            ['getCampaign', () => getCrmCampaign(other, gate.campaignId)],
            ['getList', () => getCrmMarketingList(other, gate.listId)],
            ['getSegment', () => getCrmSegment(other, gate.segmentId)],
            ['report', () => getCrmCampaignDeliveryReport(other, gate.campaignId)],
            ['recipients', () => listCrmCampaignRecipients(other, gate.campaignId, {})],
            ['lift', () => liftCrmSuppression(other, suppression.id, { code: 'ENTERED_IN_ERROR' })],
            ['pause', () => decideCrmCampaign(other, gate.campaignId, { kind: 'PAUSE', expectedVersion: 1, commandId: cmd('pse') })],
        ];
        for (const [name, run] of refusals) expect({ name, ...(await reasonOf(run())) }).toMatchObject({ name, status: 404 });
        expect(await checkCrmSuppression(other, { address: address(1) })).toMatchObject({ suppressed: false });
        // ALONE's queued work, run as another workspace's, does nothing; and it cannot report on ALONE's messages.
        const event = await prisma.moduleOutboxEvent.findFirstOrThrow({ where: { tenantId: ALONE, jobName: 'crm-campaign-dispatch' } });
        expect(
            await runCrmCampaignDispatch({ tenantId: SWITCHED, outboxEventId: event.id, entityType: 'CrmCampaign', entityId: gate.campaignId, policyRevision: event.policyRevision }),
        ).toMatchObject({ outcome: 'ALREADY_CONSUMED', accepted: 0 });
        const message = await prisma.crmMarketingSinkMessage.findFirstOrThrow({ where: { tenantId: ALONE, campaignId: gate.campaignId } });
        await expect(reportMarketingSinkEvents(other, [{ sinkMessageId: message.id, kind: 'DELIVERED', occurredAt: new Date() }])).rejects.toThrow();
        expect(await prisma.crmMarketingSinkEvent.count({ where: { tenantId: SWITCHED } })).toBe(0);
    });

    it('every writer of a stop or a withdrawal tells the sink, and dispatch tells it again of any it has not heard', () => {
        const writes = /\.(crmSuppression|crmConsentEvent)\.(create|createMany|upsert)\(|INSERT INTO "(CrmSuppression|CrmConsentEvent)"/;
        const sources = repoRelativeFiles().filter((f) => f.startsWith('src/') && /\.tsx?$/.test(f));
        const code = (f: string) => codeOf(fs.readFileSync(path.join(REPO_ROOT, f), 'utf8'));
        const writers = sources.filter((f) => writes.test(code(f)));
        expect(writers).toEqual([
            'src/app-layer/usecases/crm/campaign-dispatch.ts',
            'src/app-layer/usecases/crm/campaign-outcomes.ts',
            'src/app-layer/usecases/crm/consent.ts',
            'src/app-layer/usecases/crm/import-commit.ts',
            'src/app-layer/usecases/crm/intake-public.ts',
            'src/app-layer/usecases/crm/marketing-suppressions.ts',
        ]);
        // Dispatch writes back only what the sink already holds; every other writer queues the push in its own transaction.
        expect(writers.filter((f) => !code(f).includes('appendOptOutPushInTx('))).toEqual(['src/app-layer/usecases/crm/campaign-dispatch.ts']);
        expect(code('src/app-layer/usecases/crm/campaign-dispatch.ts').includes('await pushOwedOptOuts(')).toBe(true);
    });
});

describe('no video', () => {
    it('CRM brings no video SDK, route, page, job, table, setting or secret', () => {
        const video = /video|видео|vimeo|youtube|wistia|livekit|agora|ffmpeg|\bmux\b|hls\.js|remotion/i;
        const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
        const deps = [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {}), ...Object.keys(pkg.optionalDependencies ?? {})];
        expect(deps.filter((d) => video.test(d))).toEqual([]);

        // Every CRM-owned file outside the tests, by path and by content, and every CRM migration.
        const files = repoRelativeFiles();
        const crm = files.filter((f) => !f.startsWith('tests/') && moduleOfPath(f) === 'CRM');
        expect(crm.length).toBeGreaterThan(300);
        expect(crm.filter((f) => video.test(f))).toEqual([]);
        expect(crm.filter((f) => video.test(fs.readFileSync(path.join(REPO_ROOT, f), 'utf8')))).toEqual([]);
        const migrations = files.filter((f) => /^prisma\/migrations\/[^/]*crm[^/]*\/migration\.sql$/.test(f));
        expect(migrations.length).toBeGreaterThan(10);
        expect(migrations.filter((f) => video.test(fs.readFileSync(path.join(REPO_ROOT, f), 'utf8')))).toEqual([]);

        // The module's own surface: pages, routes, the admin section and jobs.
        const surface = [...CRM_MANIFEST.pages, ...CRM_MANIFEST.apis, ...CRM_MANIFEST.adminPages, ...CRM_MANIFEST.adminApis, ...CRM_MANIFEST.jobs];
        expect(surface.filter((s) => video.test(s))).toEqual([]);
        expect(CRM_MANIFEST.jobs.filter((j) => j.startsWith('crm-marketing') || j === 'crm-campaign-dispatch')).toEqual([
            'crm-campaign-dispatch',
            'crm-marketing-optout-push',
            'crm-marketing-sink-events',
        ]);

        // No setting or secret names one: every environment variable, server and client.
        const keys = ['src/env.ts', 'src/env-client.ts'].flatMap((f) =>
            [...fs.readFileSync(path.join(REPO_ROOT, f), 'utf8').matchAll(/^\s+([A-Z][A-Z0-9_]{2,}):/gm)].map((m) => m[1]),
        );
        expect(keys.length).toBeGreaterThan(100);
        expect(keys.filter((k) => video.test(k))).toEqual([]);

        // Nor does any CRM word on screen, in either language.
        for (const locale of ['en', 'bg']) {
            const messages = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'messages', `${locale}.json`), 'utf8')) as { modules: { crm: unknown } };
            expect({ locale, video: video.test(JSON.stringify(messages.modules.crm)) }).toEqual({ locale, video: false });
        }
    });
});

/** Every marketing route and method, with a body each would accept. */
function marketingRoutes(ids: { campaignId: string; listId: string; segmentId: string; subscriptionId: string; suppressionId: string; personId: string }) {
    const { campaignId, listId, segmentId, subscriptionId, suppressionId, personId } = ids;
    const v = { expectedVersion: 1 };
    const rows: Array<[string, 'GET' | 'POST' | 'PATCH', unknown, Record<string, string>, unknown?, string?]> = [
        ['crm/marketing/campaigns', 'GET', campaignsRoute.GET, {}],
        ['crm/marketing/campaigns', 'POST', campaignsRoute.POST, {}, { label: 'Проба', listId }],
        ['crm/marketing/campaigns/[campaignId]', 'GET', campaignRoute.GET, { campaignId }],
        ['crm/marketing/campaigns/[campaignId]', 'PATCH', campaignRoute.PATCH, { campaignId }, { ...v, label: 'Проба' }],
        ['crm/marketing/campaigns/[campaignId]/audience', 'GET', campaignAudienceRoute.GET, { campaignId }],
        ['crm/marketing/campaigns/[campaignId]/decisions', 'POST', campaignDecisionsRoute.POST, { campaignId }, { ...v, kind: 'PAUSE', commandId: cmd('walk') }],
        ['crm/marketing/campaigns/[campaignId]/detail', 'GET', campaignDetailRoute.GET, { campaignId }],
        ['crm/marketing/campaigns/[campaignId]/freeze', 'POST', campaignFreezeRoute.POST, { campaignId }, { ...v, commandId: cmd('walk') }],
        ['crm/marketing/campaigns/[campaignId]/preview', 'GET', campaignPreviewRoute.GET, { campaignId }, undefined, '?language=bg'],
        ['crm/marketing/campaigns/[campaignId]/recipients', 'GET', campaignRecipientsRoute.GET, { campaignId }],
        ['crm/marketing/campaigns/[campaignId]/report', 'GET', campaignReportRoute.GET, { campaignId }],
        ['crm/marketing/campaigns/[campaignId]/revisions', 'POST', campaignRevisionsRoute.POST, { campaignId }, { ...v, ...MESSAGE, commandId: cmd('walk') }],
        ['crm/marketing/campaigns/[campaignId]/test-sends', 'POST', campaignTestSendsRoute.POST, { campaignId }, { language: 'bg', commandId: cmd('walk') }],
        ['crm/marketing/dispatch-hold', 'GET', holdRoute.GET, {}],
        ['crm/marketing/dispatch-hold/release', 'POST', holdReleaseRoute.POST, {}, v],
        ['crm/marketing/lists', 'GET', listsRoute.GET, {}],
        ['crm/marketing/lists', 'POST', listsRoute.POST, {}, { label: 'Проба', purposeKey: purpose(), defaultLanguage: 'bg' }],
        ['crm/marketing/lists/[listId]', 'GET', listRoute.GET, { listId }],
        ['crm/marketing/lists/[listId]', 'PATCH', listRoute.PATCH, { listId }, { ...v, label: 'Проба' }],
        ['crm/marketing/lists/[listId]/audience', 'GET', listAudienceRoute.GET, { listId }],
        ['crm/marketing/lists/[listId]/segments', 'GET', listSegmentsRoute.GET, { listId }],
        ['crm/marketing/lists/[listId]/segments', 'POST', listSegmentsRoute.POST, { listId }, { label: 'Проба', rules: {} }],
        ['crm/marketing/lists/[listId]/subscriptions', 'GET', subscriptionsRoute.GET, { listId }],
        ['crm/marketing/lists/[listId]/subscriptions', 'POST', subscriptionsRoute.POST, { listId }, { personIds: [personId] }],
        ['crm/marketing/lists/[listId]/subscriptions/consented', 'POST', consentedRoute.POST, { listId }, {}],
        ['crm/marketing/segments/[segmentId]', 'GET', segmentRoute.GET, { segmentId }],
        ['crm/marketing/segments/[segmentId]', 'PATCH', segmentRoute.PATCH, { segmentId }, { ...v, label: 'Проба' }],
        ['crm/marketing/subscriptions/[subscriptionId]/remove', 'POST', subscriptionRemoveRoute.POST, { subscriptionId }, {}],
        ['crm/marketing/suppressions', 'GET', suppressionsRoute.GET, {}],
        ['crm/marketing/suppressions', 'POST', suppressionsRoute.POST, {}, { address: `walk-${SUITE}@review.example.test`, code: 'REQUESTED' }],
        ['crm/marketing/suppressions/[suppressionId]/lift', 'POST', suppressionLiftRoute.POST, { suppressionId }, { code: 'ENTERED_IN_ERROR' }],
        ['crm/marketing/suppressions/check', 'POST', suppressionCheckRoute.POST, {}, { address: address(1) }],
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

async function walkIds(tenantId: string) {
    const subscription = await prisma.crmListSubscription.findFirst({ where: { tenantId, listId: gate.listId } });
    const suppression = await prisma.crmSuppression.findFirst({ where: { tenantId, liftsId: null } });
    const person = await prisma.crmPerson.findFirst({ where: { tenantId } });
    const missing = 'cmissingmissingmissing00';
    return {
        campaignId: gate.campaignId,
        listId: gate.listId,
        segmentId: gate.segmentId,
        subscriptionId: subscription?.id ?? missing,
        suppressionId: suppression?.id ?? missing,
        personId: person?.id ?? missing,
    };
}

describe('CRM alone', () => {
    it('runs with GRC, Audit and ERP off, and a workspace key reaches only what a key may: no campaign, list, approval, lift or release', async () => {
        const ctx = await owner(ALONE);
        expect(ctx.heldModules).toEqual(['CRM']);
        for (const [handler, segment] of [
            [controlsRoute.GET, 'controls'],
            [auditsRoute.GET, 'audits'],
        ] as const) {
            expect({ segment, status: (await call(handler, 'GET', `/api/t/${ALONE}/${segment}`, { tenantSlug: ALONE }, { key: key[ALONE] })).status }).toEqual({
                segment,
                status: 404,
            });
        }
        expect(await readModuleJobAdmission('ERP', { tenantId: ALONE })).toEqual({ admitted: false, reason: 'MODULE_NOT_HELD' });
        expect(await readModuleJobAdmission('CRM', { tenantId: ALONE })).toMatchObject({ admitted: true });

        // The walk covers every marketing route the manifest names and the disk holds.
        const routes = marketingRoutes(await walkIds(ALONE));
        const walked = [...new Set(routes.map((r) => r.template))].sort();
        expect(walked).toEqual(CRM_MANIFEST.apis.filter((a) => a.startsWith('crm/marketing/')).sort());
        const onDisk = repoRelativeFiles()
            .filter((f) => f.startsWith('src/app/api/t/[tenantSlug]/crm/marketing/') && f.endsWith('/route.ts'))
            .map((f) => f.replace('src/app/api/t/[tenantSlug]/', '').replace(/\/route\.ts$/, ''))
            .sort();
        expect(walked).toEqual(onDisk);
        expect(routes).toHaveLength(32);

        const outcomes: Array<{ route: string; status: number; reason: string | undefined }> = [];
        for (const r of routes) {
            const res = await call(r.handler, r.method, `/api/t/${ALONE}/${r.path}`, { tenantSlug: ALONE, ...r.params }, { key: key[ALONE], body: r.body });
            outcomes.push({ route: `${r.method} ${r.template}`, status: res.status, reason: res.status >= 400 ? await reasonFrom(res) : undefined });
        }
        expect(outcomes).toEqual(EXPECTED_KEY_WALK);
        // A key holding every scope reaches CRM's own search.
        const q = encodeURIComponent('Купувач');
        expect((await call(searchRoute.GET, 'GET', `/api/t/${ALONE}/crm/search?q=${q}`, { tenantSlug: ALONE }, { key: key[ALONE] })).status).toBe(200);
    });
});

/**
 * What a workspace key holding every scope gets from each marketing route in
 * a workspace holding CRM: a campaign, a list, a segment and an approval are
 * a person's (no key scope reaches `crm.campaigns_manage`), and so is the
 * list of stops; recording a stop and checking an address are any CRM
 * reader's, a key included; lifting a stop and releasing a hold are a
 * person's.
 */
const PERSON_ONLY = 'CRM_MARKETING_NEEDS_A_PERSON';
const EXPECTED_KEY_WALK: Array<{ route: string; status: number; reason: string | undefined }> = [
    { route: 'GET crm/marketing/campaigns', status: 403, reason: PERSON_ONLY },
    { route: 'POST crm/marketing/campaigns', status: 403, reason: PERSON_ONLY },
    { route: 'GET crm/marketing/campaigns/[campaignId]', status: 403, reason: PERSON_ONLY },
    { route: 'PATCH crm/marketing/campaigns/[campaignId]', status: 403, reason: PERSON_ONLY },
    { route: 'GET crm/marketing/campaigns/[campaignId]/audience', status: 403, reason: PERSON_ONLY },
    { route: 'POST crm/marketing/campaigns/[campaignId]/decisions', status: 403, reason: PERSON_ONLY },
    { route: 'GET crm/marketing/campaigns/[campaignId]/detail', status: 403, reason: PERSON_ONLY },
    { route: 'POST crm/marketing/campaigns/[campaignId]/freeze', status: 403, reason: PERSON_ONLY },
    { route: 'GET crm/marketing/campaigns/[campaignId]/preview', status: 403, reason: PERSON_ONLY },
    { route: 'GET crm/marketing/campaigns/[campaignId]/recipients', status: 403, reason: PERSON_ONLY },
    { route: 'GET crm/marketing/campaigns/[campaignId]/report', status: 403, reason: PERSON_ONLY },
    { route: 'POST crm/marketing/campaigns/[campaignId]/revisions', status: 403, reason: PERSON_ONLY },
    { route: 'POST crm/marketing/campaigns/[campaignId]/test-sends', status: 403, reason: PERSON_ONLY },
    { route: 'GET crm/marketing/dispatch-hold', status: 403, reason: PERSON_ONLY },
    { route: 'POST crm/marketing/dispatch-hold/release', status: 403, reason: PERSON_ONLY },
    { route: 'GET crm/marketing/lists', status: 403, reason: PERSON_ONLY },
    { route: 'POST crm/marketing/lists', status: 403, reason: PERSON_ONLY },
    { route: 'GET crm/marketing/lists/[listId]', status: 403, reason: PERSON_ONLY },
    { route: 'PATCH crm/marketing/lists/[listId]', status: 403, reason: PERSON_ONLY },
    { route: 'GET crm/marketing/lists/[listId]/audience', status: 403, reason: PERSON_ONLY },
    { route: 'GET crm/marketing/lists/[listId]/segments', status: 403, reason: PERSON_ONLY },
    { route: 'POST crm/marketing/lists/[listId]/segments', status: 403, reason: PERSON_ONLY },
    { route: 'GET crm/marketing/lists/[listId]/subscriptions', status: 403, reason: PERSON_ONLY },
    { route: 'POST crm/marketing/lists/[listId]/subscriptions', status: 403, reason: PERSON_ONLY },
    { route: 'POST crm/marketing/lists/[listId]/subscriptions/consented', status: 403, reason: PERSON_ONLY },
    { route: 'GET crm/marketing/segments/[segmentId]', status: 403, reason: PERSON_ONLY },
    { route: 'PATCH crm/marketing/segments/[segmentId]', status: 403, reason: PERSON_ONLY },
    { route: 'POST crm/marketing/subscriptions/[subscriptionId]/remove', status: 403, reason: PERSON_ONLY },
    { route: 'GET crm/marketing/suppressions', status: 403, reason: PERSON_ONLY },
    { route: 'POST crm/marketing/suppressions', status: 201, reason: undefined },
    { route: 'POST crm/marketing/suppressions/[suppressionId]/lift', status: 403, reason: 'CRM_SUPPRESSION_LIFT_NEEDS_A_PERSON' },
    { route: 'POST crm/marketing/suppressions/check', status: 200, reason: undefined },
];

describe('CRM not held', () => {
    it('a workspace without CRM refuses every marketing route, usecase, search, export and job, a forged context included, and holds no P09 row', async () => {
        const id = 'cmissingmissingmissing00';
        const ids = { campaignId: id, listId: id, segmentId: id, subscriptionId: id, suppressionId: id, personId: id };
        for (const r of marketingRoutes(ids)) {
            const res = await call(r.handler, r.method, `/api/t/${LEGACY}/${r.path}`, { tenantSlug: LEGACY, ...r.params }, { key: key[LEGACY], body: r.body });
            expect({ route: `${r.method} ${r.template}`, status: res.status }).toEqual({ route: `${r.method} ${r.template}`, status: 404 });
        }
        const others: Array<[string, unknown, string, Record<string, string>]> = [
            ['search', searchRoute.GET, `crm/search?q=${encodeURIComponent('Купувач')}`, {}],
            ['rejects', rejectsRoute.GET, `crm/imports/${id}/rejects`, { importId: id }],
            ['handoff', handoffDownloadRoute.GET, `crm/finance/handoffs/${id}/download`, { batchId: id }],
        ];
        for (const [name, handler, p, params] of others) {
            const res = await call(handler, 'GET', `/api/t/${LEGACY}/${p}`, { tenantSlug: LEGACY, ...params }, { key: key[LEGACY] });
            expect({ name, status: res.status }).toEqual({ name, status: 404 });
        }

        const ctx = await owner(LEGACY);
        expect(ctx.heldModules).toEqual([]);
        const forged = {
            ...ctx,
            heldModules: ['CRM'],
            appPermissions: { ...ctx.appPermissions, crm: Object.fromEntries(Object.keys(ctx.appPermissions.crm).map((x) => [x, true])) },
        } as unknown as RequestContext;
        for (const c of [ctx, forged]) await refusesEveryP09Usecase(c, id);

        for (const table of P09_TABLES) {
            const rows = await prisma.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM "${table}" WHERE "tenantId" = $1`, LEGACY);
            expect({ table, n: rows[0].n }).toEqual({ table, n: 0 });
        }

        // No marketing job runs for it, whatever its payload names; a payload naming no workspace runs for none.
        expect(await readModuleJobAdmission('CRM', { tenantId: LEGACY })).toEqual({ admitted: false, reason: 'MODULE_NOT_HELD' });
        for (const jobName of ['crm-campaign-dispatch', 'crm-marketing-optout-push', 'crm-marketing-sink-events'] as const) {
            const payload = { outboxEventId: id, entityType: 'CrmCampaign', entityId: id, policyRevision: MODULE_POLICY_REVISION };
            expect(await executorRegistry.execute(jobName, { tenantId: LEGACY, ...payload } as never)).toMatchObject({
                success: true,
                pausedFor: { module: 'CRM', reason: 'MODULE_NOT_HELD' },
            });
            expect(await executorRegistry.execute(jobName, { tenantId: '', ...payload } as never)).toMatchObject({
                success: true,
                pausedFor: { module: 'CRM', reason: 'NO_TENANT' },
            });
        }
    });
});

/** Every P09 usecase, and CRM's search and exports, refused with the module gate's 404 for this context. */
async function refusesEveryP09Usecase(c: RequestContext, id: string) {
    const v = { expectedVersion: 1 };
    const at = `nobody-${SUITE}@review.example.test`;
    const refusals: Array<[string, () => Promise<unknown>]> = [
        ['listLists', () => listCrmMarketingLists(c, {})],
        ['getList', () => getCrmMarketingList(c, id)],
        ['createList', () => createCrmMarketingList(c, { label: 'Проба', purposeKey: 'promo_none', defaultLanguage: 'bg' })],
        ['updateList', () => updateCrmMarketingList(c, id, { ...v, label: 'Проба' })],
        ['listSubscriptions', () => listCrmListSubscriptions(c, id, {})],
        ['addSubscriptions', () => addCrmListSubscriptions(c, id, { personIds: [id] })],
        ['addConsented', () => addConsentedCrmListSubscriptions(c, id)],
        ['removeSubscription', () => removeCrmListSubscription(c, id)],
        ['createSegment', () => createCrmSegment(c, id, { label: 'Проба', rules: {} })],
        ['updateSegment', () => updateCrmSegment(c, id, { ...v, label: 'Проба' })],
        ['listSegments', () => listCrmSegments(c, id, {})],
        ['getSegment', () => getCrmSegment(c, id)],
        ['recordSuppression', () => recordCrmSuppression(c, { address: at, code: 'REQUESTED' })],
        ['liftSuppression', () => liftCrmSuppression(c, id, { code: 'ENTERED_IN_ERROR' })],
        ['checkSuppression', () => checkCrmSuppression(c, { address: at })],
        ['listSuppressions', () => listCrmSuppressions(c, {})],
        ['createCampaign', () => createCrmCampaign(c, { label: 'Проба', listId: id })],
        ['updateCampaign', () => updateCrmCampaign(c, id, { ...v, label: 'Проба' })],
        ['listCampaigns', () => listCrmCampaigns(c, {})],
        ['getCampaign', () => getCrmCampaign(c, id)],
        ['listAudience', () => readCrmListAudience(c, id, {})],
        ['campaignAudience', () => readCrmCampaignAudience(c, id, {})],
        ['revise', () => reviseCrmCampaign(c, id, { ...MESSAGE, ...v, commandId: cmd('none') })],
        ['preview', () => previewCrmCampaign(c, id, { language: 'bg' })],
        ['testSend', () => sendCrmCampaignTest(c, id, { language: 'bg', commandId: cmd('none') })],
        ['freeze', () => freezeCrmCampaignAudience(c, id, { ...v, commandId: cmd('none') })],
        ['decide', () => decideCrmCampaign(c, id, { ...v, kind: 'PAUSE', commandId: cmd('none') })],
        ['detail', () => getCrmCampaignDetail(c, id)],
        ['recipients', () => listCrmCampaignRecipients(c, id, {})],
        ['dispatchState', () => readCrmMarketingDispatchState(c)],
        ['release', () => releaseCrmMarketingDispatchHold(c, v)],
        ['report', () => getCrmCampaignDeliveryReport(c, id)],
        ['withdraw', () => recordCrmConsentWithdrawal(c, { channel: 'EMAIL', value: at, purposeKey: 'promo_none', code: 'UNSUBSCRIBED' })],
        ['search', () => searchCrm(c, 'Купувач')],
        ['rejects', () => exportCrmImportRejects(c, id, { locale: 'en' })],
        ['handoff', () => downloadCrmInvoiceHandoff(c, id, { locale: 'en' })],
    ];
    for (const [name, run] of refusals) {
        const outcome = await run().then(
            () => ({ name, refused: null }),
            (e: { status?: number; details?: { reason?: string } }) => ({ name, refused: { status: e.status, reason: e.details?.reason } }),
        );
        expect(outcome).toEqual({ name, refused: { status: 404, reason: MODULE_NOT_GRANTED } });
    }
}

describe('a workspace that switches CRM off mid-campaign', () => {
    it('never mails an address whose stop CRM could not push while CRM was off, even after a restore from before the stop', async () => {
        const t = SWITCHED;
        const c = await approvedCampaign(t, 101, 4);
        const numbers = c.people.map((p) => p.n);
        await start(t, c.campaign.id, c.campaign.version);
        expect(await pump(t, { batchSize: 2 })).toEqual([expect.objectContaining({ outcome: 'BATCH_SENT', accepted: 2, more: true })]);
        // The audience is in subscription order, which ties within one add; the late stop is one of the two not yet sent.
        const sentFirst = (await sunk(t, c.campaign.id)).map((m) => numberOf(m.contactHash, numbers)).sort();
        expect(sentFirst).toHaveLength(2);
        const rest = numbers.filter((n) => !sentFirst.includes(n)).sort();
        const late = rest[1];
        const third = rest[0];

        // The backup: CRM before either stop. The next batch is published and not yet run.
        const before = await backup(t);
        const nextBatch = (await publish(t)).filter((q) => q.jobName === 'crm-campaign-dispatch');
        expect(nextBatch).toHaveLength(1);

        // The late address asks to be left alone; its push is published and not yet run. Another stop is not yet published.
        await recordCrmSuppression(await marketer(t), { address: address(late), code: 'REQUESTED' });
        const latePush = (await publish(t)).filter((q) => q.jobName === 'crm-marketing-optout-push');
        expect(latePush).toHaveLength(1);
        await recordCrmSuppression(await marketer(t), { address: address(199), code: 'REQUESTED' });
        const held = await prisma.moduleOutboxEvent.findFirstOrThrow({
            where: { tenantId: t, jobName: 'crm-marketing-optout-push', publishedAt: null, consumedAt: null },
        });

        const whileHeld = await marketer(t);
        await prisma.tenantModuleOptOut.create({ data: { tenantId: t, module: 'CRM' } });
        try {
            // Off: every job pauses, for good, the unpublished push is held back, and every route and read refuses.
            expect(await executorRegistry.execute('crm-marketing-optout-push', latePush[0].payload)).toMatchObject({
                success: true,
                pausedFor: { module: 'CRM', reason: 'MODULE_NOT_HELD' },
            });
            expect(await executorRegistry.execute('crm-campaign-dispatch', nextBatch[0].payload)).toMatchObject({
                success: true,
                pausedFor: { module: 'CRM', reason: 'MODULE_NOT_HELD' },
            });
            expect(await publish(t)).toEqual([]);
            expect(await prisma.moduleOutboxEvent.findUniqueOrThrow({ where: { id: held.id } })).toMatchObject({
                publishedAt: null,
                heldBackCode: 'MODULE_NOT_HELD',
            });
            expect(await reasonOf(getCrmCampaign(whileHeld, c.campaign.id))).toEqual({ status: 404, reason: MODULE_NOT_GRANTED });
            expect(await reasonOf(readCrmMarketingDispatchState(whileHeld))).toEqual({ status: 404, reason: MODULE_NOT_GRANTED });
            expect((await call(campaignsRoute.GET, 'GET', `/api/t/${t}/crm/marketing/campaigns`, { tenantSlug: t }, { key: key[t] })).status).toBe(404);
            const q = encodeURIComponent('Купувач');
            expect((await call(searchRoute.GET, 'GET', `/api/t/${t}/crm/search?q=${q}`, { tenantSlug: t }, { key: key[t] })).status).toBe(404);
            // Neither stop has reached the sink.
            expect(await sinkStops(t, hashOf(late))).toEqual([]);
            expect(await sinkStops(t, hashOf(199))).toEqual([]);
        } finally {
            await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: t, module: 'CRM' } });
        }

        // Back on: the paused batch is never run again, so the campaign waits, sending nothing, until a person moves it.
        expect(await pump(t, { batchSize: 2 })).toEqual([]);
        expect(await statusOf(c.campaign.id)).toBe('SENDING');
        const m = await marketer(t);
        await decideCrmCampaign(m, c.campaign.id, { kind: 'PAUSE', expectedVersion: await versionOf(c.campaign.id), commandId: cmd('pse') });
        await decideCrmCampaign(m, c.campaign.id, { kind: 'RESUME', expectedVersion: await versionOf(c.campaign.id), commandId: cmd('res') });

        // Before its batch, dispatch hands the sink every stop it has not heard, one run's worth at a time.
        mockOwedMax = 1;
        expect((await drain(t, { batchSize: 2 })).map((r) => r.outcome)).toEqual(['STOPS_PENDING', 'COMPLETED']);
        expect((await sinkStops(t, hashOf(late))).map((e) => e.kind)).toEqual(['SUPPRESSED']);
        expect((await sinkStops(t, hashOf(199))).map((e) => e.kind)).toEqual(['SUPPRESSED']);
        expect(
            (await deliveriesOf(t, c.campaign.id))
                .map((d) => [numberOf(d.contactHash, numbers), d.status, d.outcomeCode] as const)
                .sort((a, b) => a[0] - b[0]),
        ).toEqual(
            numbers
                .slice()
                .sort((a, b) => a - b)
                .map((n) => (n === late ? [n, 'SKIPPED', 'SUPPRESSED'] : [n, 'ACCEPTED', null])),
        );

        // CRM is restored from before either stop; the sink remembers them and gives them back.
        await restore(t, before);
        expect(await prisma.crmSuppression.count({ where: { tenantId: t, contactHash: { in: [hashOf(late), hashOf(199)] } } })).toBe(0);
        expect(await pump(t, { batchSize: 2 })).toEqual([expect.objectContaining({ outcome: 'PAUSED', pauseCode: 'WORKSPACE_HELD', accepted: 0 })]);
        expect(await prisma.crmSuppression.findMany({ where: { tenantId: t, contactHash: hashOf(late) } })).toEqual([
            expect.objectContaining({ kind: 'SUPPRESSED', source: 'PROVIDER_RECORD' }),
        ]);
        const state = await readCrmMarketingDispatchState(m);
        await releaseCrmMarketingDispatchHold(m, { expectedVersion: state.version! });
        await decideCrmCampaign(m, c.campaign.id, { kind: 'RESUME', expectedVersion: await versionOf(c.campaign.id), commandId: cmd('res') });
        const runs = await drain(t, { batchSize: 2 });
        expect(runs[runs.length - 1]).toMatchObject({ outcome: 'COMPLETED' });

        // Three sends, once each; never to the address that asked to be left alone.
        const sent = await sunk(t, c.campaign.id);
        expect(sent.map((s) => numberOf(s.contactHash, numbers)).sort()).toEqual([...sentFirst, third].sort());
        expect(new Set(sent.map((s) => s.deliveryKey)).size).toBe(3);
        expect(
            await runCrmCampaignDispatch(nextBatch[0].payload, { batchSize: 2 }),
        ).toMatchObject({ outcome: 'ALREADY_CONSUMED', accepted: 0 });
    });
});
