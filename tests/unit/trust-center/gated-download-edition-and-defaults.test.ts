/**
 * Public trust-center gated access, the arms a visitor's input or the
 * workspace's edition decide: a missing slug lists nothing, a company is kept
 * (cut to 200 characters), the clock defaults to now, and a download token
 * serves nothing (and is not spent) once the workspace's organization is on the
 * audit edition, while a workspace with no organization still serves.
 */
jest.mock('@/lib/prisma', () => ({
    prisma: {
        trustCenter: { findFirst: jest.fn() },
        trustCenterDocument: { findFirst: jest.fn(), findMany: jest.fn() },
        trustCenterAccessRequest: { create: jest.fn(), findUnique: jest.fn(), updateMany: jest.fn() },
    },
}));

import { prisma } from '@/lib/prisma';
import {
    listPublicTrustCenterDocuments,
    requestTrustCenterAccess,
    resolveDownloadToken,
    spendDownloadToken,
} from '@/lib/trust-center/gated';

const m = prisma as unknown as {
    trustCenter: { findFirst: jest.Mock };
    trustCenterDocument: { findFirst: jest.Mock; findMany: jest.Mock };
    trustCenterAccessRequest: { create: jest.Mock; findUnique: jest.Mock; updateMany: jest.Mock };
};

const FIXED_NOW = new Date('2026-12-01T09:00:00.000Z');

function approvedRequest(tenant: unknown, over: Record<string, unknown> = {}) {
    return {
        id: 'req-9',
        status: 'APPROVED',
        expiresAt: new Date('2026-12-08T00:00:00.000Z'),
        downloadedAt: null,
        document: { fileRecordId: 'file-1', trustCenter: { enabled: true, tenant } },
        ...over,
    };
}

beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers({ now: FIXED_NOW });
    m.trustCenter.findFirst.mockResolvedValue({ id: 'tc-1', tenantId: 'T1', ndaRequired: false });
    m.trustCenterDocument.findFirst.mockResolvedValue({ id: 'doc-1' });
    m.trustCenterAccessRequest.create.mockResolvedValue({ id: 'req-1' });
});

afterEach(() => {
    jest.useRealTimers();
});

describe('listPublicTrustCenterDocuments', () => {
    it('lists nothing, and reads no document, for a missing or disabled slug', async () => {
        m.trustCenter.findFirst.mockResolvedValue(null);
        await expect(listPublicTrustCenterDocuments('nope')).resolves.toEqual([]);
        expect(m.trustCenterDocument.findMany).not.toHaveBeenCalled();
    });
});

describe('requestTrustCenterAccess', () => {
    it('keeps the company, cut to 200 characters, and stamps the NDA at the current time by default', async () => {
        const company = `Example Holdings ${'x'.repeat(300)}`;
        const result = await requestTrustCenterAccess('acme', 'doc-1', {
            requesterName: 'Maria',
            requesterEmail: '  Maria@Example.com ',
            company,
            ndaAccepted: true,
        });
        expect(result).toEqual({ status: 'REQUESTED' });
        const data = m.trustCenterAccessRequest.create.mock.calls[0][0].data;
        expect(data.company).toBe(company.slice(0, 200));
        expect(data.company).toHaveLength(200);
        expect(data.requesterEmail).toBe('maria@example.com');
        expect(data.ndaSignedAt).toEqual(FIXED_NOW);
    });
});

describe('resolveDownloadToken and the workspace edition', () => {
    it('serves nothing for a workspace whose organization moved to the audit edition', async () => {
        m.trustCenterAccessRequest.findUnique.mockResolvedValue(
            approvedRequest({ organization: { productEdition: 'AUDIT' } }),
        );
        await expect(resolveDownloadToken('ictc_abc')).resolves.toBeNull();
        expect(m.trustCenterAccessRequest.updateMany).not.toHaveBeenCalled();
    });

    it('serves a workspace on the compliance edition', async () => {
        m.trustCenterAccessRequest.findUnique.mockResolvedValue(
            approvedRequest({ organization: { productEdition: 'COMPLIANCE' } }),
        );
        await expect(resolveDownloadToken('ictc_abc')).resolves.toEqual({ fileRecordId: 'file-1', accessRequestId: 'req-9' });
    });

    it('serves a workspace with no organization, and one whose tenant was not read', async () => {
        m.trustCenterAccessRequest.findUnique.mockResolvedValue(approvedRequest({ organization: null }));
        await expect(resolveDownloadToken('ictc_abc')).resolves.toEqual({ fileRecordId: 'file-1', accessRequestId: 'req-9' });
        m.trustCenterAccessRequest.findUnique.mockResolvedValue(approvedRequest(null));
        await expect(resolveDownloadToken('ictc_abc')).resolves.toEqual({ fileRecordId: 'file-1', accessRequestId: 'req-9' });
    });

    it('measures expiry against the current time by default', async () => {
        m.trustCenterAccessRequest.findUnique.mockResolvedValue(
            approvedRequest({ organization: null }, { expiresAt: new Date('2026-12-01T08:59:59.000Z') }),
        );
        await expect(resolveDownloadToken('ictc_abc')).resolves.toBeNull();
    });
});

describe('spendDownloadToken', () => {
    it('stamps the download at the current time by default', async () => {
        m.trustCenterAccessRequest.updateMany.mockResolvedValue({ count: 1 });
        await expect(spendDownloadToken('req-9')).resolves.toBe(true);
        expect(m.trustCenterAccessRequest.updateMany).toHaveBeenCalledWith({
            where: { id: 'req-9', downloadedAt: null },
            data: { downloadedAt: FIXED_NOW },
        });
    });
});
