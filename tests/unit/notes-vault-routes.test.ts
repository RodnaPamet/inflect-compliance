/**
 * The notes vault's routes with the usecase stubbed: the key each takes, what is
 * passed on and answered, the size of a body, and the request budget. The whole
 * import over a real database is `tests/integration/notes-vault-routes.test.ts`.
 */
const getTenantCtxMock = jest.fn();
jest.mock('@/app-layer/context', () => ({
    getTenantCtx: (params: unknown, req: unknown) => getTenantCtxMock(params, req),
}));

const denied = jest.fn(async (_entry: unknown) => ({ recorded: 'chain' as const, auditId: 'audit-x' }));
jest.mock('@/lib/audit', () => ({
    ...jest.requireActual('@/lib/audit'),
    appendAuditEntryOrQueue: (entry: unknown) => denied(entry),
}));

jest.mock('@/app-layer/usecases/notes-vault', () => ({
    readNotesVault: jest.fn(),
    deleteNotesVault: jest.fn(),
    startNotesImport: jest.fn(),
    addNotesBatch: jest.fn(),
    finishNotesImport: jest.fn(),
    cancelNotesImport: jest.fn(),
}));

import { NextRequest } from 'next/server';

import { DELETE, GET } from '@/app/api/t/[tenantSlug]/admin/notes-vault/route';
import { POST as START } from '@/app/api/t/[tenantSlug]/admin/notes-vault/import/route';
import { POST as BATCH } from '@/app/api/t/[tenantSlug]/admin/notes-vault/import/batches/route';
import { POST as FINISH } from '@/app/api/t/[tenantSlug]/admin/notes-vault/import/finish/route';
import { POST as CANCEL } from '@/app/api/t/[tenantSlug]/admin/notes-vault/import/cancel/route';
import * as usecase from '@/app-layer/usecases/notes-vault';
import { AppError, ConflictError } from '@/lib/errors/types';
import {
    NOTE_MAX_BYTES,
    NOTE_PATH_MAX_CHARS,
    NOTES_BATCH_MAX_REQUEST_BYTES,
    NOTES_PER_BATCH,
    NOTES_VAULT_MAX_FOLDERS,
    NOTES_VAULT_MAX_NOTES,
} from '@/lib/knowledge/notes-vault';
import { logger } from '@/lib/observability/logger';
import { API_MUTATION_LIMIT, clearAllRateLimits } from '@/lib/security/rate-limit';
import { makeRequestContext } from '../helpers/make-context';

type Handler = (req: NextRequest, args: { params: Promise<{ tenantSlug: string }> }) => Promise<Response>;
const ACTS = usecase as unknown as Record<string, jest.Mock>;

const ROUTES: ReadonlyArray<{ name: string; act: string; method: string; handler: Handler; leaf: string; body?: unknown; status: number }> = [
    { name: 'read', act: 'readNotesVault', method: 'GET', handler: GET as Handler, leaf: '', status: 200 },
    { name: 'delete', act: 'deleteNotesVault', method: 'DELETE', handler: DELETE as Handler, leaf: '', status: 200 },
    { name: 'start', act: 'startNotesImport', method: 'POST', handler: START as Handler, leaf: '/import', body: { folders: [''], expectedNotes: 1 }, status: 201 },
    { name: 'batch', act: 'addNotesBatch', method: 'POST', handler: BATCH as Handler, leaf: '/import/batches', body: { importId: 'i', sentBefore: 0, notes: [{ path: 'a.md', text: 'A' }] }, status: 200 },
    { name: 'finish', act: 'finishNotesImport', method: 'POST', handler: FINISH as Handler, leaf: '/import/finish', body: { importId: 'i', confirmRemoval: 3 }, status: 200 },
    { name: 'cancel', act: 'cancelNotesImport', method: 'POST', handler: CANCEL as Handler, leaf: '/import/cancel', body: { importId: 'i' }, status: 200 },
];
type Route = (typeof ROUTES)[number];
const WITH_BODY = ROUTES.filter((r) => r.body !== undefined);
const route = (name: string): Route => ROUTES.find((r) => r.name === name)!;

