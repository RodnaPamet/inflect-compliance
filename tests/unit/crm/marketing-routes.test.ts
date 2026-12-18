/**
 * CRM's marketing routes (Inflect Business P09.1a): every list, segment and
 * audience route and every campaign write asks `crm.campaigns_manage` before
 * the usecase (reading campaigns asks `crm.view`, and the usecase a marketer
 * or an approver, since P09.2: `campaign-routes.test.ts`);
 * recording and checking a suppression ask `crm.view` and lifting one
 * `crm.team_manage`. Every body is strict, so it cannot name a workspace, a
 * status, a contact basis, who added a person or when. The usecases
 * themselves are proved against the database in
 * `tests/integration/crm-marketing-audience.test.ts`.
 */
import { strictMock } from '../../helpers/strict-mock';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const getTenantCtxMock = jest.fn<any, [unknown, unknown]>();
jest.mock('@/app-layer/context', () => ({
    getTenantCtx: (params: unknown, req: unknown) => getTenantCtxMock(params, req),
}));
jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntryOrQueue: jest.fn(async () => ({ recorded: 'chain' as const, auditId: 'audit-x' })),
        appendAuditEntry: jest.fn(async () => ({ id: 'audit-x', entryHash: 'hash-x', previousHash: null })),
    }),
);

const calls: Array<{ fn: string; args: unknown[] }> = [];
const record = (fn: string, result: (args: unknown[]) => unknown) =>
    jest.fn(async (...args: unknown[]) => {
        calls.push({ fn, args });
        return result(args);
    });
let replayed = false;
jest.mock('@/app-layer/usecases/crm/marketing-lists', () => ({
    ...jest.requireActual('@/app-layer/usecases/crm/marketing-lists'),
    listCrmMarketingLists: record('lists', () => ({ items: [], nextCursor: null })),
    getCrmMarketingList: record('list', () => ({ id: 'lst-1' })),
    createCrmMarketingList: record('createList', () => ({ id: 'lst-1' })),
    updateCrmMarketingList: record('updateList', () => ({ id: 'lst-1' })),
    listCrmListSubscriptions: record('subscriptions', () => ({ items: [], nextCursor: null })),
    addCrmListSubscriptions: record('add', () => ({ list: { id: 'lst-1' }, rows: [] })),
    addConsentedCrmListSubscriptions: record('addConsented', () => ({ list: { id: 'lst-1' }, added: 0, skipped: [] })),
    removeCrmListSubscription: record('remove', () => ({ id: 'sub-1' })),
}));
jest.mock('@/app-layer/usecases/crm/marketing-segments', () => ({
    ...jest.requireActual('@/app-layer/usecases/crm/marketing-segments'),
    listCrmSegments: record('segments', () => ({ items: [] })),
    getCrmSegment: record('segment', () => ({ id: 'seg-1' })),
    createCrmSegment: record('createSegment', () => ({ id: 'seg-1' })),
    updateCrmSegment: record('updateSegment', () => ({ id: 'seg-1' })),
}));
jest.mock('@/app-layer/usecases/crm/marketing-suppressions', () => ({
    ...jest.requireActual('@/app-layer/usecases/crm/marketing-suppressions'),
    listCrmSuppressions: record('suppressions', () => ({ items: [], nextCursor: null })),
    recordCrmSuppression: record('suppress', () => ({ suppression: { id: 'sup-1' }, replayed })),
    checkCrmSuppression: record('check', () => ({ suppressed: false, latest: null })),
    liftCrmSuppression: record('lift', () => ({ id: 'sup-2' })),
}));
jest.mock('@/app-layer/usecases/crm/marketing-campaigns', () => ({
    ...jest.requireActual('@/app-layer/usecases/crm/marketing-campaigns'),
    listCrmCampaigns: record('campaigns', () => ({ items: [], nextCursor: null })),
    getCrmCampaign: record('campaign', () => ({ id: 'cmp-1' })),
    createCrmCampaign: record('createCampaign', () => ({ id: 'cmp-1' })),
    updateCrmCampaign: record('updateCampaign', () => ({ id: 'cmp-1' })),
}));
jest.mock('@/app-layer/usecases/crm/marketing-audience', () => ({
    ...jest.requireActual('@/app-layer/usecases/crm/marketing-audience'),
    readCrmListAudience: record('listAudience', () => ({ eligible: 0 })),
    readCrmCampaignAudience: record('campaignAudience', () => ({ eligible: 0 })),
}));

