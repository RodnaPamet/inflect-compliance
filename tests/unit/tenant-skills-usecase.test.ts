/**
 * The tenant-skill lifecycle usecase (#3680, #3778) against a fake
 * transaction, for the refusals and stamps the DB-backed suite
 * (`tests/integration/tenant-skills.test.ts`) does not reach: each key's
 * refusal, each text and record refusal by name, every conditional claim that
 * lost a race, the unique-index fall-backs, and the review surface's views of
 * a refused or unmountable version.
 *
 * The mount gate's own rules (`tenant-skill.ts`) are mocked: their verdicts
 * are inputs here, and `tests/unit/agentic/tenant-skill-mount-gate.test.ts`
 * holds the rules themselves.
 */
import { Prisma } from '@prisma/client';

import { makeRequestContext } from '../helpers/make-context';
import type { RequestContext } from '@/app-layer/types';
import { AppError } from '@/lib/errors/types';
import { SkillLoadError, SkillTextRefusedError } from '@/lib/agentic/flue/skills';
import { skillContentHash } from '@/lib/agentic/flue/skills/evaluation-record';

const mockDb = {
    tenantSkill: { findFirst: jest.fn(), create: jest.fn(), findMany: jest.fn() },
    tenantSkillVersion: { findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), updateMany: jest.fn() },
    tenantMembership: { findMany: jest.fn() },
    $executeRawUnsafe: jest.fn(),
};

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: (_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockDb),
}));
jest.mock('@/lib/db/rls-middleware', () => ({
    runInTenantContext: (_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockDb),
}));

const mockLogEvent = jest.fn();
jest.mock('@/app-layer/events/audit', () => ({
    logEvent: (...args: unknown[]) => mockLogEvent(...args),
}));

const mockRecordReview = jest.fn();
jest.mock('@/lib/observability/integration-metrics', () => ({
    recordTenantSkillReview: (...args: unknown[]) => mockRecordReview(...args),
    recordTenantSkillMount: jest.fn(),
}));

const mockGetDef = jest.fn();
const mockListDefs = jest.fn();
jest.mock('@/lib/agentic/workflow-registry', () => ({
    getWorkflowDefinition: (...args: unknown[]) => mockGetDef(...args),
    listWorkflowDefinitions: (...args: unknown[]) => mockListDefs(...args),
}));

const mockRepositoryNames = jest.fn();
const mockOverBudget = jest.fn();
jest.mock('@/lib/agentic/flue/skills/resolve', () => ({
    repositorySkillNames: (...args: unknown[]) => mockRepositoryNames(...args),
    workflowsOverBudget: (...args: unknown[]) => mockOverBudget(...args),
}));

const mockMountable = jest.fn();
const mockEvaluate = jest.fn();
const mockAsLoaded = jest.fn();
jest.mock('@/lib/agentic/flue/skills/tenant-skill', () => ({
    checkTenantSkillMountable: (...args: unknown[]) => mockMountable(...args),
    evaluateTenantRecord: (...args: unknown[]) => mockEvaluate(...args),
    tenantSkillAsLoaded: (...args: unknown[]) => mockAsLoaded(...args),
}));

import {
    approveTenantSkillVersion,
    assertMayAuthorSkills,
    assertMayReadTenantSkill,
    assertMayReviewSkills,
    attachTenantSkillEvaluation,
    attachableWorkflows,
    createTenantSkill,
    createTenantSkillVersion,
    getTenantSkill,
    listTenantSkillSummaries,
    rejectTenantSkillVersion,
    retireTenantSkillVersion,
    submitTenantSkillVersion,
    tenantCatalogueEntries,
    type TenantSkillSummary,
} from '@/app-layer/usecases/tenant-skills';

// ─── Fixtures ────────────────────────────────────────────────────────

function ctxWith(keys: { author?: boolean; review?: boolean }, overrides: Partial<RequestContext> = {}): RequestContext {
    const base = makeRequestContext('ADMIN', { tenantId: 't1', ...overrides });
    return {
        ...base,
        appPermissions: {
            ...base.appPermissions,
            admin: {
                ...base.appPermissions.admin,
                agent_skill_author: keys.author === true,
                agent_skill_review: keys.review === true,
            },
        },
    };
}

const author = () => ctxWith({ author: true }, { userId: 'author-1' });
const reviewer = () => ctxWith({ review: true }, { userId: 'rev-1' });

const TEXT = {
    description: 'Reads the risk register',
    instructions: 'Read every risk.',
    license: 'CC-BY-4.0',
    sourceRef: 'https://example.test/method',
    workflowKeys: ['wf-a'],
};

/** A version as `TENANT_SKILL_MOUNT_SELECT` reads it. */
function versionRow(over: Record<string, unknown> = {}) {
    return {
        id: 'v1',
        version: 1,
        description: 'Reads the risk register',
        instructions: 'Read every risk.',
        license: 'CC-BY-4.0',
        sourceRef: 'https://example.test/method',
        requiredInput: null,
        output: null,
        controls: null,
        tools: null,
        workflowKeys: ['wf-a'],
        contentHash: 'sha256:h1',
        status: 'DRAFT',
        authorUserId: 'author-1',
        approvedByUserId: null,
        approvedContentHash: null,
        evaluationRecordJson: null,
        skill: { name: 'risk-reader' },
        ...over,
    };
}

const PASSING_CHECK = {
    ok: true,
    rates: { positive: 1, negative: 1 },
    model: { provider: 'acme', revision: 'r-1' },
    ranAt: '2026-12-01T00:00:00.000Z',
    caseCount: 6,
};

const textRefused = (name: string) =>
    new SkillTextRefusedError(name, ['instruction-override'] as never, ['guard-rule']);

