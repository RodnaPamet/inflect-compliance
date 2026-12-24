/**
 * The two starting-facts routes (agent memory, D-MEM-12): the key they take,
 * the strict body, and what each answer of the usecase becomes on the wire.
 * What the usecase decides is in
 * `tests/integration/agent-memory-starting-facts.test.ts`.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const getTenantCtxMock = jest.fn<any, [unknown, unknown]>();
jest.mock('@/app-layer/context', () => ({
    getTenantCtx: (params: unknown, req: unknown) => getTenantCtxMock(params, req),
}));

const denied = jest.fn(async (_entry: unknown) => ({ recorded: 'chain' as const, auditId: 'audit-x' }));
jest.mock('@/lib/audit', () => ({
    ...jest.requireActual('@/lib/audit'),
    appendAuditEntryOrQueue: (entry: unknown) => denied(entry),
    appendAuditEntry: jest.fn(async () => ({ id: 'audit-x', entryHash: 'hash-x', previousHash: null })),
}));

const addMock = jest.fn();
const previewMock = jest.fn();
jest.mock('@/app-layer/usecases/agent-memory', () => ({
    // The real schemas: the strict body is half of what this file proves.
    ...jest.requireActual('@/app-layer/usecases/agent-memory'),
    addStartingFacts: (...args: unknown[]) => addMock(...args),
    previewStartingFacts: (...args: unknown[]) => previewMock(...args),
}));

import { NextRequest } from 'next/server';
import type { Role } from '@prisma/client';

import { POST as CONFIRM } from '@/app/api/t/[tenantSlug]/admin/agents/[agentId]/memories/starting-facts/route';
import { POST as PREVIEW } from '@/app/api/t/[tenantSlug]/admin/agents/[agentId]/memories/starting-facts/preview/route';
import { AppError, ConflictError } from '@/lib/errors/types';
import { makeRequestContext } from '../helpers/make-context';

const PATH = '/api/t/acme/admin/agents/ag-1/memories/starting-facts';
const args = { params: Promise.resolve({ tenantSlug: 'acme', agentId: 'ag-1' }) };
const post = (path: string, body: unknown) =>
    new NextRequest(`http://localhost${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: typeof body === 'string' ? body : JSON.stringify(body),
    });
const confirm = (body: unknown) => CONFIRM(post(PATH, body), args);
const preview = (body: unknown) => PREVIEW(post(`${PATH}/preview`, body), args);

const LIST = { category: 'FACT', facts: [{ text: 'Access reviews run quarterly.' }] };
const BODY = { ...LIST, profileVersion: 2, peopleConfirmed: true };
const PREVIEWED = {
    agentId: 'ag-1',
    profileVersion: 2,
    category: 'FACT',
    retentionDays: 90,
    expiresAt: '2027-03-24T00:00:00.000Z',
    facts: [{ outcome: 'ACCEPTED', text: LIST.facts[0].text, namesMember: false, memberName: null }],
    accepted: 1,
    free: 500,
    fits: true,
};
const added = (n: number, alreadyHeld = 0) => ({ status: 'ADDED', added: n, alreadyHeld, expiresAt: PREVIEWED.expiresAt });

const as = (role: Role) => getTenantCtxMock.mockResolvedValue(makeRequestContext(role));

beforeEach(() => {
    jest.clearAllMocks();
    as('AI_ADMIN');
    addMock.mockResolvedValue(added(1));
    previewMock.mockResolvedValue(PREVIEWED);
});

describe('what comes back', () => {
    it('the preview is a 200 with the usecase’s answer, asked for the agent in the path', async () => {
        const res = await preview(LIST);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual(PREVIEWED);
        expect(previewMock.mock.calls[0].slice(1)).toEqual(['ag-1', LIST]);
        expect(addMock).not.toHaveBeenCalled();
    });

    it('201 when a fact was added', async () => {
        const res = await confirm(BODY);
        expect(res.status).toBe(201);
        expect(await res.json()).toEqual(added(1));
        expect(addMock.mock.calls[0].slice(1)).toEqual(['ag-1', BODY]);
    });

    it('200 when the agent held every one of them', async () => {
        addMock.mockResolvedValue(added(0, 1));
        const res = await confirm(BODY);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual(added(0, 1));
    });

    it('409 with the new preview when something moved', async () => {
        const now = { ...PREVIEWED, profileVersion: 3 };
        addMock.mockResolvedValue({ status: 'CHANGED', preview: now });
        const res = await confirm(BODY);
        expect(res.status).toBe(409);
        expect(await res.json()).toEqual({ reason: 'STARTING_FACTS_CHANGED', preview: now });
    });

    it('a refusal of the usecase keeps its status and its reason', async () => {
        const refusal: AppError = new ConflictError('Agent memory is off for this workspace.', { reason: 'WORKSPACE_MEMORY_OFF' });
        addMock.mockRejectedValue(refusal);
        previewMock.mockRejectedValue(refusal);
        for (const res of [await confirm(BODY), await preview(LIST)]) {
            expect(res.status).toBe(409);
            expect(JSON.stringify(await res.json())).toContain('WORKSPACE_MEMORY_OFF');
        }
    });
});

describe('the body is strict', () => {
    const facts = (n: number) => Array.from({ length: n }, (_, i) => ({ text: `Fact ${i}.` }));

    it.each([
        ['an unknown key', { tenantId: 'other' }],
        ['a retention', { retentionDays: 30 }],
        ['an unknown key on a fact', { facts: [{ text: 'x', subjectUserId: 'u-1' }] }],
        ['51 facts', { facts: facts(51) }],
        ['no fact', { facts: [] }],
        ['a kind off the list', { category: 'HEALTH' }],
    ])('both answer 400 to %s', async (_label, over) => {
        expect((await confirm({ ...BODY, ...over })).status).toBe(400);
        expect((await preview({ ...LIST, ...over })).status).toBe(400);
        expect(addMock).not.toHaveBeenCalled();
        expect(previewMock).not.toHaveBeenCalled();
    });

    it.each([
        ['peopleConfirmed false', { peopleConfirmed: false }],
        ['peopleConfirmed missing', { peopleConfirmed: undefined }],
        ['no version', { profileVersion: undefined }],
    ])('the confirm answers 400 to %s', async (_label, over) => {
        expect((await confirm({ ...BODY, ...over })).status).toBe(400);
        expect(addMock).not.toHaveBeenCalled();
    });

    it('the preview takes no confirmation', async () => {
        expect((await preview(BODY)).status).toBe(400);
        expect(previewMock).not.toHaveBeenCalled();
    });

    it('50 facts pass', async () => {
        expect((await confirm({ ...BODY, facts: facts(50) })).status).toBe(201);
    });

    it('a refused body does not send its text back', async () => {
        const res = await confirm({ ...BODY, facts: [{ text: 'The vault code is on the door.', extra: 1 }] });
        expect(res.status).toBe(400);
        expect(JSON.stringify(await res.json())).not.toContain('vault code');
    });
});

describe('the key', () => {
    it.each(['EDITOR', 'READER', 'AUDITOR'] as const)('%s is refused at both, the refusal is recorded and names no key', async (role) => {
        as(role);
        for (const res of [await confirm(BODY), await preview(LIST)]) {
            expect(res.status).toBe(403);
            expect(JSON.stringify(await res.json())).not.toContain('agent_memory');
        }
        expect(addMock).not.toHaveBeenCalled();
        expect(previewMock).not.toHaveBeenCalled();
        expect(denied).toHaveBeenCalledTimes(2);
        for (const [entry] of denied.mock.calls) {
            expect(entry).toMatchObject({ action: 'AUTHZ_DENIED' });
            expect(JSON.stringify(entry)).toContain('agent_memory.manage');
        }
    });

    it('a role that reads memories and does not manage them is refused', async () => {
        const ctx = makeRequestContext('ADMIN');
        getTenantCtxMock.mockResolvedValue({
            ...ctx,
            appPermissions: { ...ctx.appPermissions!, agent_memory: { recall: true, view: true, manage: false } },
        });
        expect((await confirm(BODY)).status).toBe(403);
        expect((await preview(LIST)).status).toBe(403);
    });

    it.each(['OWNER', 'ADMIN', 'AI_ADMIN'] as const)('%s is admitted', async (role) => {
        as(role);
        expect((await confirm(BODY)).status).toBe(201);
        expect((await preview(LIST)).status).toBe(200);
    });
});