import { NextRequest } from 'next/server';
import { CrmCampaignStatus, CrmMarketingRecordStatus, CrmSubscriptionStatus } from '@prisma/client';
import { getPermissionsForRole } from '@/lib/permissions';
import {
    CRM_CAMPAIGN_STATUS_VALUES,
    CRM_MARKETING_RECORD_STATUS_VALUES,
    CRM_SUBSCRIPTION_STATUS_VALUES,
} from '@/app-layer/schemas/crm/marketing.schemas';
import * as lists from '@/app/api/t/[tenantSlug]/crm/marketing/lists/route';
import * as list from '@/app/api/t/[tenantSlug]/crm/marketing/lists/[listId]/route';
import * as listAudience from '@/app/api/t/[tenantSlug]/crm/marketing/lists/[listId]/audience/route';
import * as segments from '@/app/api/t/[tenantSlug]/crm/marketing/lists/[listId]/segments/route';
import * as subscriptions from '@/app/api/t/[tenantSlug]/crm/marketing/lists/[listId]/subscriptions/route';
import * as consented from '@/app/api/t/[tenantSlug]/crm/marketing/lists/[listId]/subscriptions/consented/route';
import * as segment from '@/app/api/t/[tenantSlug]/crm/marketing/segments/[segmentId]/route';
import * as remove from '@/app/api/t/[tenantSlug]/crm/marketing/subscriptions/[subscriptionId]/remove/route';
import * as suppressions from '@/app/api/t/[tenantSlug]/crm/marketing/suppressions/route';
import * as check from '@/app/api/t/[tenantSlug]/crm/marketing/suppressions/check/route';
import * as lift from '@/app/api/t/[tenantSlug]/crm/marketing/suppressions/[suppressionId]/lift/route';
import * as campaigns from '@/app/api/t/[tenantSlug]/crm/marketing/campaigns/route';
import * as campaign from '@/app/api/t/[tenantSlug]/crm/marketing/campaigns/[campaignId]/route';
import * as campaignAudience from '@/app/api/t/[tenantSlug]/crm/marketing/campaigns/[campaignId]/audience/route';

function ctx(crm: Record<string, boolean> = {}) {
    const base = getPermissionsForRole('ADMIN');
    return {
        requestId: 'req-1',
        userId: 'user-1',
        tenantId: 'tenant-A',
        tenantSlug: 'acme',
        role: 'ADMIN',
        permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: false, canExport: false },
        appPermissions: { ...base, crm: { ...base.crm, ...crm } },
        heldModules: ['CRM'],
    };
}
const json = (url: string, method: string, body?: unknown) =>
    new NextRequest(`http://localhost${url}`, {
        method,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers: { 'content-type': 'application/json' },
    });
const slug = { params: Promise.resolve({ tenantSlug: 'acme' }) };
const lst = { params: Promise.resolve({ tenantSlug: 'acme', listId: 'lst-1' }) };
const seg = { params: Promise.resolve({ tenantSlug: 'acme', segmentId: 'seg-1' }) };
const sub = { params: Promise.resolve({ tenantSlug: 'acme', subscriptionId: 'sub-1' }) };
const sup = { params: Promise.resolve({ tenantSlug: 'acme', suppressionId: 'sup-1' }) };
const cmp = { params: Promise.resolve({ tenantSlug: 'acme', campaignId: 'cmp-1' }) };
const base = '/api/t/acme/crm/marketing';

beforeEach(() => {
    calls.length = 0;
    replayed = false;
    getTenantCtxMock.mockReset();
    getTenantCtxMock.mockResolvedValue(ctx());
});

