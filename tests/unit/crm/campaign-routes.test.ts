/**
 * CRM's campaign preparation routes (Inflect Business P09.2a): writing a
 * message, test-sending it and freezing the audience ask
 * `crm.campaigns_manage` before the usecase; reading a campaign, its preview,
 * its recipients and its delivery report (P09.3a), and deciding a step, ask
 * `crm.view`, and the usecase then asks a marketer or an approver
 * (`crm.campaigns_approve`), so a person who may only approve can act. Every write takes one command id, from the body
 * or the `Idempotency-Key` header, and answers 201 for a new one and 200 for a
 * replay. Every body is strict, so it cannot name a status, an author, a
 * workspace or an audience. The workspace's campaign hold (P09.2a2) is read
 * under `crm.view` and released only under `crm.team_manage`, naming the
 * version read. The usecases themselves are proved against the database in
 * `tests/integration/crm-campaign-preparation.test.ts` and
 * `tests/integration/crm-campaign-dispatch.test.ts`.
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
let unchanged = false;
jest.mock('@/app-layer/usecases/crm/marketing-campaigns', () => ({
    ...jest.requireActual('@/app-layer/usecases/crm/marketing-campaigns'),
    listCrmCampaigns: record('campaigns', () => ({ items: [], nextCursor: null })),
    getCrmCampaign: record('campaign', () => ({ id: 'cmp-1' })),
}));
jest.mock('@/app-layer/usecases/crm/campaign-revisions', () => ({
    ...jest.requireActual('@/app-layer/usecases/crm/campaign-revisions'),
    reviseCrmCampaign: record('revise', () => ({ campaign: { id: 'cmp-1' }, revision: { id: 'rev-1' }, unchanged, replayed })),
    previewCrmCampaign: record('preview', () => ({ revisionId: 'rev-1', revisionNumber: 1, language: 'bg', message: {} })),
    sendCrmCampaignTest: record('testSend', () => ({ campaign: { id: 'cmp-1' }, testSend: { id: 'tst-1' }, message: {}, replayed })),
}));
jest.mock('@/app-layer/usecases/crm/campaign-decisions', () => ({
    ...jest.requireActual('@/app-layer/usecases/crm/campaign-decisions'),
    freezeCrmCampaignAudience: record('freeze', () => ({ campaign: { id: 'cmp-1' }, decision: { id: 'dec-1' }, replayed })),
    decideCrmCampaign: record('decide', () => ({ campaign: { id: 'cmp-1' }, decision: { id: 'dec-2' }, replayed })),
    getCrmCampaignDetail: record('detail', () => ({ campaign: { id: 'cmp-1' } })),
    listCrmCampaignRecipients: record('recipients', () => ({ rows: [], nextCursor: null })),
}));
jest.mock('@/app-layer/usecases/crm/campaign-outcomes', () => ({
    ...jest.requireActual('@/app-layer/usecases/crm/campaign-outcomes'),
    getCrmCampaignDeliveryReport: record('report', () => ({ campaignId: 'cmp-1', reconciles: true })),
}));
jest.mock('@/app-layer/usecases/crm/campaign-dispatch', () => ({
    ...jest.requireActual('@/app-layer/usecases/crm/campaign-dispatch'),
    readCrmMarketingDispatchState: record('holdRead', () => ({ held: false })),
    releaseCrmMarketingDispatchHold: record('holdRelease', () => ({ held: false })),
}));

import { NextRequest } from 'next/server';
import { CrmCampaignDecisionKind } from '@prisma/client';
import { getPermissionsForRole } from '@/lib/permissions';
import { CRM_CAMPAIGN_PERSON_DECISIONS } from '@/lib/crm/campaign-lifecycle';
import { CRM_CAMPAIGN_PERSON_DECISION_VALUES } from '@/app-layer/schemas/crm/marketing.schemas';
import * as campaigns from '@/app/api/t/[tenantSlug]/crm/marketing/campaigns/route';
import * as campaign from '@/app/api/t/[tenantSlug]/crm/marketing/campaigns/[campaignId]/route';
import * as detail from '@/app/api/t/[tenantSlug]/crm/marketing/campaigns/[campaignId]/detail/route';
import * as revisions from '@/app/api/t/[tenantSlug]/crm/marketing/campaigns/[campaignId]/revisions/route';
import * as preview from '@/app/api/t/[tenantSlug]/crm/marketing/campaigns/[campaignId]/preview/route';
import * as testSends from '@/app/api/t/[tenantSlug]/crm/marketing/campaigns/[campaignId]/test-sends/route';
import * as freeze from '@/app/api/t/[tenantSlug]/crm/marketing/campaigns/[campaignId]/freeze/route';
import * as decisions from '@/app/api/t/[tenantSlug]/crm/marketing/campaigns/[campaignId]/decisions/route';
import * as recipients from '@/app/api/t/[tenantSlug]/crm/marketing/campaigns/[campaignId]/recipients/route';
import * as report from '@/app/api/t/[tenantSlug]/crm/marketing/campaigns/[campaignId]/report/route';
import * as hold from '@/app/api/t/[tenantSlug]/crm/marketing/dispatch-hold/route';
import * as holdRelease from '@/app/api/t/[tenantSlug]/crm/marketing/dispatch-hold/release/route';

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
const json = (url: string, method: string, body?: unknown, headers: Record<string, string> = {}) =>
    new NextRequest(`http://localhost${url}`, {
        method,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers: { 'content-type': 'application/json', ...headers },
    });
const slug = { params: Promise.resolve({ tenantSlug: 'acme' }) };
const cmp = { params: Promise.resolve({ tenantSlug: 'acme', campaignId: 'cmp-1' }) };
const base = '/api/t/acme/crm/marketing/campaigns';
const message = { expectedVersion: 1, subjectBg: 'Здравейте', subjectEn: 'Hello', bodyBg: 'Текст', bodyEn: 'Text' };

beforeEach(() => {
    calls.length = 0;
    replayed = false;
    unchanged = false;
    getTenantCtxMock.mockReset();
    getTenantCtxMock.mockResolvedValue(ctx());
});

describe('the request values', () => {
    it('name every step a person decides, and only those', () => {
        expect([...CRM_CAMPAIGN_PERSON_DECISION_VALUES].sort()).toEqual([...CRM_CAMPAIGN_PERSON_DECISIONS].sort());
        for (const kind of CRM_CAMPAIGN_PERSON_DECISIONS) expect(Object.values(CrmCampaignDecisionKind)).toContain(kind);
        for (const kind of ['FREEZE', 'REVISE', 'COMPLETE']) {
            expect(CRM_CAMPAIGN_PERSON_DECISION_VALUES as readonly string[]).not.toContain(kind);
        }
    });
});

describe('who may reach a campaign route', () => {
    it('asks crm.campaigns_manage before writing a message, test-sending or freezing', async () => {
        getTenantCtxMock.mockResolvedValue(ctx({ campaigns_manage: false }));
        const refused = [
            await revisions.POST(json(`${base}/cmp-1/revisions`, 'POST', { ...message, commandId: 'cmd-00001' }), cmp),
            await testSends.POST(json(`${base}/cmp-1/test-sends`, 'POST', { language: 'bg', commandId: 'cmd-00001' }), cmp),
            await freeze.POST(json(`${base}/cmp-1/freeze`, 'POST', { expectedVersion: 1, commandId: 'cmd-00001' }), cmp),
        ];
        expect(refused.map((r) => r.status)).toEqual([403, 403, 403]);
        expect(calls).toEqual([]);
    });

    it('admits an approver who holds no marketing key to the reads and the decisions, leaving the rest to the usecase', async () => {
        getTenantCtxMock.mockResolvedValue(ctx({ campaigns_manage: false, campaigns_approve: true }));
        const admitted = [
            await campaigns.GET(json(base, 'GET'), slug),
            await campaign.GET(json(`${base}/cmp-1`, 'GET'), cmp),
            await detail.GET(json(`${base}/cmp-1/detail`, 'GET'), cmp),
            await preview.GET(json(`${base}/cmp-1/preview?language=en`, 'GET'), cmp),
            await recipients.GET(json(`${base}/cmp-1/recipients`, 'GET'), cmp),
            await report.GET(json(`${base}/cmp-1/report`, 'GET'), cmp),
            await decisions.POST(json(`${base}/cmp-1/decisions`, 'POST', { kind: 'APPROVE', expectedVersion: 4, commandId: 'cmd-00001' }), cmp),
        ];
        expect(admitted.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200, 201]);
        expect(calls.map((c) => c.fn)).toEqual(['campaigns', 'campaign', 'detail', 'preview', 'recipients', 'report', 'decide']);
        expect(calls[5]).toMatchObject({ fn: 'report', args: [expect.anything(), 'cmp-1'] });
    });

    it('asks crm.view first for the reads and the decisions', async () => {
        getTenantCtxMock.mockResolvedValue(ctx({ view: false }));
        const refused = [
            await campaigns.GET(json(base, 'GET'), slug),
            await campaign.GET(json(`${base}/cmp-1`, 'GET'), cmp),
            await detail.GET(json(`${base}/cmp-1/detail`, 'GET'), cmp),
            await preview.GET(json(`${base}/cmp-1/preview?language=en`, 'GET'), cmp),
            await recipients.GET(json(`${base}/cmp-1/recipients`, 'GET'), cmp),
            await report.GET(json(`${base}/cmp-1/report`, 'GET'), cmp),
            await decisions.POST(json(`${base}/cmp-1/decisions`, 'POST', { kind: 'CANCEL', expectedVersion: 4, commandId: 'cmd-00001', code: 'OTHER' }), cmp),
        ];
        expect(refused.map((r) => r.status)).toEqual(refused.map(() => 403));
        expect(calls).toEqual([]);
    });
});

describe('the writes', () => {
    it('take the command id from the body or the Idempotency-Key header, and refuse a write with neither', async () => {
        expect((await revisions.POST(json(`${base}/cmp-1/revisions`, 'POST', message), cmp)).status).toBe(400);
        expect((await testSends.POST(json(`${base}/cmp-1/test-sends`, 'POST', { language: 'bg' }), cmp)).status).toBe(400);
        expect((await freeze.POST(json(`${base}/cmp-1/freeze`, 'POST', { expectedVersion: 1 }), cmp)).status).toBe(400);
        expect((await decisions.POST(json(`${base}/cmp-1/decisions`, 'POST', { kind: 'SUBMIT', expectedVersion: 2 }), cmp)).status).toBe(400);
        expect(calls).toEqual([]);

        const headers = { 'idempotency-key': 'key-00001' };
        expect((await revisions.POST(json(`${base}/cmp-1/revisions`, 'POST', message, headers), cmp)).status).toBe(201);
        expect(calls[0]).toMatchObject({ fn: 'revise', args: [expect.anything(), 'cmp-1', { ...message, commandId: 'key-00001' }] });
        expect((await testSends.POST(json(`${base}/cmp-1/test-sends`, 'POST', { language: 'en', commandId: 'cmd-00002' }, headers), cmp)).status).toBe(201);
        expect(calls[1]).toMatchObject({ fn: 'testSend', args: [expect.anything(), 'cmp-1', { language: 'en', commandId: 'cmd-00002' }] });
        expect((await freeze.POST(json(`${base}/cmp-1/freeze`, 'POST', { expectedVersion: 3 }, headers), cmp)).status).toBe(201);
        expect(calls[2]).toMatchObject({ fn: 'freeze', args: [expect.anything(), 'cmp-1', { expectedVersion: 3, commandId: 'key-00001' }] });
        expect(
            (await decisions.POST(json(`${base}/cmp-1/decisions`, 'POST', { kind: 'RETURN', expectedVersion: 5, code: 'CONTENT_CHANGES' }, headers), cmp)).status,
        ).toBe(201);
        expect(calls[3]).toMatchObject({
            fn: 'decide',
            args: [expect.anything(), 'cmp-1', { kind: 'RETURN', expectedVersion: 5, code: 'CONTENT_CHANGES', commandId: 'key-00001' }],
        });
        expect(calls).toHaveLength(4);
    });

    it('answer 200 for a replay, and for a message equal to the current one', async () => {
        replayed = true;
        expect((await revisions.POST(json(`${base}/cmp-1/revisions`, 'POST', { ...message, commandId: 'cmd-00001' }), cmp)).status).toBe(200);
        expect((await testSends.POST(json(`${base}/cmp-1/test-sends`, 'POST', { language: 'bg', commandId: 'cmd-00001' }), cmp)).status).toBe(200);
        expect((await freeze.POST(json(`${base}/cmp-1/freeze`, 'POST', { expectedVersion: 1, commandId: 'cmd-00001' }), cmp)).status).toBe(200);
        expect((await decisions.POST(json(`${base}/cmp-1/decisions`, 'POST', { kind: 'SUBMIT', expectedVersion: 2, commandId: 'cmd-00001' }), cmp)).status).toBe(200);
        replayed = false;
        unchanged = true;
        expect((await revisions.POST(json(`${base}/cmp-1/revisions`, 'POST', { ...message, commandId: 'cmd-00002' }), cmp)).status).toBe(200);
    });

    it('refuse a body naming a status, an author, a workspace, an audience or a step no person takes', async () => {
        for (const extra of [{ status: 'APPROVED' }, { authorUserId: 'user-9' }, { tenantId: 'tenant-B' }, { contentHash: 'x' }]) {
            expect((await revisions.POST(json(`${base}/cmp-1/revisions`, 'POST', { ...message, commandId: 'cmd-00001', ...extra }), cmp)).status).toBe(400);
        }
        for (const body of [
            { language: 'de', commandId: 'cmd-00001' },
            { language: 'bg', commandId: 'cmd-00001', testAddress: 'someone@else.test' },
            { language: 'bg', commandId: 'cmd-00001', personId: 'per-1' },
        ]) {
            expect((await testSends.POST(json(`${base}/cmp-1/test-sends`, 'POST', body), cmp)).status).toBe(400);
        }
        for (const body of [
            { expectedVersion: 1, commandId: 'cmd-00001', recipients: ['per-1'] },
            { expectedVersion: 1, commandId: 'cmd-00001', audienceHash: 'x' },
        ]) {
            expect((await freeze.POST(json(`${base}/cmp-1/freeze`, 'POST', body), cmp)).status).toBe(400);
        }
        for (const kind of ['FREEZE', 'REVISE', 'COMPLETE']) {
            expect((await decisions.POST(json(`${base}/cmp-1/decisions`, 'POST', { kind, expectedVersion: 1, commandId: 'cmd-00001' }), cmp)).status).toBe(400);
        }
        expect(
            (await decisions.POST(json(`${base}/cmp-1/decisions`, 'POST', { kind: 'APPROVE', expectedVersion: 1, commandId: 'cmd-00001', decidedByUserId: 'user-9' }), cmp))
                .status,
        ).toBe(400);
        expect(calls).toEqual([]);
    });
});

describe('the reads', () => {
    it('pass the preview language and the recipients page through, refusing a language the campaign does not have', async () => {
        expect((await preview.GET(json(`${base}/cmp-1/preview?language=bg&revisionId=rev-1&other=1`, 'GET'), cmp)).status).toBe(200);
        expect(calls[0]).toMatchObject({ fn: 'preview', args: [expect.anything(), 'cmp-1', { language: 'bg', revisionId: 'rev-1' }] });
        expect((await preview.GET(json(`${base}/cmp-1/preview?language=de`, 'GET'), cmp)).status).toBe(400);
        expect((await preview.GET(json(`${base}/cmp-1/preview`, 'GET'), cmp)).status).toBe(400);
        expect((await recipients.GET(json(`${base}/cmp-1/recipients?cursor=50`, 'GET'), cmp)).status).toBe(200);
        expect(calls[1]).toMatchObject({ fn: 'recipients', args: [expect.anything(), 'cmp-1', { cursor: '50' }] });
        expect((await campaigns.GET(json(`${base}?status=PENDING_APPROVAL`, 'GET'), slug)).status).toBe(200);
        expect(calls[2]).toMatchObject({ fn: 'campaigns', args: [expect.anything(), { status: 'PENDING_APPROVAL' }] });
        expect(calls).toHaveLength(3);
    });
});

describe('the campaign hold', () => {
    const holdUrl = '/api/t/acme/crm/marketing/dispatch-hold';

    it('is read by every CRM reader and released only by a sales manager', async () => {
        getTenantCtxMock.mockResolvedValue(ctx({ campaigns_manage: false, team_manage: false }));
        expect((await hold.GET(json(holdUrl, 'GET'), slug)).status).toBe(200);
        expect((await holdRelease.POST(json(`${holdUrl}/release`, 'POST', { expectedVersion: 2 }), slug)).status).toBe(403);
        expect(calls.map((c) => c.fn)).toEqual(['holdRead']);

        getTenantCtxMock.mockResolvedValue(ctx({ view: false }));
        expect((await hold.GET(json(holdUrl, 'GET'), slug)).status).toBe(403);
        expect(calls).toHaveLength(1);
    });

    it('takes the version read and nothing else', async () => {
        expect((await holdRelease.POST(json(`${holdUrl}/release`, 'POST', { expectedVersion: 2 }), slug)).status).toBe(200);
        expect(calls[0]).toMatchObject({ fn: 'holdRelease', args: [expect.anything(), { expectedVersion: 2 }] });
        for (const body of [{}, { expectedVersion: 2, holdCode: null }, { expectedVersion: 2, tenantId: 'tenant-B' }, { expectedVersion: 2, feedCursor: 9 }]) {
            expect((await holdRelease.POST(json(`${holdUrl}/release`, 'POST', body), slug)).status).toBe(400);
        }
        expect(calls).toHaveLength(1);
    });
});
