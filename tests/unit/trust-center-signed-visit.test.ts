/**
 * A signed agent at the public trust center (web-bot-auth 3.1 to 3.4): what
 * its signature changes, which is one count after the answer has gone, and
 * what it does not, which is everything the visitor is given.
 *
 * The real page and the real routes, with the real verifier. Only the network
 * and the database are faked, and `after()` hands its work to the test, so
 * "after the response" is an order the test can see.
 */
import { NextRequest } from 'next/server';

import { agentDirectoryResponse, agentHeaders, AGENT_DIRECTORY, AGENT_ORIGIN } from '../helpers/signed-agent';

const afterResponse: Array<() => Promise<void>> = [];
const afterMock = jest.fn((work: () => Promise<void>) => {
    afterResponse.push(work);
});
jest.mock('next/server', () => ({
    ...jest.requireActual('next/server'),
    after: (work: () => Promise<void>) => afterMock(work),
}));

const fetched: string[] = [];
const readDirectory = jest.fn(agentDirectoryResponse);
jest.mock('@/lib/web-bot-auth/directory-reader', () => {
    const actual = jest.requireActual('@/lib/web-bot-auth/directory-reader');
    return {
        ...actual,
        // A fresh cache per read, so each test sees its own fetches.
        keyDirectories: {
            read: (url: string, keyid: string) =>
                actual
                    .createKeyDirectories({
                        fetchImpl: (u: string) => {
                            fetched.push(u);
                            return readDirectory(u);
                        },
                    })
                    .read(url, keyid),
        },
    };
});

const countAgentVisit = jest.fn(async (..._a: unknown[]) => true);
jest.mock('@/lib/trust-center/agent-visits', () => ({ countAgentVisit: (...a: unknown[]) => countAgentVisit(...a) }));

const recorded: unknown[] = [];
jest.mock('@/lib/observability/integration-metrics', () => ({
    ...jest.requireActual('@/lib/observability/integration-metrics'),
    recordInboundSignature: (attrs: unknown) => recorded.push(attrs),
}));

const db = {
    trustCenter: { findFirst: jest.fn() },
    trustCenterDocument: { findFirst: jest.fn(), findMany: jest.fn(async () => [{ id: 'doc-1', label: 'SOC 2 report' }]) },
    trustCenterAccessRequest: { findUnique: jest.fn(async () => null as unknown), create: jest.fn(async (_a: unknown) => ({})), updateMany: jest.fn() },
    fileRecord: { findUnique: jest.fn() },
};
jest.mock('@/lib/prisma', () => ({
    get prisma() {
        return db;
    },
}));

let pageHeaders = new Headers();
jest.mock('next/headers', () => ({ headers: async () => pageHeaders }));
jest.mock('next-intl/server', () => ({ getTranslations: async () => (key: string) => key }));
jest.mock('@/app/trust/[slug]/GatedDocumentRequests', () => ({ GatedDocumentRequests: () => null }));

import { POST as requestAccess } from '@/app/api/trust/[slug]/access-request/route';
import { GET as download } from '@/app/api/trust/download/[token]/route';
import TrustCenterPage from '@/app/trust/[slug]/page';

const SITE = 'https://trust.inflect.example';
const PAGE = `${SITE}/trust/acme`;
const CENTER = {
    id: 'tc-1', tenantId: 't-1', slug: 'acme', enabled: true, indexable: false, ndaRequired: false, displayName: 'Acme', tagline: null,
    postureSummary: null, securityContact: null, publishedFrameworks: [], publishedDocuments: [], updatedAt: new Date('2026-12-01'),
};

const settle = async () => {
    for (const work of afterResponse.splice(0)) await work();
};
const openPage = async (headers: Record<string, string>, query: Record<string, string> = {}) => {
    pageHeaders = new Headers(headers);
    return TrustCenterPage({ params: Promise.resolve({ slug: 'acme' }), searchParams: Promise.resolve(query) });
};
const visit = { surface: 'trust_center_page' };