describe('the request values', () => {
    it('are the enums', () => {
        expect([...CRM_MARKETING_RECORD_STATUS_VALUES].sort()).toEqual(Object.values(CrmMarketingRecordStatus).sort());
        expect([...CRM_SUBSCRIPTION_STATUS_VALUES].sort()).toEqual(Object.values(CrmSubscriptionStatus).sort());
        expect([...CRM_CAMPAIGN_STATUS_VALUES].sort()).toEqual(Object.values(CrmCampaignStatus).sort());
    });
});

describe('preparing marketing', () => {
    it('asks crm.campaigns_manage before any usecase, on every list, segment and audience route and every campaign write', async () => {
        getTenantCtxMock.mockResolvedValue(ctx({ campaigns_manage: false }));
        const refused = [
            await lists.GET(json(`${base}/lists`, 'GET'), slug),
            await lists.POST(json(`${base}/lists`, 'POST', { label: 'News', purposeKey: 'news', defaultLanguage: 'bg' }), slug),
            await list.GET(json(`${base}/lists/lst-1`, 'GET'), lst),
            await list.PATCH(json(`${base}/lists/lst-1`, 'PATCH', { expectedVersion: 1, label: 'x' }), lst),
            await listAudience.GET(json(`${base}/lists/lst-1/audience`, 'GET'), lst),
            await segments.GET(json(`${base}/lists/lst-1/segments`, 'GET'), lst),
            await segments.POST(json(`${base}/lists/lst-1/segments`, 'POST', { label: 'x', rules: {} }), lst),
            await subscriptions.GET(json(`${base}/lists/lst-1/subscriptions`, 'GET'), lst),
            await subscriptions.POST(json(`${base}/lists/lst-1/subscriptions`, 'POST', { personIds: ['per-1'] }), lst),
            await consented.POST(json(`${base}/lists/lst-1/subscriptions/consented`, 'POST', {}), lst),
            await segment.GET(json(`${base}/segments/seg-1`, 'GET'), seg),
            await segment.PATCH(json(`${base}/segments/seg-1`, 'PATCH', { expectedVersion: 1, archive: true }), seg),
            await remove.POST(json(`${base}/subscriptions/sub-1/remove`, 'POST'), sub),
            await campaigns.POST(json(`${base}/campaigns`, 'POST', { label: 'x', listId: 'lst-1' }), slug),
            await campaign.PATCH(json(`${base}/campaigns/cmp-1`, 'PATCH', { expectedVersion: 1, archive: true }), cmp),
            await campaignAudience.GET(json(`${base}/campaigns/cmp-1/audience`, 'GET'), cmp),
        ];
        expect(refused.map((r) => r.status)).toEqual(refused.map(() => 403));
        expect(calls).toEqual([]);
    });

    it('passes lists, segments and subscriptions through with their filters, refusing anything else in a body', async () => {
        const created = await lists.POST(json(`${base}/lists`, 'POST', { label: 'News', purposeKey: 'news', defaultLanguage: 'bg' }), slug);
        expect(created.status).toBe(201);
        expect(calls[0]).toMatchObject({ fn: 'createList', args: [expect.anything(), { label: 'News', purposeKey: 'news', defaultLanguage: 'bg' }] });
        for (const body of [
            { label: 'News', purposeKey: 'news', defaultLanguage: 'bg', status: 'ACTIVE' },
            { label: 'News', purposeKey: 'news', defaultLanguage: 'bg', tenantId: 'tenant-B' },
            { label: 'News', purposeKey: 'news', defaultLanguage: 'bg', channel: 'POST' },
        ]) {
            expect((await lists.POST(json(`${base}/lists`, 'POST', body), slug)).status).toBe(400);
        }
        expect((await lists.GET(json(`${base}/lists?status=ARCHIVED&limit=10&other=1`, 'GET'), slug)).status).toBe(200);
        expect(calls[1]).toMatchObject({ fn: 'lists', args: [expect.anything(), { status: 'ARCHIVED', limit: 10 }] });
        expect((await lists.GET(json(`${base}/lists?status=DRAFT`, 'GET'), slug)).status).toBe(400);
        for (const body of [{ expectedVersion: 1, purposeKey: 'other' }, { expectedVersion: 1, channel: 'EMAIL' }, { label: 'x' }]) {
            expect((await list.PATCH(json(`${base}/lists/lst-1`, 'PATCH', body), lst)).status).toBe(400);
        }

        expect((await subscriptions.POST(json(`${base}/lists/lst-1/subscriptions`, 'POST', { personIds: ['per-1'], language: 'en' }), lst)).status).toBe(200);
        expect(calls[2]).toMatchObject({ fn: 'add', args: [expect.anything(), 'lst-1', { personIds: ['per-1'], language: 'en' }] });
        for (const body of [
            { personIds: [] },
            { personIds: ['per-1'], source: 'CONSENT' },
            { personIds: ['per-1'], consentEventId: 'cev-1' },
            { personIds: ['per-1'], subscribedAt: '2026-01-01T00:00:00Z' },
        ]) {
            expect((await subscriptions.POST(json(`${base}/lists/lst-1/subscriptions`, 'POST', body), lst)).status).toBe(400);
        }
        expect((await consented.POST(json(`${base}/lists/lst-1/subscriptions/consented`, 'POST', { language: 'bg' }), lst)).status).toBe(200);
        expect(calls[3]).toMatchObject({ fn: 'addConsented', args: [expect.anything(), 'lst-1', { language: 'bg' }] });
        expect((await consented.POST(json(`${base}/lists/lst-1/subscriptions/consented`, 'POST', { purposeKey: '*' }), lst)).status).toBe(400);
        expect((await remove.POST(json(`${base}/subscriptions/sub-1/remove`, 'POST'), sub)).status).toBe(200);
        expect(calls[4]).toMatchObject({ fn: 'remove', args: [expect.anything(), 'sub-1'] });

        expect((await segments.POST(json(`${base}/lists/lst-1/segments`, 'POST', { label: 'English', rules: { languages: ['en'] } }), lst)).status).toBe(201);
        expect(calls[5]).toMatchObject({ fn: 'createSegment', args: [expect.anything(), 'lst-1', { label: 'English', rules: { languages: ['en'] } }] });
        expect((await segments.POST(json(`${base}/lists/lst-1/segments`, 'POST', { label: 'x', rules: {}, listId: 'lst-2' }), lst)).status).toBe(400);
        expect((await listAudience.GET(json(`${base}/lists/lst-1/audience?segmentId=seg-1&cursor=50`, 'GET'), lst)).status).toBe(200);
        expect(calls[6]).toMatchObject({ fn: 'listAudience', args: [expect.anything(), 'lst-1', { segmentId: 'seg-1', cursor: '50' }] });
        expect(calls).toHaveLength(7);
    });

    it('passes campaigns through, refusing a body naming a status, a purpose or a channel', async () => {
        expect((await campaigns.POST(json(`${base}/campaigns`, 'POST', { label: 'Dec', listId: 'lst-1', segmentId: 'seg-1' }), slug)).status).toBe(201);
        expect(calls[0]).toMatchObject({ fn: 'createCampaign', args: [expect.anything(), { label: 'Dec', listId: 'lst-1', segmentId: 'seg-1' }] });
        for (const body of [
            { label: 'Dec', listId: 'lst-1', status: 'SENDING' },
            { label: 'Dec', listId: 'lst-1', purposeKey: 'other' },
            { label: 'Dec', listId: 'lst-1', channel: 'EMAIL' },
        ]) {
            expect((await campaigns.POST(json(`${base}/campaigns`, 'POST', body), slug)).status).toBe(400);
        }
        expect((await campaign.PATCH(json(`${base}/campaigns/cmp-1`, 'PATCH', { expectedVersion: 2, segmentId: null }), cmp)).status).toBe(200);
        expect(calls[1]).toMatchObject({ fn: 'updateCampaign', args: [expect.anything(), 'cmp-1', { expectedVersion: 2, segmentId: null }] });
        expect((await campaign.PATCH(json(`${base}/campaigns/cmp-1`, 'PATCH', { expectedVersion: 2, listId: 'lst-2' }), cmp)).status).toBe(400);
        expect((await campaigns.GET(json(`${base}/campaigns?status=ARCHIVED&listId=lst-1`, 'GET'), slug)).status).toBe(200);
        expect(calls[2]).toMatchObject({ fn: 'campaigns', args: [expect.anything(), { status: 'ARCHIVED', listId: 'lst-1' }] });
        expect((await campaignAudience.GET(json(`${base}/campaigns/cmp-1/audience`, 'GET'), cmp)).status).toBe(200);
        expect(calls[3]).toMatchObject({ fn: 'campaignAudience', args: [expect.anything(), 'cmp-1', {}] });
        expect(calls).toHaveLength(4);
    });
});