async function refusalOf(p: Promise<unknown>): Promise<AppError> {
    const err = await p.then(
        () => {
            throw new Error('expected a refusal');
        },
        (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(AppError);
    return err as AppError;
}

const reasonOf = (err: AppError) => (err.details as { reason?: string } | undefined)?.reason;

beforeEach(() => {
    jest.clearAllMocks();
    mockRepositoryNames.mockReturnValue(new Set(['shipped-skill']));
    mockGetDef.mockImplementation((key: string) =>
        key.startsWith('wf-') ? { key, name: key, driver: 'flue' } : key === 'static-wf' ? { key, name: key } : undefined,
    );
    mockListDefs.mockReturnValue([]);
    mockAsLoaded.mockImplementation((v: { name: string }) => ({ name: v.name }));
    mockEvaluate.mockReturnValue(PASSING_CHECK);
    mockMountable.mockReturnValue({ ok: true });
    mockOverBudget.mockReturnValue([]);
    mockDb.tenantSkillVersion.updateMany.mockResolvedValue({ count: 1 });
    mockDb.tenantSkillVersion.create.mockResolvedValue({ id: 'v-new' });
    mockDb.tenantSkill.create.mockResolvedValue({ id: 's-new' });
    mockDb.tenantMembership.findMany.mockResolvedValue([]);
});

// ─── Who may act ─────────────────────────────────────────────────────

describe('the two keys', () => {
    it('review needs agent_skill_review, and canRead', () => {
        expect(() => assertMayReviewSkills(reviewer())).not.toThrow();
        expect(() => assertMayReviewSkills(author())).toThrow(/admin\.agent_skill_review/);
        const noRead = reviewer();
        expect(() => assertMayReviewSkills({ ...noRead, permissions: { ...noRead.permissions, canRead: false } })).toThrow(
            /admin\.agent_skill_review/,
        );
        expect(() => assertMayReviewSkills({ ...reviewer(), appPermissions: undefined } as never)).toThrow();
    });

    it('authoring needs agent_skill_author', () => {
        expect(() => assertMayAuthorSkills(author())).not.toThrow();
        expect(() => assertMayAuthorSkills(reviewer())).toThrow(/admin\.agent_skill_author/);
        expect(() => assertMayAuthorSkills({ ...author(), appPermissions: undefined } as never)).toThrow();
    });

    it('reading takes either half and refuses neither', () => {
        expect(() => assertMayReadTenantSkill(author())).not.toThrow();
        expect(() => assertMayReadTenantSkill(reviewer())).not.toThrow();
        expect(() => assertMayReadTenantSkill(ctxWith({}))).toThrow(/agent_skill_author or admin\.agent_skill_review/);
        expect(() => assertMayReadTenantSkill({ ...author(), appPermissions: undefined } as never)).toThrow();
    });
});

describe('attachableWorkflows', () => {
    it('lists the reasoning-engine workflows by key, static ones left out', () => {
        mockListDefs.mockReturnValue([
            { key: 'wf-c', name: 'C', driver: 'flue' },
            { key: 'static-wf', name: 'S' },
            { key: 'wf-a', name: 'A', driver: 'tool-runner' },
            { key: 'wf-b', name: 'B', driver: 'flue' },
            { key: 'wf-a', name: 'A again', driver: 'flue' },
        ]);
        expect(attachableWorkflows().map((w) => w.key)).toEqual(['wf-a', 'wf-a', 'wf-b', 'wf-c']);
    });
});

// ─── Create ──────────────────────────────────────────────────────────

describe('createTenantSkill', () => {
    it('refuses a caller without the authoring key and counts the refusal by its code', async () => {
        const err = await refusalOf(createTenantSkill(reviewer(), { name: 'risk-reader', ...TEXT }));
        expect(err.status).toBe(403);
        expect(mockRecordReview).toHaveBeenCalledWith({ action: 'create', outcome: 'FORBIDDEN' });
        expect(mockDb.tenantSkill.findFirst).not.toHaveBeenCalled();
    });

    it('refuses a malformed name and a name the product ships', async () => {
        const invalid = await refusalOf(createTenantSkill(author(), { name: 'Risk Reader', ...TEXT }));
        expect(invalid.status).toBe(400);
        expect(reasonOf(invalid)).toBe('NAME_INVALID');
        expect(mockRecordReview).toHaveBeenLastCalledWith({ action: 'create', outcome: 'NAME_INVALID' });

        const reserved = await refusalOf(createTenantSkill(author(), { name: '  shipped-skill ', ...TEXT }));
        expect(reserved.status).toBe(409);
        expect(reasonOf(reserved)).toBe('NAME_RESERVED');
    });

    it('refuses an unknown workflow and one on the static engine, naming it', async () => {
        const unknown = await refusalOf(createTenantSkill(author(), { name: 'risk-reader', ...TEXT, workflowKeys: ['nope'] }));
        expect(reasonOf(unknown)).toBe('UNKNOWN_WORKFLOW');
        expect(unknown.details).toEqual({ reason: 'UNKNOWN_WORKFLOW', workflowKey: 'nope' });

        const staticWf = await refusalOf(createTenantSkill(author(), { name: 'risk-reader', ...TEXT, workflowKeys: ['static-wf'] }));
        expect(reasonOf(staticWf)).toBe('WORKFLOW_MOUNTS_NO_SKILLS');
        expect(staticWf.details).toEqual({ reason: 'WORKFLOW_MOUNTS_NO_SKILLS', workflowKey: 'static-wf' });
    });

    it('refuses a skill that names no source once it is sanitised', async () => {
        const err = await refusalOf(createTenantSkill(author(), { name: 'risk-reader', ...TEXT, sourceRef: '   ' }));
        expect(reasonOf(err)).toBe('SKILL_INVALID');
        expect(mockAsLoaded).not.toHaveBeenCalled();
    });

    it('refuses text the scan refuses by rule id, and text the loader refuses by its reason', async () => {
        mockAsLoaded.mockImplementationOnce(() => {
            throw textRefused('risk-reader');
        });
        const scanned = await refusalOf(createTenantSkill(author(), { name: 'risk-reader', ...TEXT }));
        expect(reasonOf(scanned)).toBe('SKILL_TEXT_REFUSED');
        expect(scanned.details).toEqual({
            reason: 'SKILL_TEXT_REFUSED',
            rules: ['instruction-override'],
            guardRules: ['guard-rule'],
        });
        expect(scanned.message).toContain('instruction-override, guard-rule');

        mockAsLoaded.mockImplementationOnce(() => {
            throw new SkillLoadError('risk-reader', 'description is too long');
        });
        const loaded = await refusalOf(createTenantSkill(author(), { name: 'risk-reader', ...TEXT }));
        expect(reasonOf(loaded)).toBe('SKILL_INVALID');
        expect(loaded.message).toContain('description is too long');
        expect(mockDb.tenantSkill.create).not.toHaveBeenCalled();
    });

    it('passes an unexpected loader failure through, counted as ERROR', async () => {
        mockAsLoaded.mockImplementationOnce(() => {
            throw new TypeError('loader broke');
        });
        await expect(createTenantSkill(author(), { name: 'risk-reader', ...TEXT })).rejects.toThrow('loader broke');
        expect(mockRecordReview).toHaveBeenLastCalledWith({ action: 'create', outcome: 'ERROR' });
    });

    it('creates version 1 at DRAFT from the sanitised text, its keys sorted and de-duplicated', async () => {
        mockDb.tenantSkill.findFirst.mockResolvedValue(null);
        const out = await createTenantSkill(author(), {
            name: ' risk-reader ',
            ...TEXT,
            workflowKeys: [' wf-b', 'wf-a', 'wf-a '],
            requiredInput: '   ',
            controls: ' A.5.18 ',
        });
        const hash = skillContentHash('Read every risk.');
        expect(out).toEqual({ skillId: 's-new', versionId: 'v-new', version: 1, contentHash: hash, supersededVersionId: null });
        const data = mockDb.tenantSkillVersion.create.mock.calls[0][0].data;
        expect(data).toMatchObject({
            tenantId: 't1',
            skillId: 's-new',
            version: 1,
            requiredInput: null,
            output: null,
            controls: 'A.5.18',
            tools: null,
            workflowKeys: ['wf-a', 'wf-b'],
            contentHash: hash,
            authorUserId: 'author-1',
        });
        expect(mockDb.tenantSkill.create.mock.calls[0][0].data).toEqual({ tenantId: 't1', name: 'risk-reader', createdByUserId: 'author-1' });
        expect(mockLogEvent.mock.calls[0][2]).toMatchObject({
            action: 'TENANT_SKILL_CREATED',
            entityId: 's-new',
            detailsJson: { after: { name: 'risk-reader', version: 1, contentHash: hash, workflowKeys: ['wf-a', 'wf-b'] } },
        });
        expect(mockRecordReview).toHaveBeenLastCalledWith({ action: 'create', outcome: 'OK' });
    });

    it('refuses a name the workspace already holds, whether read first or met at the unique index', async () => {
        mockDb.tenantSkill.findFirst.mockResolvedValueOnce({ id: 's-old' });
        const read = await refusalOf(createTenantSkill(author(), { name: 'risk-reader', ...TEXT }));
        expect(reasonOf(read)).toBe('NAME_TAKEN');

        mockDb.tenantSkill.findFirst.mockResolvedValueOnce(null);
        mockDb.tenantSkill.create.mockRejectedValueOnce(
            new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test' }),
        );
        const raced = await refusalOf(createTenantSkill(author(), { name: 'risk-reader', ...TEXT }));
        expect(reasonOf(raced)).toBe('NAME_TAKEN');
        expect(raced.message).toContain('"risk-reader"');
    });

    it('passes any other database failure through', async () => {
        mockDb.tenantSkill.findFirst.mockResolvedValueOnce(null);
        mockDb.tenantSkill.create.mockRejectedValueOnce(
            new Prisma.PrismaClientKnownRequestError('FK failed', { code: 'P2003', clientVersion: 'test' }),
        );
        await expect(createTenantSkill(author(), { name: 'risk-reader', ...TEXT })).rejects.toThrow('FK failed');
    });
});

describe('createTenantSkillVersion', () => {
    it('refuses a skill this workspace does not hold', async () => {
        mockDb.tenantSkill.findFirst.mockResolvedValue(null);
        const err = await refusalOf(createTenantSkillVersion(author(), 's1', TEXT));
        expect(err.status).toBe(404);
        expect(reasonOf(err)).toBe('SKILL_NOT_FOUND');
    });

    it('refuses to version a skill whose name the product has since taken', async () => {
        mockDb.tenantSkill.findFirst.mockResolvedValue({ id: 's1', name: 'shipped-skill' });
        const err = await refusalOf(createTenantSkillVersion(author(), 's1', TEXT));
        expect(reasonOf(err)).toBe('NAME_RESERVED');
    });

    it('starts at version 1 when no version exists and nothing is open', async () => {
        mockDb.tenantSkill.findFirst.mockResolvedValue({ id: 's1', name: 'risk-reader' });
        mockDb.tenantSkillVersion.findFirst.mockResolvedValue(null);
        const out = await createTenantSkillVersion(author(), 's1', TEXT);
        expect(out).toMatchObject({ skillId: 's1', versionId: 'v-new', version: 1, supersededVersionId: null });
        expect(mockDb.tenantSkillVersion.updateMany).not.toHaveBeenCalled();
        expect(mockLogEvent.mock.calls[0][2].detailsJson.after.supersededVersion).toBeNull();
    });

    it('supersedes the open version and numbers the new one after the latest', async () => {
        mockDb.tenantSkill.findFirst.mockResolvedValue({ id: 's1', name: 'risk-reader' });
        mockDb.tenantSkillVersion.findFirst
            .mockResolvedValueOnce({ version: 3 })
            .mockResolvedValueOnce({ id: 'v3', version: 3 });
        const out = await createTenantSkillVersion(author(), 's1', TEXT);
        expect(out).toMatchObject({ version: 4, supersededVersionId: 'v3' });
        expect(mockDb.tenantSkillVersion.updateMany.mock.calls[0][0]).toMatchObject({
            where: { id: 'v3', status: { in: ['DRAFT', 'IN_REVIEW'] } },
            data: { status: 'RETIRED', retiredByUserId: 'author-1', retiredReason: 'SUPERSEDED' },
        });
        expect(mockLogEvent.mock.calls[0][2].detailsJson.after).toMatchObject({ version: 4, supersededVersion: 3 });
        expect(mockRecordReview).toHaveBeenLastCalledWith({ action: 'edit', outcome: 'OK' });
    });

    it('refuses when the open version moved under it, and when the unique index catches a second editor', async () => {
        mockDb.tenantSkill.findFirst.mockResolvedValue({ id: 's1', name: 'risk-reader' });
        mockDb.tenantSkillVersion.findFirst.mockResolvedValueOnce({ version: 2 }).mockResolvedValueOnce({ id: 'v2', version: 2 });
        mockDb.tenantSkillVersion.updateMany.mockResolvedValueOnce({ count: 0 });
        const moved = await refusalOf(createTenantSkillVersion(author(), 's1', TEXT));
        expect(reasonOf(moved)).toBe('CONCURRENT_CHANGE');

        mockDb.tenantSkillVersion.findFirst.mockResolvedValue(null);
        mockDb.tenantSkillVersion.create.mockRejectedValueOnce(
            new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test' }),
        );
        const raced = await refusalOf(createTenantSkillVersion(author(), 's1', TEXT));
        expect(reasonOf(raced)).toBe('CONCURRENT_CHANGE');
    });
});

// ─── Evaluation ──────────────────────────────────────────────────────

describe('attachTenantSkillEvaluation', () => {
    it('refuses a version this skill does not have', async () => {
        mockDb.tenantSkillVersion.findFirst.mockResolvedValue(null);
        const err = await refusalOf(attachTenantSkillEvaluation(author(), 's1', 'v9', { record: {} }));
        expect(err.status).toBe(404);
        expect(reasonOf(err)).toBe('VERSION_NOT_FOUND');
    });

    it('attaches only to a draft, and only once', async () => {
        mockDb.tenantSkillVersion.findFirst.mockResolvedValueOnce(versionRow({ status: 'IN_REVIEW' }));
        expect(reasonOf(await refusalOf(attachTenantSkillEvaluation(author(), 's1', 'v1', { record: {} })))).toBe('NOT_DRAFT');

        mockDb.tenantSkillVersion.findFirst.mockResolvedValueOnce(versionRow({ evaluationRecordJson: '{}' }));
        expect(reasonOf(await refusalOf(attachTenantSkillEvaluation(author(), 's1', 'v1', { record: {} })))).toBe(
            'EVALUATION_ALREADY_ATTACHED',
        );
        expect(mockEvaluate).not.toHaveBeenCalled();
    });

    it('refuses a stored version the scan or the loader now refuses, and passes anything else through', async () => {
        mockDb.tenantSkillVersion.findFirst.mockResolvedValue(versionRow());
        mockAsLoaded.mockImplementationOnce(() => {
            throw textRefused('risk-reader');
        });
        const scanned = await refusalOf(attachTenantSkillEvaluation(author(), 's1', 'v1', { record: {} }));
        expect(reasonOf(scanned)).toBe('SKILL_TEXT_REFUSED');
        expect(scanned.details).toMatchObject({ rules: ['instruction-override'], guardRules: ['guard-rule'] });

        mockAsLoaded.mockImplementationOnce(() => {
            throw new SkillLoadError('risk-reader', 'metadata.version is not a number');
        });
        const loaded = await refusalOf(attachTenantSkillEvaluation(author(), 's1', 'v1', { record: {} }));
        expect(reasonOf(loaded)).toBe('SKILL_INVALID');

        mockAsLoaded.mockImplementationOnce(() => {
            throw new RangeError('unexpected');
        });
        await expect(attachTenantSkillEvaluation(author(), 's1', 'v1', { record: {} })).rejects.toThrow('unexpected');
    });

    it('refuses a record that does not pass, naming the gate reason, and stores nothing', async () => {
        mockDb.tenantSkillVersion.findFirst.mockResolvedValue(versionRow());
        mockEvaluate.mockReturnValueOnce({ ok: false, reason: 'RATE_BELOW_BAR', detail: 'negative 0.5 < 0.9' });
        const err = await refusalOf(attachTenantSkillEvaluation(author(), 's1', 'v1', { record: {} }));
        expect(err.details).toEqual({ reason: 'EVALUATION_REFUSED', evaluationReason: 'RATE_BELOW_BAR' });
        expect(err.message).toContain('RATE_BELOW_BAR (negative 0.5 < 0.9)');
        expect(mockDb.tenantSkillVersion.updateMany).not.toHaveBeenCalled();
    });

    it('refuses when the draft changed while the record was being attached', async () => {
        mockDb.tenantSkillVersion.findFirst.mockResolvedValue(versionRow());
        mockDb.tenantSkillVersion.updateMany.mockResolvedValueOnce({ count: 0 });
        expect(reasonOf(await refusalOf(attachTenantSkillEvaluation(author(), 's1', 'v1', { record: {} })))).toBe(
            'CONCURRENT_CHANGE',
        );
    });

    it('sanitises every string of the record, at any depth, before it is checked and stored', async () => {
        mockDb.tenantSkillVersion.findFirst.mockResolvedValue(versionRow());
        const out = await attachTenantSkillEvaluation(author(), 's1', 'v1', {
            record: {
                model: '<script>alert(1)</script>acme',
                cases: [{ answer: '<b>yes</b>', score: 1 }, 'plain'],
                meta: { ran: true, note: null },
            },
        });
        const stored = mockDb.tenantSkillVersion.updateMany.mock.calls[0][0];
        expect(stored.where).toEqual({ id: 'v1', tenantId: 't1', status: 'DRAFT', evaluationAttachedAt: null });
        const json = stored.data.evaluationRecordJson as string;
        expect(json).not.toContain('<script>');
        expect(json).not.toContain('<b>');
        const parsed = JSON.parse(json) as { cases: [{ score: number }, string]; meta: { ran: boolean; note: null } };
        expect(parsed.cases[0].score).toBe(1);
        expect(parsed.cases[1]).toBe('plain');
        expect(parsed.meta).toEqual({ ran: true, note: null });
        expect(mockEvaluate).toHaveBeenCalledWith(json, { name: 'risk-reader' });
        expect(out).toEqual({
            rates: PASSING_CHECK.rates,
            model: PASSING_CHECK.model,
            ranAt: PASSING_CHECK.ranAt,
            caseCount: 6,
        });
        expect(mockLogEvent.mock.calls[0][2].detailsJson.after).toMatchObject({ modelProvider: 'acme', modelRevision: 'r-1', caseCount: 6 });
    });
});

// ─── Submit ──────────────────────────────────────────────────────────

describe('submitTenantSkillVersion', () => {
    it('submits only a draft carrying a record', async () => {
        mockDb.tenantSkillVersion.findFirst.mockResolvedValueOnce(versionRow({ status: 'APPROVED' }));
        expect(reasonOf(await refusalOf(submitTenantSkillVersion(author(), 's1', 'v1')))).toBe('NOT_DRAFT');

        mockDb.tenantSkillVersion.findFirst.mockResolvedValueOnce(versionRow());
        const none = await refusalOf(submitTenantSkillVersion(author(), 's1', 'v1'));
        expect(none.status).toBe(409);
        expect(reasonOf(none)).toBe('NO_EVALUATION');
    });

    it('recomputes the record and refuses one that no longer passes', async () => {
        mockDb.tenantSkillVersion.findFirst.mockResolvedValue(versionRow({ evaluationRecordJson: '{"set":1}' }));
        mockEvaluate.mockReturnValueOnce({ ok: false, reason: 'HASH_MISMATCH', detail: 'set names another hash' });
        const err = await refusalOf(submitTenantSkillVersion(author(), 's1', 'v1'));
        expect(err.details).toEqual({ reason: 'EVALUATION_REFUSED', evaluationReason: 'HASH_MISMATCH' });
        expect(mockEvaluate).toHaveBeenCalledWith('{"set":1}', { name: 'risk-reader' });
    });

    it('refuses when the draft changed meanwhile, and otherwise moves it to review', async () => {
        mockDb.tenantSkillVersion.findFirst.mockResolvedValue(versionRow({ evaluationRecordJson: '{}' }));
        mockDb.tenantSkillVersion.updateMany.mockResolvedValueOnce({ count: 0 });
        expect(reasonOf(await refusalOf(submitTenantSkillVersion(author(), 's1', 'v1')))).toBe('CONCURRENT_CHANGE');

        await expect(submitTenantSkillVersion(author(), 's1', 'v1')).resolves.toEqual({ status: 'IN_REVIEW' });
        expect(mockDb.tenantSkillVersion.updateMany.mock.calls[1][0].data).toMatchObject({
            status: 'IN_REVIEW',
            submittedByUserId: 'author-1',
        });
        expect(mockLogEvent.mock.calls[0][2]).toMatchObject({ action: 'TENANT_SKILL_SUBMITTED', entityId: 'v1' });
    });
});

// ─── Approve ─────────────────────────────────────────────────────────

describe('approveTenantSkillVersion', () => {
    const inReview = (over: Record<string, unknown> = {}) => versionRow({ status: 'IN_REVIEW', evaluationRecordJson: '{}', ...over });

    it('refuses a holder of the authoring key alone, and any API key', async () => {
        expect((await refusalOf(approveTenantSkillVersion(author(), 's1', 'v1', { contentHash: 'sha256:h1' }))).status).toBe(403);
        const key = await refusalOf(
            approveTenantSkillVersion(ctxWith({ review: true }, { userId: 'rev-1', apiKeyId: 'key-1' }), 's1', 'v1', {
                contentHash: 'sha256:h1',
            }),
        );
        expect(reasonOf(key)).toBe('APPROVER_NOT_A_PERSON');
        expect(mockDb.$executeRawUnsafe).not.toHaveBeenCalled();
    });

    it('serialises on the tenant lock and approves only a version in review', async () => {
        mockDb.tenantSkillVersion.findFirst.mockResolvedValue(versionRow({ status: 'DRAFT' }));
        const err = await refusalOf(approveTenantSkillVersion(reviewer(), 's1', 'v1', { contentHash: 'sha256:h1' }));
        expect(reasonOf(err)).toBe('NOT_IN_REVIEW');
        expect(mockDb.$executeRawUnsafe).toHaveBeenCalledWith(
            'SELECT pg_advisory_xact_lock(hashtext($1))',
            'tenant-skill-approval:t1',
        );
    });

    it('refuses the author, a hash the reviewer did not read, and a name the product now ships', async () => {
        mockDb.tenantSkillVersion.findFirst.mockResolvedValueOnce(inReview({ authorUserId: 'rev-1' }));
        const self = await refusalOf(approveTenantSkillVersion(reviewer(), 's1', 'v1', { contentHash: 'sha256:h1' }));
        expect(self.status).toBe(403);
        expect(reasonOf(self)).toBe('SELF_APPROVAL');

        mockDb.tenantSkillVersion.findFirst.mockResolvedValueOnce(inReview());
        expect(reasonOf(await refusalOf(approveTenantSkillVersion(reviewer(), 's1', 'v1', { contentHash: 'sha256:other' })))).toBe(
            'HASH_CHANGED',
        );

        mockDb.tenantSkillVersion.findFirst.mockResolvedValueOnce(inReview({ skill: { name: 'shipped-skill' } }));
        expect(reasonOf(await refusalOf(approveTenantSkillVersion(reviewer(), 's1', 'v1', { contentHash: 'sha256:h1' })))).toBe(
            'NAME_RESERVED',
        );
        expect(mockMountable).not.toHaveBeenCalled();
    });

    it('runs the gate as if approved, and maps each refusal to the one a reviewer reads', async () => {
        mockDb.tenantSkillVersion.findFirst.mockResolvedValue(inReview());

        mockMountable.mockReturnValueOnce({ ok: false, kind: 'refused', rules: ['instruction-override'], guardRules: [] });
        const scanned = await refusalOf(approveTenantSkillVersion(reviewer(), 's1', 'v1', { contentHash: 'sha256:h1' }));
        expect(scanned.details).toEqual({ reason: 'SKILL_TEXT_REFUSED', rules: ['instruction-override'], guardRules: [] });
        expect(mockMountable.mock.calls[0][0]).toMatchObject({
            status: 'APPROVED',
            approvedByUserId: 'rev-1',
            approvedContentHash: 'sha256:h1',
            authorUserId: 'author-1',
        });

        mockMountable.mockReturnValueOnce({ ok: false, kind: 'not_mountable', reason: 'PIN_MISMATCH', detail: 'x' });
        expect(reasonOf(await refusalOf(approveTenantSkillVersion(reviewer(), 's1', 'v1', { contentHash: 'sha256:h1' })))).toBe(
            'PIN_MISMATCH',
        );

        mockMountable.mockReturnValueOnce({ ok: false, kind: 'not_mountable', reason: 'SELF_APPROVED', detail: 'x' });
        expect(reasonOf(await refusalOf(approveTenantSkillVersion(reviewer(), 's1', 'v1', { contentHash: 'sha256:h1' })))).toBe(
            'SELF_APPROVAL',
        );

        mockMountable.mockReturnValueOnce({ ok: false, kind: 'not_mountable', reason: 'MALFORMED', detail: 'not JSON' });
        const record = await refusalOf(approveTenantSkillVersion(reviewer(), 's1', 'v1', { contentHash: 'sha256:h1' }));
        expect(record.details).toEqual({ reason: 'EVALUATION_REFUSED', evaluationReason: 'MALFORMED' });
        expect(record.message).toContain('MALFORMED (not JSON)');
        expect(mockDb.tenantSkillVersion.findMany).not.toHaveBeenCalled();
    });

    it('refuses an approval that would put one of its own workflows over the catalogue budget', async () => {
        mockDb.tenantSkillVersion.findFirst.mockResolvedValue(inReview({ workflowKeys: ['wf-a', 'wf-b'] }));
        mockDb.tenantSkillVersion.findMany.mockResolvedValue([
            { description: 'Other skill', workflowKeys: ['wf-a'], skill: { name: 'other-skill' } },
        ]);
        mockOverBudget.mockReturnValueOnce([
            { key: 'wf-a', bytes: 2100 },
            { key: 'wf-z', bytes: 4000 },
        ]);
        const err = await refusalOf(approveTenantSkillVersion(reviewer(), 's1', 'v1', { contentHash: 'sha256:h1' }));
        expect(err.details).toEqual({ reason: 'CATALOGUE_OVER_BUDGET', workflows: [{ key: 'wf-a', bytes: 2100 }] });
        expect(err.message).toContain('of wf-a over its budget');
        expect(mockOverBudget.mock.calls[0][1]).toEqual([
            { name: 'other-skill', description: 'Other skill', workflowKeys: ['wf-a'] },
            { name: 'risk-reader', description: 'Reads the risk register', workflowKeys: ['wf-a', 'wf-b'] },
        ]);
        expect(mockDb.tenantSkillVersion.findMany.mock.calls[0][0].where).toEqual({
            tenantId: 't1',
            status: 'APPROVED',
            skillId: { not: 's1' },
        });
    });

    it('ignores a workflow over budget that this version does not name', async () => {
        mockDb.tenantSkillVersion.findFirst.mockResolvedValueOnce(inReview()).mockResolvedValueOnce(null);
        mockDb.tenantSkillVersion.findMany.mockResolvedValue([]);
        mockOverBudget.mockReturnValueOnce([{ key: 'wf-z', bytes: 4000 }]);
        await expect(approveTenantSkillVersion(reviewer(), 's1', 'v1', { contentHash: 'sha256:h1' })).resolves.toEqual({
            status: 'APPROVED',
            contentHash: 'sha256:h1',
            supersededVersionId: null,
        });
        expect(mockDb.tenantSkillVersion.updateMany).toHaveBeenCalledTimes(1);
        expect(mockLogEvent.mock.calls[0][2].detailsJson.after.supersededVersion).toBeNull();
    });

    it('retires the version in service in the same act, and refuses either claim that lost a race', async () => {
        mockDb.tenantSkillVersion.findMany.mockResolvedValue([]);

        mockDb.tenantSkillVersion.findFirst.mockResolvedValueOnce(inReview()).mockResolvedValueOnce({ id: 'v0', version: 1 });
        mockDb.tenantSkillVersion.updateMany.mockResolvedValueOnce({ count: 0 });
        expect(reasonOf(await refusalOf(approveTenantSkillVersion(reviewer(), 's1', 'v2', { contentHash: 'sha256:h1' })))).toBe(
            'CONCURRENT_CHANGE',
        );

        mockDb.tenantSkillVersion.findFirst.mockResolvedValueOnce(inReview()).mockResolvedValueOnce(null);
        mockDb.tenantSkillVersion.updateMany.mockResolvedValueOnce({ count: 0 });
        expect(reasonOf(await refusalOf(approveTenantSkillVersion(reviewer(), 's1', 'v2', { contentHash: 'sha256:h1' })))).toBe(
            'CONCURRENT_CHANGE',
        );

        mockDb.tenantSkillVersion.updateMany.mockClear();
        mockDb.tenantSkillVersion.findFirst
            .mockResolvedValueOnce(inReview({ id: 'v2', version: 2 }))
            .mockResolvedValueOnce({ id: 'v1', version: 1 });
        const out = await approveTenantSkillVersion(reviewer(), 's1', 'v2', { contentHash: 'sha256:h1' });
        expect(out).toEqual({ status: 'APPROVED', contentHash: 'sha256:h1', supersededVersionId: 'v1' });
        const [retire, approve] = mockDb.tenantSkillVersion.updateMany.mock.calls.map((c) => c[0]);
        expect(retire).toMatchObject({ where: { id: 'v1', status: 'APPROVED' }, data: { status: 'RETIRED', retiredReason: 'SUPERSEDED' } });
        expect(approve).toMatchObject({
            where: { id: 'v2', status: 'IN_REVIEW' },
            data: { status: 'APPROVED', approvedByUserId: 'rev-1', approvedContentHash: 'sha256:h1' },
        });
        expect(mockLogEvent.mock.calls.at(-1)?.[2]).toMatchObject({
            action: 'TENANT_SKILL_APPROVED',
            detailsJson: { after: { version: 2, supersededVersion: 1, authorUserId: 'author-1' } },
        });
        expect(mockRecordReview).toHaveBeenLastCalledWith({ action: 'approve', outcome: 'OK' });
    });
});

// ─── Reject and retire ───────────────────────────────────────────────

describe('rejectTenantSkillVersion and retireTenantSkillVersion', () => {
    const stamps = (status: string) => ({
        id: 'v1',
        version: 1,
        status,
        contentHash: 'sha256:h1',
        skill: { name: 'risk-reader' },
    });

    it('reject: a missing version, one not in review, a lost race, then the rejection', async () => {
        mockDb.tenantSkillVersion.findFirst.mockResolvedValueOnce(null);
        expect(reasonOf(await refusalOf(rejectTenantSkillVersion(reviewer(), 's1', 'v1')))).toBe('VERSION_NOT_FOUND');

        mockDb.tenantSkillVersion.findFirst.mockResolvedValueOnce(stamps('DRAFT'));
        expect(reasonOf(await refusalOf(rejectTenantSkillVersion(reviewer(), 's1', 'v1')))).toBe('NOT_IN_REVIEW');

        mockDb.tenantSkillVersion.findFirst.mockResolvedValueOnce(stamps('IN_REVIEW'));
        mockDb.tenantSkillVersion.updateMany.mockResolvedValueOnce({ count: 0 });
        expect(reasonOf(await refusalOf(rejectTenantSkillVersion(reviewer(), 's1', 'v1')))).toBe('CONCURRENT_CHANGE');

        mockDb.tenantSkillVersion.findFirst.mockResolvedValueOnce(stamps('IN_REVIEW'));
        await expect(rejectTenantSkillVersion(reviewer(), 's1', 'v1')).resolves.toEqual({ status: 'RETIRED' });
        expect(mockDb.tenantSkillVersion.updateMany.mock.calls.at(-1)?.[0].data).toMatchObject({ retiredReason: 'REJECTED' });
        expect(mockLogEvent.mock.calls[0][2]).toMatchObject({ action: 'TENANT_SKILL_REJECTED' });
    });

    it('retire: an already-retired version, a lost race, then withdrawal from the status it held', async () => {
        mockDb.tenantSkillVersion.findFirst.mockResolvedValueOnce(stamps('RETIRED'));
        expect(reasonOf(await refusalOf(retireTenantSkillVersion(reviewer(), 's1', 'v1')))).toBe('ALREADY_RETIRED');

        mockDb.tenantSkillVersion.findFirst.mockResolvedValueOnce(stamps('APPROVED'));
        mockDb.tenantSkillVersion.updateMany.mockResolvedValueOnce({ count: 0 });
        expect(reasonOf(await refusalOf(retireTenantSkillVersion(reviewer(), 's1', 'v1')))).toBe('CONCURRENT_CHANGE');

        mockDb.tenantSkillVersion.findFirst.mockResolvedValueOnce(stamps('APPROVED'));
        await expect(retireTenantSkillVersion(reviewer(), 's1', 'v1')).resolves.toEqual({ status: 'RETIRED' });
        expect(mockDb.tenantSkillVersion.updateMany.mock.calls.at(-1)?.[0]).toMatchObject({
            where: { id: 'v1', status: 'APPROVED' },
            data: { retiredReason: 'WITHDRAWN' },
        });
        expect(mockLogEvent.mock.calls[0][2].detailsJson.before).toEqual({ status: 'APPROVED' });
    });
});

// ─── Reads ───────────────────────────────────────────────────────────

describe('getTenantSkill', () => {
    const T = new Date('2026-12-01T10:00:00.000Z');
    const read = (over: Record<string, unknown>) => ({
        ...versionRow(over),
        retiredReason: null,
        evaluationAttachedAt: null,
        evaluationAttachedByUserId: null,
        submittedAt: null,
        approvedAt: null,
        retiredAt: null,
        createdAt: T,
        ...over,
    });

    beforeEach(() => {
        mockDb.tenantSkill.findFirst.mockResolvedValue({ id: 's1', name: 'risk-reader', createdAt: T });
    });

    it('refuses a reader holding neither key, and a skill this workspace does not hold', async () => {
        await expect(getTenantSkill(ctxWith({}), 's1')).rejects.toThrow(/agent_skill_author or/);
        mockDb.tenantSkill.findFirst.mockResolvedValueOnce(null);
        expect(reasonOf(await refusalOf(getTenantSkill(reviewer(), 's1')))).toBe('SKILL_NOT_FOUND');
    });

    it('reads no members when the skill has no version', async () => {
        mockDb.tenantSkillVersion.findMany.mockResolvedValue([]);
        const out = await getTenantSkill(reviewer(), 's1');
        expect(out).toEqual({ id: 's1', name: 'risk-reader', createdAt: T.toISOString(), versions: [] });
        expect(mockDb.tenantMembership.findMany).not.toHaveBeenCalled();
    });

    it('shows each version as the review surface reads it', async () => {
        mockDb.tenantSkillVersion.findMany.mockResolvedValue([
            read({
                id: 'v6',
                version: 6,
                status: 'IN_REVIEW',
                evaluationRecordJson: '{"ok":1}',
                evaluationAttachedAt: T,
                evaluationAttachedByUserId: 'author-1',
                submittedAt: T,
            }),
            read({
                id: 'v5',
                version: 5,
                status: 'DRAFT',
                evaluationRecordJson: '{"bad":1}',
                evaluationAttachedAt: T,
                evaluationAttachedByUserId: 'gone-1',
            }),
            read({ id: 'v4', version: 4, status: 'RETIRED', retiredReason: 'REJECTED', instructions: 'REFUSE this', retiredAt: T,
                evaluationRecordJson: '{}', evaluationAttachedAt: T, evaluationAttachedByUserId: 'author-1' }),
            read({ id: 'v3', version: 3, status: 'APPROVED', approvedByUserId: 'rev-1', approvedAt: T }),
            read({ id: 'v2', version: 2, status: 'APPROVED', approvedByUserId: 'rev-1', approvedAt: null }),
            read({ id: 'v1', version: 1, status: 'APPROVED', approvedByUserId: null, instructions: 'BREAK' }),
        ]);
        mockAsLoaded.mockImplementation((v: { name: string; instructions: string }) => {
            if (v.instructions.startsWith('REFUSE')) throw textRefused(v.name);
            if (v.instructions === 'BREAK') throw new Error('cannot load');
            return { name: v.name, instructions: v.instructions };
        });
        mockEvaluate.mockImplementation((json: string) =>
            json === '{"bad":1}' ? { ok: false, reason: 'RATE_BELOW_BAR', detail: 'positive 0.4' } : PASSING_CHECK,
        );
        mockMountable
            .mockReturnValueOnce({ ok: true })
            .mockReturnValueOnce({ ok: false, kind: 'refused', rules: ['x'], guardRules: [] })
            .mockReturnValueOnce({ ok: false, kind: 'not_mountable', reason: 'PIN_MISMATCH', detail: 'x' });
        mockDb.tenantMembership.findMany.mockResolvedValue([
            { userId: 'author-1', user: { name: null, email: 'author@example.test' } },
            { userId: 'rev-1', user: { name: 'Rev Iewer', email: 'rev@example.test' } },
        ]);

        const out = await getTenantSkill(reviewer(), 's1');
        const byId = Object.fromEntries(out.versions.map((v) => [v.id, v]));

        expect(mockDb.tenantMembership.findMany.mock.calls[0][0]).toMatchObject({
            where: { tenantId: 't1', userId: { in: ['author-1', 'gone-1', 'rev-1'] } },
            take: 3,
        });

        expect(byId.v6).toMatchObject({
            status: 'IN_REVIEW',
            author: { userId: 'author-1', label: 'author@example.test', isViewer: false },
            evaluation: { attachedAt: T.toISOString(), check: { rates: PASSING_CHECK.rates, caseCount: 6 } },
            submittedAt: T.toISOString(),
            canApprove: true,
            mount: null,
        });
        expect(byId.v5.evaluation).toEqual({
            attachedAt: T.toISOString(),
            attachedBy: { userId: 'gone-1', label: null },
            check: { ok: false, reason: 'RATE_BELOW_BAR', detail: 'positive 0.4' },
        });
        expect(byId.v5.canApprove).toBe(false);
        expect(byId.v4).toMatchObject({
            description: null,
            instructions: null,
            textRefused: { rules: ['instruction-override'], guardRules: ['guard-rule'] },
            retiredReason: 'REJECTED',
            retiredAt: T.toISOString(),
            evaluation: { check: { ok: false, reason: 'TEXT_REFUSED' } },
        });
        expect(byId.v3).toMatchObject({
            approvedAt: T.toISOString(),
            approvedBy: { userId: 'rev-1', label: 'Rev Iewer' },
            mount: { ok: true },
            description: 'Reads the risk register',
        });
        expect(byId.v2).toMatchObject({ approvedAt: null, mount: { ok: false, reason: 'TEXT_REFUSED' } });
        // A load failure that is not the scan hides nothing and judges no record.
        expect(byId.v1).toMatchObject({
            textRefused: null,
            instructions: 'BREAK',
            approvedBy: null,
            evaluation: null,
            mount: { ok: false, reason: 'PIN_MISMATCH' },
        });
    });

    it('offers approval to nobody but a person holding the review key who did not write it', async () => {
        mockDb.tenantSkillVersion.findMany.mockResolvedValue([read({ status: 'IN_REVIEW' })]);
        const viaKey = await getTenantSkill(ctxWith({ review: true }, { userId: 'rev-1', apiKeyId: 'k1' }), 's1');
        expect(viaKey.versions[0].canApprove).toBe(false);
        const own = await getTenantSkill(ctxWith({ author: true, review: true }, { userId: 'author-1' }), 's1');
        expect(own.versions[0].canApprove).toBe(false);
        expect(own.versions[0].author.isViewer).toBe(true);
        const authorOnly = await getTenantSkill(ctxWith({ author: true }, { userId: 'other-1' }), 's1');
        expect(authorOnly.versions[0].canApprove).toBe(false);
    });
});

describe('listTenantSkillSummaries', () => {
    const v = (over: Record<string, unknown>) => versionRow(over);

    it('refuses a context that cannot read', async () => {
        const ctx = reviewer();
        await expect(
            listTenantSkillSummaries({ ...ctx, permissions: { ...ctx.permissions, canRead: false } }),
        ).rejects.toThrow(/permission to read/);
    });

    it('shows what is in service, what is open, and the rule ids the scan refuses', async () => {
        mockDb.tenantSkill.findMany.mockResolvedValue([
            {
                id: 'sa',
                name: 'alpha',
                versions: [
                    v({ id: 'a2', version: 2, status: 'DRAFT', skill: { name: 'alpha' } }),
                    v({ id: 'a1', version: 1, status: 'APPROVED', instructions: 'Здравей', skill: { name: 'alpha' } }),
                ],
            },
            {
                id: 'sb',
                name: 'bravo',
                versions: [
                    v({ id: 'b2', version: 2, status: 'IN_REVIEW', instructions: 'REFUSE open', skill: { name: 'bravo' } }),
                    v({ id: 'b1', version: 1, status: 'APPROVED', instructions: 'REFUSE live', skill: { name: 'bravo' } }),
                ],
            },
            {
                id: 'sc',
                name: 'charlie',
                versions: [v({ id: 'c1', version: 1, status: 'DRAFT', instructions: 'REFUSE draft', skill: { name: 'charlie' } })],
            },
            {
                id: 'sd',
                name: 'delta',
                versions: [v({ id: 'd1', version: 1, status: 'APPROVED', instructions: 'BREAK', skill: { name: 'delta' } })],
            },
            { id: 'se', name: 'echo', versions: [] },
        ]);
        mockAsLoaded.mockImplementation((ver: { name: string; instructions: string }) => {
            if (ver.instructions.startsWith('REFUSE')) {
                throw new SkillTextRefusedError(ver.name, [ver.instructions] as never, []);
            }
            if (ver.instructions === 'BREAK') throw new Error('cannot load');
            return { name: ver.name };
        });
        mockMountable
            .mockReturnValueOnce({ ok: true })
            .mockReturnValueOnce({ ok: false, kind: 'refused', rules: ['REFUSE live'], guardRules: [] })
            .mockReturnValueOnce({ ok: false, kind: 'not_mountable', reason: 'MALFORMED', detail: 'cannot load' });

        const [alpha, bravo, charlie, delta, echo] = await listTenantSkillSummaries(reviewer());

        expect(alpha).toEqual({
            id: 'sa',
            name: 'alpha',
            inService: {
                versionId: 'a1',
                version: 1,
                license: 'CC-BY-4.0',
                sourceRef: 'https://example.test/method',
                description: 'Reads the risk register',
                workflowKeys: ['wf-a'],
                instructionBytes: Buffer.byteLength('Здравей', 'utf8'),
                mount: { ok: true },
            },
            open: { versionId: 'a2', version: 2, status: 'DRAFT' },
            refused: null,
        });
        expect(alpha.inService?.instructionBytes).toBe(14);
        // The version in service is refused: its rules are the ones shown, and
        // the open version is not scanned over them.
        expect(bravo.refused).toEqual({ rules: ['REFUSE live'], guardRules: [] });
        expect(bravo.inService).toMatchObject({ description: null, mount: { ok: false, reason: 'TEXT_REFUSED' } });
        expect(bravo.open).toEqual({ versionId: 'b2', version: 2, status: 'IN_REVIEW' });
        expect(charlie).toMatchObject({ inService: null, refused: { rules: ['REFUSE draft'], guardRules: [] } });
        expect(delta).toMatchObject({ refused: null, inService: { mount: { ok: false, reason: 'MALFORMED' } }, open: null });
        expect(echo).toEqual({ id: 'se', name: 'echo', inService: null, open: null, refused: null });
    });
});

describe('tenantCatalogueEntries', () => {
    const summary = (name: string, inService: TenantSkillSummary['inService']): TenantSkillSummary => ({
        id: name,
        name,
        inService,
        open: null,
        refused: null,
    });
    const live = (description: string | null, mount: { ok: true } | { ok: false; reason: string }) => ({
        versionId: 'v',
        version: 1,
        license: 'MIT',
        sourceRef: 'src',
        description,
        workflowKeys: ['wf-a'],
        instructionBytes: 10,
        mount,
    });

    it('prices only a version in service that would mount and whose description is shown', () => {
        expect(
            tenantCatalogueEntries([
                summary('mounts', live('Reads risks', { ok: true })),
                summary('refused-gate', live('Reads risks', { ok: false, reason: 'PIN_MISMATCH' })),
                summary('withheld', live(null, { ok: true })),
                summary('draft-only', null),
            ]),
        ).toEqual([{ name: 'mounts', description: 'Reads risks', workflowKeys: ['wf-a'] }]);
    });
});