function call(r: Route, body: BodyInit | undefined = r.body === undefined ? undefined : JSON.stringify(r.body), headers: Record<string, string> = {}) {
    const init = { method: r.method, headers: new Headers(headers), ...(body === undefined ? {} : { body, duplex: 'half' }) };
    const req = new NextRequest(`http://localhost/api/t/acme/admin/notes-vault${r.leaf}`, init as ConstructorParameters<typeof NextRequest>[1]);
    return r.handler(req, { params: Promise.resolve({ tenantSlug: 'acme' }) });
}

beforeEach(() => {
    jest.clearAllMocks();
    getTenantCtxMock.mockResolvedValue(makeRequestContext('ADMIN'));
    for (const r of ROUTES) ACTS[r.act].mockResolvedValue({ answerOf: r.act });
});

describe.each(ROUTES)('$name', (r) => {
    it('passes the body on as it came and answers what the usecase answers', async () => {
        const res = await call(r);
        expect(res.status).toBe(r.status);
        expect(await res.json()).toEqual({ answerOf: r.act });
        expect(ACTS[r.act].mock.calls).toEqual([[expect.objectContaining({ tenantId: expect.any(String) }), ...(r.body === undefined ? [] : [r.body])]]);
    });

    it.each(['EDITOR', 'READER', 'AUDITOR', 'AI_ADMIN'])('refuses %s, and records it', async (role) => {
        getTenantCtxMock.mockResolvedValue(makeRequestContext(role));
        const res = await call(r);
        expect(res.status).toBe(403);
        expect(JSON.stringify(await res.json())).not.toContain('admin.manage');
        expect(ACTS[r.act]).not.toHaveBeenCalled();
        expect(denied).toHaveBeenCalledTimes(1);
        expect(denied.mock.calls[0][0]).toMatchObject({ action: 'AUTHZ_DENIED' });
        expect(JSON.stringify(denied.mock.calls[0][0])).toContain('admin.manage');
    });

    it('a refusal of the usecase keeps its status, its reason and its numbers', async () => {
        ACTS[r.act].mockRejectedValue(new ConflictError('Notes are missing before these ones. Send them in order.', { reason: 'BATCH_OUT_OF_ORDER', received: 25 }));
        const res = await call(r);
        expect(res.status).toBe(409);
        expect((await res.json()).error.details).toEqual({ reason: 'BATCH_OUT_OF_ORDER', received: 25 });
    });
});

it('a guard that does not answer is a 503 with its reason', async () => {
    ACTS.addNotesBatch.mockRejectedValue(new AppError('The notes could not be checked.', 'SERVICE_UNAVAILABLE', 503, true, { reason: 'NOTES_CHECK_UNAVAILABLE' }));
    const res = await call(route('batch'));
    expect(res.status).toBe(503);
    expect((await res.json()).error.details).toEqual({ reason: 'NOTES_CHECK_UNAVAILABLE' });
});

it('the read is kept in no cache', async () => {
    expect((await call(route('read'))).headers.get('cache-control')).toBe('no-store');
});