describe('suppressions', () => {
    it('are recorded, checked and listed under crm.view, and lifted only under crm.team_manage', async () => {
        getTenantCtxMock.mockResolvedValue(ctx({ view: false }));
        expect((await suppressions.GET(json(`${base}/suppressions`, 'GET'), slug)).status).toBe(403);
        expect((await suppressions.POST(json(`${base}/suppressions`, 'POST', { address: 'a@b.test', code: 'REQUESTED' }), slug)).status).toBe(403);
        expect((await check.POST(json(`${base}/suppressions/check`, 'POST', { address: 'a@b.test' }), slug)).status).toBe(403);
        getTenantCtxMock.mockResolvedValue(ctx({ team_manage: false }));
        expect((await lift.POST(json(`${base}/suppressions/sup-1/lift`, 'POST', { code: 'ENTERED_IN_ERROR' }), sup)).status).toBe(403);
        expect(calls).toEqual([]);
    });

    it('answer 201 for a new stop and 200 for one already in force, and take the address only in the body', async () => {
        const created = await suppressions.POST(json(`${base}/suppressions`, 'POST', { address: 'a@b.test', code: 'REQUESTED' }), slug);
        expect(created.status).toBe(201);
        expect(calls[0]).toMatchObject({ fn: 'suppress', args: [expect.anything(), { address: 'a@b.test', code: 'REQUESTED' }] });
        replayed = true;
        expect((await suppressions.POST(json(`${base}/suppressions`, 'POST', { address: 'a@b.test', code: 'REQUESTED' }), slug)).status).toBe(200);
        for (const body of [
            { address: 'a@b.test', code: 'REQUESTED', kind: 'LIFTED' },
            { address: 'a@b.test', code: 'REQUESTED', source: 'DELIVERY_EVENT' },
            { address: 'a@b.test', code: 'REQUESTED', occurredAt: '2026-01-01T00:00:00Z' },
            { code: 'REQUESTED' },
        ]) {
            expect((await suppressions.POST(json(`${base}/suppressions`, 'POST', body), slug)).status).toBe(400);
        }
        expect((await check.POST(json(`${base}/suppressions/check`, 'POST', { address: 'a@b.test' }), slug)).status).toBe(200);
        expect(calls[2]).toMatchObject({ fn: 'check', args: [expect.anything(), { address: 'a@b.test' }] });
        expect((await suppressions.GET(json(`${base}/suppressions?current=true&limit=20`, 'GET'), slug)).status).toBe(200);
        expect(calls[3]).toMatchObject({ fn: 'suppressions', args: [expect.anything(), { currentOnly: true, limit: 20 }] });
        const lifted = await lift.POST(json(`${base}/suppressions/sup-1/lift`, 'POST', { code: 'ENTERED_IN_ERROR' }), sup);
        expect(lifted.status).toBe(201);
        expect(calls[4]).toMatchObject({ fn: 'lift', args: [expect.anything(), 'sup-1', { code: 'ENTERED_IN_ERROR' }] });
        expect((await lift.POST(json(`${base}/suppressions/sup-1/lift`, 'POST', { code: 'OTHER', liftsId: 'sup-9' }), sup)).status).toBe(400);
        expect(calls).toHaveLength(5);
    });
});