const APP_URL = process.env.APP_URL;
beforeEach(() => {
    process.env.APP_URL = SITE;
    jest.clearAllMocks();
    afterResponse.length = fetched.length = recorded.length = 0;
    db.trustCenter.findFirst.mockResolvedValue(CENTER);
    db.trustCenterDocument.findFirst.mockResolvedValue({ id: 'doc-1' });
});
afterAll(() => {
    if (APP_URL === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = APP_URL;
});

describe('the public page', () => {
    it('counts a verified agent once, by its operator, and only after the page is made', async () => {
        const signed = await openPage(await agentHeaders(PAGE));
        expect(fetched).toEqual([]);
        expect(countAgentVisit).not.toHaveBeenCalled();

        await settle();
        expect(fetched).toEqual([AGENT_DIRECTORY]);
        expect(countAgentVisit.mock.calls).toEqual([[{ slug: 'acme' }, AGENT_ORIGIN]]);
        expect(recorded).toEqual([{ ...visit, outcome: 'verified', reason: 'none' }]);

        // 3.4: the agent is given exactly what anybody is given.
        expect(JSON.stringify(signed)).toBe(JSON.stringify(await openPage({})));
    });

    it('does nothing at all for a request with no signature', async () => {
        await openPage({ 'user-agent': 'an ordinary browser' });
        expect(afterMock).not.toHaveBeenCalled();
        expect([fetched, recorded]).toEqual([[], []]);
    });

    it('counts no visit for a signature that is wrong or cannot be checked, and says which', async () => {
        await openPage(await agentHeaders(PAGE, -3600));
        await openPage(await agentHeaders('https://elsewhere.example/trust/acme'));
        await settle();
        readDirectory.mockResolvedValueOnce(new Response('', { status: 503 }));
        await openPage(await agentHeaders(PAGE));
        await settle();

        expect(countAgentVisit).not.toHaveBeenCalled();
        expect(recorded).toEqual([
            { ...visit, outcome: 'invalid', reason: 'expired' },
            { ...visit, outcome: 'invalid', reason: 'signature_mismatch' },
            { ...visit, outcome: 'unverified', reason: 'directory_unavailable' },
        ]);
    });

    it('judges the operator’s own address, whatever Host the request claims', async () => {
        await openPage({ ...(await agentHeaders('https://elsewhere.example/trust/acme')), host: 'elsewhere.example' });
        await settle();
        expect(countAgentVisit).not.toHaveBeenCalled();
        expect(recorded).toEqual([{ ...visit, outcome: 'invalid', reason: 'signature_mismatch' }]);
    });

    it('says it cannot check a signature over the query, which a page is never given as sent', async () => {
        const headers = await agentHeaders(`${PAGE}?ref=a%20b`);
        headers['signature-input'] = headers['signature-input'].replace('(', '("@query" ');
        await openPage(headers, { ref: 'a b' });
        expect(recorded).toEqual([{ ...visit, outcome: 'unverified', reason: 'unsupported_component' }]);
        expect(afterMock).not.toHaveBeenCalled();
    });

    it('verifies nothing on a deployment with no public https address of its own', async () => {
        delete process.env.APP_URL;
        await openPage(await agentHeaders(PAGE));
        expect(afterMock).not.toHaveBeenCalled();
        expect(recorded).toEqual([]);
    });

    it('reads no directory for a trust center that does not exist', async () => {
        db.trustCenter.findFirst.mockResolvedValue(null);
        await expect(openPage(await agentHeaders(PAGE))).rejects.toThrow();
        expect(afterMock).not.toHaveBeenCalled();
    });

    it('is unaffected when anything behind the count fails', async () => {
        const plain = JSON.stringify(await openPage({}));
        const headers = await agentHeaders(PAGE);

        afterMock.mockImplementationOnce(() => {
            throw new Error('`after` was called outside a request scope');
        });
        expect(JSON.stringify(await openPage(headers))).toBe(plain);

        readDirectory.mockRejectedValueOnce(new Error('ECONNRESET'));
        countAgentVisit.mockRejectedValueOnce(new Error('the database is away'));
        await openPage(headers);
        await openPage(headers);
        await expect(settle()).resolves.toBeUndefined();
        expect(countAgentVisit).toHaveBeenCalledTimes(1);
    });
});

describe('gated documents keep their access-request token', () => {
    const DOWNLOAD = `${SITE}/api/trust/download/ictc_a-guess`;
    const signedDownload = async () =>
        download(new NextRequest(DOWNLOAD, { headers: await agentHeaders(DOWNLOAD) }), { params: Promise.resolve({ token: 'ictc_a-guess' }) });

    it('a verified request with no token of its own reaches no file, and triggers no fetch', async () => {
        const res = await signedDownload();
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({ error: 'invalid_or_expired' });
        expect(db.fileRecord.findUnique).not.toHaveBeenCalled();
        expect(afterMock).not.toHaveBeenCalled();
    });

    it('a verified access request waits for a person, like any other, and is given no token', async () => {
        const url = `${SITE}/api/trust/acme/access-request`;
        const res = await requestAccess(
            new NextRequest(url, {
                method: 'POST',
                headers: { ...(await agentHeaders(url)), 'content-type': 'application/json' },
                body: JSON.stringify({ documentId: 'doc-1', requesterName: 'An agent', requesterEmail: 'agent@agent.example' }),
            }),
            { params: Promise.resolve({ slug: 'acme' }) },
        );
        await settle();

        // It IS verified, and that is all it gets.
        expect(countAgentVisit.mock.calls).toEqual([[{ slug: 'acme' }, AGENT_ORIGIN]]);
        expect(res.status).toBe(201);
        expect(await res.json()).toEqual({ status: 'REQUESTED' });
        expect(db.trustCenterAccessRequest.create.mock.calls[0][0]).toMatchObject({
            data: { status: 'REQUESTED', downloadTokenHash: null, grantedAt: null },
        });
    });

    it('a signed request for a document that is not offered triggers no fetch', async () => {
        db.trustCenterDocument.findFirst.mockResolvedValue(null);
        const url = `${SITE}/api/trust/acme/access-request`;
        const res = await requestAccess(
            new NextRequest(url, {
                method: 'POST',
                headers: { ...(await agentHeaders(url)), 'content-type': 'application/json' },
                body: JSON.stringify({ documentId: 'doc-9', requesterName: 'An agent', requesterEmail: 'agent@agent.example' }),
            }),
            { params: Promise.resolve({ slug: 'acme' }) },
        );
        expect(res.status).toBe(404);
        expect(afterMock).not.toHaveBeenCalled();
    });

    it('a verified request with a good token still meets the infected-file gate, and counts as a visit', async () => {
        db.trustCenterAccessRequest.findUnique.mockResolvedValue({
            id: 'req-1', status: 'APPROVED', expiresAt: null, downloadedAt: null,
            document: { fileRecordId: 'file-1', trustCenter: { enabled: true, tenant: { organization: null } } },
        });
        db.fileRecord.findUnique.mockResolvedValue({
            id: 'file-1', tenantId: 't-1', sha256: 'a'.repeat(64), storageProvider: 's3', pathKey: 'k', originalName: 'soc2.pdf',
            scanStatus: 'INFECTED', status: 'STORED', deletedAt: null,
        });

        expect((await signedDownload()).status).toBe(404);
        expect(db.trustCenterAccessRequest.updateMany).not.toHaveBeenCalled();
        await settle();
        expect(countAgentVisit.mock.calls).toEqual([[{ tenantId: 't-1' }, AGENT_ORIGIN]]);
    });
});
