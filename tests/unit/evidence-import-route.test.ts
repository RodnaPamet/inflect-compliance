/**
 * `POST /api/t/:tenantSlug/evidence/imports`: what a request may bring, and
 * what reaches the import from it.
 *
 * The archive's default control links every record the import creates, so it
 * takes the rule every evidence-to-control link takes: the coarse write tier AND
 * `controls.edit` (#4326, owner decision). It is asked when the REQUEST is made,
 * before the archive is stored; the job asks it again as it runs
 * (tests/integration/archive-import.test.ts).
 */
import { NextRequest } from 'next/server';
import { strictMock } from '../helpers/strict-mock';
import { getPermissionsForRole } from '@/lib/permissions';

const getTenantCtxMock = jest.fn();
const enqueueMock = jest.fn();
const writeMock = jest.fn();
const createMock = jest.fn();
const unfinishedMock = jest.fn();

jest.mock('@/app-layer/context', () => ({ __esModule: true, getTenantCtx: (...a: unknown[]) => getTenantCtxMock(...a) }));
jest.mock('@/app-layer/jobs/queue', () => ({ __esModule: true, enqueue: (...a: unknown[]) => enqueueMock(...a) }));
jest.mock('@/lib/storage', () => ({
    __esModule: true,
    ...jest.requireActual('@/lib/storage'),
    getStorageProvider: () => ({ name: 'local', write: (...a: unknown[]) => writeMock(...a) }),
}));
jest.mock('@/app-layer/repositories/FileRepository', () => ({
    __esModule: true,
    FileRepository: { createPending: jest.fn(async () => ({ id: 'fr-1' })), markStored: jest.fn(async () => undefined) },
}));
jest.mock('@/app-layer/repositories/EvidenceRepository', () => ({
    __esModule: true,
    EvidenceRepository: { filterExistingControlIds: jest.fn(async (_db: unknown, _ctx: unknown, ids: string[]) => new Set(ids.filter((id) => id !== 'gone'))) },
}));
jest.mock('@/lib/db-context', () => {
    const run = (_ctx: unknown, fn: (db: unknown) => unknown) => fn({ archiveImport: { create: createMock, count: unfinishedMock } });
    return { __esModule: true, ...jest.requireActual('@/lib/db-context'), runInTenantContext: run, runInTenantReadContext: run };
});

// The AUTHZ_DENIED row. `strictMock`: `@/lib/audit` is a guarded barrel.
const mockAppendAuditEntryOrQueue = jest.fn(async (_entry: unknown) => ({ recorded: 'chain' as const, auditId: 'audit-x' }));
jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntryOrQueue: (entry: unknown) => mockAppendAuditEntryOrQueue(entry),
    }),
);

import { POST } from '@/app/api/t/[tenantSlug]/evidence/imports/route';

const EDITOR = getPermissionsForRole('EDITOR');
const editor = {
    tenantId: 't1',
    userId: 'editor-1',
    role: 'EDITOR',
    requestId: 'req-1',
    permissions: { canRead: true, canWrite: true, canAdmin: false, canAudit: false, canExport: true },
    appPermissions: EDITOR,
};
const editorWithoutControlsEdit = { ...editor, userId: 'custom-1', appPermissions: { ...EDITOR, controls: { ...EDITOR.controls, edit: false } } };

const zip = (name = 'bundle.zip', type = 'application/zip', bytes = [0x50, 0x4b, 3, 4]) => new File([new Uint8Array(bytes)], name, { type });
function post(fields: Record<string, string>, file: File | null = zip()) {
    const form = new FormData();
    if (file) form.append('file', file);
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    return POST(new NextRequest('https://x.test/api/t/acme/evidence/imports', { method: 'POST', body: form }), { params: Promise.resolve({ tenantSlug: 'acme' }) });
}
/** What the import's row was made with. */
const asked = () => {
    const { importOptions, ...data } = createMock.mock.calls[0][0].data as { importOptions: string };
    return { ...data, options: JSON.parse(importOptions) as unknown };
};