describe('the size of a body', () => {
    const FAR_TOO_LARGE = NOTES_BATCH_MAX_REQUEST_BYTES * 3;

    it.each(WITH_BODY)('$name: one that says it is too large is refused unread', async (r) => {
        const res = await call(r, JSON.stringify(r.body), { 'content-length': String(FAR_TOO_LARGE) });
        expect(res.status).toBe(413);
        expect((await res.json()).error).toMatchObject({ code: 'PAYLOAD_TOO_LARGE', details: { reason: 'REQUEST_TOO_LARGE' } });
        expect(ACTS[r.act]).not.toHaveBeenCalled();
    });

    it.each(WITH_BODY)('$name: one that does not say so is read no further than the limit', async (r) => {
        const chunk = new Uint8Array(64 * 1024).fill(0x20);
        let sent = 0;
        let cancelled = false;
        const body = new ReadableStream<Uint8Array>({
            pull(c) {
                if (sent >= FAR_TOO_LARGE) return c.close();
                sent += chunk.length;
                c.enqueue(chunk);
            },
            cancel() {
                cancelled = true;
            },
        });
        expect((await call(r, body)).status).toBe(413);
        expect(cancelled).toBe(true);
        expect(sent).toBeLessThan(NOTES_BATCH_MAX_REQUEST_BYTES + 4 * chunk.length);
        expect(ACTS[r.act]).not.toHaveBeenCalled();
    });

    it('a full batch of the largest notes passes, all quotes and line ends, with the longest names', async () => {
        const body = {
            importId: 'i'.repeat(36),
            sentBefore: 975,
            notes: Array.from({ length: NOTES_PER_BATCH }, () => ({ path: 'я'.repeat(NOTE_PATH_MAX_CHARS), text: '"\n'.repeat(NOTE_MAX_BYTES / 2) })),
        };
        expect((await call(route('batch'), JSON.stringify(body))).status).toBe(200);
        expect(ACTS.addNotesBatch.mock.calls[0][1]).toEqual(body);
    });

    it('a start with the most folders, all with the longest names, passes', async () => {
        const body = { folders: Array.from({ length: NOTES_VAULT_MAX_FOLDERS }, () => 'я'.repeat(NOTE_PATH_MAX_CHARS)), expectedNotes: 1 };
        expect((await call(route('start'), JSON.stringify(body))).status).toBe(201);
    });
});

it.each(WITH_BODY)('$name: a body that is not JSON is a 400, and none of it is answered or logged', async (r) => {
    const lines = (['info', 'warn', 'error'] as const).map((level) => jest.spyOn(logger, level));
    const res = await call(r, 'Ivan has been off since May');
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain('Ivan');
    const logged = JSON.stringify(lines.flatMap((spy) => spy.mock.calls));
    expect(logged).toContain('request failed 400');
    expect(logged).not.toContain('Ivan');
    expect(ACTS[r.act]).not.toHaveBeenCalled();
    lines.forEach((spy) => spy.mockRestore());
});

describe('the request budget', () => {
    const before = process.env.RATE_LIMIT_ENABLED;
    beforeEach(() => {
        process.env.RATE_LIMIT_ENABLED = '1';
        clearAllRateLimits();
    });
    afterEach(() => {
        if (before === undefined) delete process.env.RATE_LIMIT_ENABLED;
        else process.env.RATE_LIMIT_ENABLED = before;
        clearAllRateLimits();
    });
    const from = { 'x-forwarded-for': '203.0.113.7' };
    const status = async (name: string) => (await call(route(name), JSON.stringify(route(name).body), from)).status;

    it('holds the largest import, says how long to wait after it, and still lets it be cancelled', async () => {
        const batches = NOTES_VAULT_MAX_NOTES / NOTES_PER_BATCH;
        expect(await status('start')).toBe(201);
        for (let i = 0; i < batches; i++) expect(await status('batch')).toBe(200);
        expect(await status('finish')).toBe(200);

        for (let used = batches + 2; used < API_MUTATION_LIMIT.maxAttempts; used++) expect(await status('batch')).toBe(200);
        const over = await call(route('batch'), JSON.stringify(route('batch').body), from);
        expect(over.status).toBe(429);
        expect(Number(over.headers.get('retry-after'))).toBeGreaterThan(0);
        expect((await over.json()).error).toMatchObject({ code: 'RATE_LIMITED', retryAfterSeconds: expect.any(Number) });
        expect(await status('cancel')).toBe(200);
    });
});
