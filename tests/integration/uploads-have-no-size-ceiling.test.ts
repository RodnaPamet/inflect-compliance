/**
 * The deployment's `FILE_MAX_SIZE_BYTES` no longer refuses evidence, a new
 * version of it or an assessment's file, whole or in pieces. An empty file is
 * still refused, in words.
 */
import type { PrismaClient } from '@prisma/client';

import { freshBytes, openTestStore, openWorkspace, removeWorkspaces, sendParts, start, type TestStore, type Workspace } from '../helpers/pieces-fixture';
import { prismaTestClient } from '../helpers/db';
import { finishStoredUpload } from '@/app-layer/services/stored-upload-finish';
import { replaceEvidenceFile, uploadEvidenceFile } from '@/app-layer/usecases/evidence';
import { STAFF_UPLOADS } from '@/app-layer/services/stored-upload-purposes';
import { completeStoredUpload } from '@/app-layer/usecases/stored-uploads';
import type { RequestContext } from '@/app-layer/types';
import { FILE_MAX_SIZE_BYTES } from '@/lib/storage';

jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: jest.fn(async () => ({ id: 'job' })) }));
jest.mock('@/env', () => {
    const { env } = jest.requireActual('@/env') as { env: Record<string, unknown> };
    return { env: new Proxy(env, { get: (all, name: string) => (name === 'FILE_MAX_SIZE_BYTES' ? 100 : all[name]) }) };
});

const prisma: PrismaClient = prismaTestClient();
const file = (bytes: number) => new File([new Uint8Array(freshBytes(bytes))], 'log.pdf', { type: 'application/pdf' });
let store: TestStore;
let workspace: Workspace;
let ctx: RequestContext;

beforeAll(async () => {
    store = await openTestStore('local', `/tmp/no-ceiling-${process.pid}`);
    workspace = await openWorkspace(prisma, `no-ceiling-${process.pid}`);
    ctx = await workspace.member('editor');
});
afterAll(async () => {
    await removeWorkspaces(prisma, [workspace.id]);
    await store.close();
    await prisma.$disconnect();
});

it('takes evidence and its next version above the ceiling', async () => {
    expect(FILE_MAX_SIZE_BYTES).toBe(100);
    const evidence = await uploadEvidenceFile(ctx, file(1000), { title: 'Large' });
    await expect(replaceEvidenceFile(ctx, evidence.id, file(2000))).resolves.toBeTruthy();
});

it('takes a file in pieces above the ceiling', async () => {
    const bytes = freshBytes(3000);
    const upload = await start(ctx, bytes, { details: { title: 'In pieces' } });
    await sendParts(ctx, upload, bytes);
    await completeStoredUpload(ctx, STAFF_UPLOADS, upload.id);
    await expect(finishStoredUpload({ tenantId: workspace.id, uploadId: upload.id })).resolves.toEqual({ outcome: 'DONE' });
});

it('refuses an empty file in words', async () => {
    await expect(uploadEvidenceFile(ctx, file(0), {})).rejects.toMatchObject({ status: 400, message: 'The file is empty.', details: { reason: 'EMPTY_FILE' } });
});