beforeEach(() => {
    jest.clearAllMocks();
    getTenantCtxMock.mockResolvedValue(editor);
    createMock.mockImplementation(async ({ data }: { data: object }) => ({ id: 'imp-1', status: 'WAITING', importedCount: 0, skippedCount: 0, erroredCount: 0, ...data }));
    writeMock.mockResolvedValue({ sha256: 'abc', sizeBytes: 4 });
    enqueueMock.mockResolvedValue({ id: 'job-1' });
    unfinishedMock.mockResolvedValue(0);
});

it('stores the archive, answers with the import and queues its one job', async () => {
    const res = await post({ controlId: 'ctrl-42', folder: 'Q1 Audit', category: 'Policy', retentionUntil: '2031-01-31' });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ jobId: 'imp-1', state: 'waiting', status: 'queued', sizeBytes: 4 });
    expect(asked()).toMatchObject({
        tenantId: 't1', importKind: 'EVIDENCE', startedByUserId: 'editor-1', apiKeyId: null, archiveFileRecordId: 'fr-1', archiveName: 'bundle.zip',
        options: { controlId: 'ctrl-42', folder: 'Q1 Audit', category: 'Policy', retentionUntil: '2031-01-31' },
    });
    expect(enqueueMock.mock.calls).toEqual([['evidence-import', { tenantId: 't1', importId: 'imp-1' }, { jobId: 'evidence-import-imp-1' }]]);
});

it('leaves out what the person left empty', async () => {
    await post({ controlId: '', folder: '' });
    expect(asked()).toMatchObject({ options: {} });
});

it('carries the key a request was made with, so the job acts as the key (#4369)', async () => {
    getTenantCtxMock.mockResolvedValue({ ...editor, apiKeyId: 'key-1' });
    await post({});
    expect(asked()).toMatchObject({ startedByUserId: 'editor-1', apiKeyId: 'key-1' });
});

it('is taken though the queue does not answer: a later look asks again', async () => {
    enqueueMock.mockRejectedValue(new Error('redis is away'));
    expect((await post({})).status).toBe(202);
});

describe('refused before the archive is stored', () => {
    afterEach(() => {
        expect(writeMock).not.toHaveBeenCalled();
        expect(enqueueMock).not.toHaveBeenCalled();
    });

    it('a default control for a role without controls.edit: 403 and an AUTHZ_DENIED row', async () => {
        getTenantCtxMock.mockResolvedValue(editorWithoutControlsEdit);
        const res = await post({ controlId: 'ctrl-42' });
        expect(res.status).toBe(403);
        expect((await res.json()).error.details).toEqual({ reason: 'CONTROL_LINKS_NOT_PERMITTED' });
        expect(mockAppendAuditEntryOrQueue).toHaveBeenCalledTimes(1);
        expect(mockAppendAuditEntryOrQueue.mock.calls[0][0]).toMatchObject({
            action: 'AUTHZ_DENIED', tenantId: 't1', userId: 'custom-1',
            detailsJson: expect.objectContaining({ permissionKeys: ['controls.edit'], method: 'POST', path: '/api/t/[tenantSlug]/evidence/imports' }),
        });
    });

    it('a control the workspace does not have', async () => {
        expect((await post({ controlId: 'gone' })).status).toBe(400);
    });

    it('a role that may not upload evidence', async () => {
        getTenantCtxMock.mockResolvedValue({ ...editor, appPermissions: getPermissionsForRole('READER') });
        expect((await post({})).status).toBe(403);
    });

    it.each<[string, File | null, number]>([
        ['no file', null, 400],
        ['an empty one', zip('a.zip', 'application/zip', []), 400],
        ['another kind of file', zip('a.pdf'), 415],
        ['a ZIP by name only', zip('a.zip', 'application/pdf'), 415],
    ])('%s', async (_label, file, status) => {
        expect((await post({}, file)).status).toBe(status);
    });

    it('a retention date that is none', async () => {
        expect((await post({ retentionUntil: 'soon' })).status).toBe(400);
    });
});

it('lets a role without controls.edit import with no default control', async () => {
    getTenantCtxMock.mockResolvedValue(editorWithoutControlsEdit);
    expect((await post({ folder: 'Q1 Audit' })).status).toBe(202);
    expect(mockAppendAuditEntryOrQueue).not.toHaveBeenCalled();
});
