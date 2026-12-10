/**
 * External NIS2 assessment, step 2b: the evaluation run (#6288).
 *
 * Against the real database with RLS live and pgvector, with the stub
 * embedder and a scripted evaluator in place of Claude:
 *
 *   - a run writes one item per gap question, holds every MET or PARTIAL to
 *     a quote really in the passage it names, writes one AI decision-log row
 *     per domain, and finishes COMPLETED;
 *   - a domain the model fails and a question it leaves out end NOT_ASSESSED
 *     with their reasons, and the run finishes PARTIAL naming the commonest;
 *   - a run is claimed once; the gates are asked again when it starts;
 *   - the start usecase refuses LOCAL_ONLY, an unacknowledged workspace, an
 *     assessment with no read file and a second live run, by name, and closes
 *     an abandoned run;
 *   - tenant B starts nothing on A's assessment, reads none of A's runs or
 *     verdicts, and the composite foreign keys refuse a B row naming A's.
 *
 * The feature gate and the AI quota are the shared ones every AI surface
 * uses, with their own tests; they are let through here so the run's own
 * refusals can be reached.
 */
jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: jest.fn(async () => ({ id: 'job' })) }));
jest.mock('@/app-layer/ai/risk-assessment/feature-gate', () => ({ enforceFeatureGate: jest.fn(async () => undefined) }));
jest.mock('@/app-layer/ai/risk-assessment/rate-limiter', () => ({ checkRateLimit: jest.fn(async () => undefined) }));

import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';
import { DB_URL, DB_AVAILABLE } from './db-helper';
import { runNis2ExternalEvaluation, EVALUATION_DECISION_FEATURE } from '@/app-layer/services/nis2-external-evaluate';
import {
    getNis2ExternalEvaluation,
    startNis2ExternalEvaluation,
    EVALUATION_ABANDONED_AFTER_MS,
} from '@/app-layer/usecases/nis2-external-evaluation';
import type { DomainEvaluation, DomainPrompt, ModelAnswer, Nis2Evaluator } from '@/app-layer/ai/nis2-external-evaluation';
import { StubEmbeddingProvider } from '@/lib/ai/embeddings/stub-provider';
import { runInTenantContext } from '@/lib/db-context';
import { enqueue } from '@/app-layer/jobs/queue';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';

const globalPrisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: DB_URL }),
    transactionOptions: TENANT_TX_OPTIONS,
});
const describeFn = DB_AVAILABLE ? describe : describe.skip;

const TAG = `nis2eval-${randomUUID().slice(0, 8)}`;
const A = `t-${TAG}-a`;
const B = `t-${TAG}-b`;
let USER = '';

const ctxOf = (tenantId: string) => makeRequestContext('ADMIN', { tenantId, userId: USER, role: 'ADMIN' });
const embed = { provider: new StubEmbeddingProvider(64) };

const POLICY = 'The board approves the information security policy every year and the CISO reviews it.';
const PASSAGES = [
    POLICY,
    'Incidents are reported to the CSIRT within twenty four hours of detection.',
    'Backups are restored and tested every quarter by the operations team.',
];

/**
 * Claude's stand-in. For every domain: the first question MET with a quote
 * really in the policy passage; the second MET with a quote the documents never
 * say (the check must lower it); every other question NOT_MET. Optionally it
 * fails one domain outright, and leaves out one question.
 */
class Scripted implements Nis2Evaluator {
    readonly provider = 'anthropic' as const;
    readonly model = 'claude-opus-5-5';
    readonly prompts: DomainPrompt[] = [];
    constructor(private readonly opts: { failDomain?: string; omit?: string } = {}) {}

    async evaluateDomain(prompt: DomainPrompt): Promise<DomainEvaluation> {
        this.prompts.push(prompt);
        if (this.opts.failDomain && prompt.user.startsWith(`Domain: ${this.opts.failDomain} `)) {
            return { ok: false, reason: 'MODEL_FAILED', detail: 'HTTP_529', model: null, tokensIn: 0, tokensOut: 0 };
        }
        const ids = [...prompt.user.matchAll(/^\[([^\]\s]+)\]/gm)].map((m) => m[1]);
        const policyRef = /<passage id="(P\d+)"[^>]*>\nThe board approves/.exec(prompt.user)?.[1] ?? 'P1';
        const answers: ModelAnswer[] = ids
            .filter((id) => id !== this.opts.omit)
            .map((questionId, i) => ({
                questionId,
                verdict: i < 2 ? 'MET' : 'NOT_MET',
                rationale: i < 2 ? 'The policy is approved by the board.' : 'Nothing shows this.',
                gap: i < 2 ? '' : 'No evidence of this control.',
                remediation: i < 2 ? [] : ['Write the procedure.', 'Approve it.'],
                citations:
                    i === 0
                        ? [{ passage: policyRef, quote: 'the board approves the information security policy every year' }]
                        : i === 1
                          ? [{ passage: policyRef, quote: 'the board signed off a business continuity plan' }]
                          : [],
            }));
        return { ok: true, answers, model: this.model, tokensIn: 1000, tokensOut: 200 };
    }
}

async function seedQuestionBank(): Promise<{ domains: number; questions: number; firstDomain: string; firstQuestion: string }> {
    // The global reference bank, exactly as `prisma/seed.ts` loads it: idempotent upserts.
    const bank = require('../../prisma/fixtures/nis2-gap-assessment.json') as {
        domains: Array<{ id: number; code: string; name: object; description: object; day: number }>;
        questions: Array<Record<string, unknown> & { id: string; domain: number }>;
    };
    for (const d of bank.domains) {
        const data = { code: d.code, name: d.name, description: d.description, day: d.day };
        await globalPrisma.nis2GapDomain.upsert({ where: { id: d.id }, update: data, create: { id: d.id, ...data } });
    }
    for (const q of bank.questions) {
        const data = {
            domainId: q.domain,
            text: q.text as object,
            plainText: q.plainText as object,
            legalBasis: q.legalBasis as string,
            criticality: q.criticality as string,
            respondent: q.respondent as string,
            consequence: q.consequence as string,
            fineExposure: q.fineExposure as boolean,
            timeToFix: q.timeToFix as string,
            day: q.day as number,
            dependsOn: q.dependsOn as string[],
        };
        await globalPrisma.nis2GapQuestion.upsert({ where: { id: q.id }, update: data, create: { id: q.id, ...data } });
    }
    const domains = await globalPrisma.nis2GapDomain.findMany({
        where: { questions: { some: {} } },
        orderBy: [{ day: 'asc' }, { id: 'asc' }],
        select: { id: true, code: true },
    });
    const firstQuestion = await globalPrisma.nis2GapQuestion.findFirstOrThrow({
        where: { domainId: domains[0].id },
        orderBy: [{ day: 'asc' }, { id: 'asc' }],
        select: { id: true },
    });
    return {
        domains: domains.length,
        questions: await globalPrisma.nis2GapQuestion.count(),
        firstDomain: domains[0].code,
        firstQuestion: firstQuestion.id,
    };
}

async function assessmentWithFile(tenantId: string, status: 'READY' | 'PENDING'): Promise<string> {
    const assessmentId = (
        await globalPrisma.nis2ExternalAssessment.create({ data: { tenantId, title: `Client ${randomUUID().slice(0, 4)}` } })
    ).id;
    const record = await globalPrisma.fileRecord.create({
        data: {
            tenantId,
            pathKey: `${tenantId}/${randomUUID()}.txt`,
            originalName: 'isms.txt',
            mimeType: 'text/plain',
            sizeBytes: 10,
            sha256: 'b'.repeat(64),
            status: 'STORED',
            scanStatus: 'CLEAN',
            uploadedByUserId: USER,
        },
    });
    const file = await globalPrisma.nis2ExternalAssessmentFile.create({
        data: {
            tenantId,
            assessmentId,
            fileRecordId: record.id,
            originalName: 'isms.txt',
            status,
            ...(status === 'READY' ? { chunkCount: PASSAGES.length, charCount: PASSAGES.join('').length } : {}),
        },
    });
    if (status === 'READY') {
        await runInTenantContext(ctxOf(tenantId), (db) =>
            db.nis2ExternalAssessmentChunk.createMany({
                data: PASSAGES.map((text, position) => ({ tenantId, fileId: file.id, position, kind: 'text', text })),
            }),
        );
    }
    return assessmentId;
}

async function setSettings(tenantId: string, opts: { residency: 'EXTERNAL' | 'LOCAL_ONLY'; acknowledged: boolean }) {
    const data = {
        aiResidency: opts.residency,
        externalAiBusinessDataAckAt: opts.acknowledged ? new Date() : null,
        externalAiBusinessDataAckByUserId: opts.acknowledged ? USER : null,
    };
    await globalPrisma.tenantSecuritySettings.upsert({ where: { tenantId }, update: data, create: { tenantId, ...data } });
}

async function queuedRun(tenantId: string, assessmentId: string): Promise<string> {
    return (
        await globalPrisma.nis2ExternalEvaluationRun.create({ data: { tenantId, assessmentId, requestedById: USER } })
    ).id;
}

async function reasonOf(p: Promise<unknown>): Promise<unknown> {
    try {
        await p;
    } catch (err) {
        return (err as { details?: { reason?: unknown } }).details?.reason ?? (err as Error).name;
    }
    return 'NOT_REFUSED';
}

describeFn('External NIS2 assessment evaluation', () => {
    let bank: Awaited<ReturnType<typeof seedQuestionBank>>;
    let assessA = '';
    let assessB = '';

    beforeAll(async () => {
        bank = await seedQuestionBank();
        for (const id of [A, B]) {
            await globalPrisma.tenant.upsert({ where: { id }, update: {}, create: { id, name: id, slug: id } });
        }
        USER = (await globalPrisma.user.create({ data: { email: `${TAG}@example.test`, emailHash: TAG } })).id;
        await setSettings(A, { residency: 'EXTERNAL', acknowledged: true });
        await setSettings(B, { residency: 'EXTERNAL', acknowledged: true });
        assessA = await assessmentWithFile(A, 'READY');
        assessB = await assessmentWithFile(B, 'READY');
    }, 120_000);

    afterAll(async () => {
        await globalPrisma.nis2ExternalAssessment.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await globalPrisma.fileRecord.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await globalPrisma.aiDecisionLog.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await globalPrisma.tenantSecuritySettings.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await deleteAuditRowsForTenants(globalPrisma, A);
        await deleteAuditRowsForTenants(globalPrisma, B);
        await globalPrisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
        if (USER) await globalPrisma.user.deleteMany({ where: { id: USER } });
        await globalPrisma.$disconnect();
    });

    it('drafts one verdict per question, holds MET to its quote, and finishes COMPLETED', async () => {
        const runId = await queuedRun(A, assessA);
        const evaluator = new Scripted();
        const result = await runNis2ExternalEvaluation({ tenantId: A, runId }, { evaluator, embed });

        expect(result).toEqual({ outcome: 'COMPLETED', domains: bank.domains, items: bank.questions });
        expect(evaluator.prompts).toHaveLength(bank.domains);
        // The passages went out fenced, never the other tenant's.
        expect(evaluator.prompts[0].user).toContain('<passage id="P1"');
        expect(evaluator.prompts.some((p) => p.user.includes('Client B'))).toBe(false);

        const run = await globalPrisma.nis2ExternalEvaluationRun.findUniqueOrThrow({ where: { id: runId } });
        expect(run).toMatchObject({
            status: 'COMPLETED',
            statusReason: null,
            provider: 'anthropic',
            model: 'claude-opus-5-5',
            embeddingModel: embed.provider.model,
            domainsTotal: bank.domains,
            domainsDone: bank.domains,
            filesRead: 1,
            tokensIn: 1000 * bank.domains,
        });

        const view = await getNis2ExternalEvaluation(ctxOf(A), assessA);
        expect(view.items).toHaveLength(bank.questions);
        const metFirst = view.items.find((i) => i.questionId === bank.firstQuestion);
        expect(metFirst).toMatchObject({ verdict: 'MET', verdictReason: null, citationsDropped: 0 });
        expect(metFirst?.citations).toEqual([
            expect.objectContaining({ fileName: 'isms.txt', quote: 'the board approves the information security policy every year' }),
        ]);
        // The second question claimed MET on a quote the documents never say.
        const lowered = view.items.filter((i) => i.verdictReason === 'NO_VERIFIED_CITATION');
        expect(lowered).toHaveLength(bank.domains);
        expect(lowered[0]).toMatchObject({ verdict: 'NO_EVIDENCE', modelVerdict: 'MET', citations: [], citationsDropped: 1 });
        expect(view.items.find((i) => i.verdict === 'NOT_MET')?.remediation).toEqual(['Write the procedure.', 'Approve it.']);

        // Stored encrypted: the rationale is not the plaintext at rest.
        const raw = await globalPrisma.$queryRaw<Array<{ rationale: string }>>`
            SELECT "rationale" FROM "Nis2ExternalEvaluationItem" WHERE "runId" = ${runId} AND "verdict" = 'MET' LIMIT 1`;
        expect(raw[0].rationale).not.toContain('The policy is approved');

        // One Art 12 record per domain, naming no passage text.
        const decisions = await globalPrisma.aiDecisionLog.findMany({
            where: { tenantId: A, feature: EVALUATION_DECISION_FEATURE, sessionRef: runId },
            select: { model: true, outputSummary: true },
        });
        expect(decisions).toHaveLength(bank.domains);
        expect(decisions.every((d) => d.model === 'claude-opus-5-5')).toBe(true);
        expect(decisions.some((d) => (d.outputSummary ?? '').includes('board approves'))).toBe(false);
    }, 120_000);

    it('a run is claimed once: a second worker does nothing', async () => {
        const runId = await queuedRun(A, assessA);
        await runNis2ExternalEvaluation({ tenantId: A, runId }, { evaluator: new Scripted(), embed });
        const again = new Scripted();
        expect(await runNis2ExternalEvaluation({ tenantId: A, runId }, { evaluator: again, embed })).toMatchObject({
            outcome: 'NOT_QUEUED',
        });
        expect(again.prompts).toHaveLength(0);
    }, 120_000);

    it('a failed domain and an omitted question end NOT_ASSESSED, and the run PARTIAL', async () => {
        const runId = await queuedRun(A, assessA);
        const result = await runNis2ExternalEvaluation(
            { tenantId: A, runId },
            { evaluator: new Scripted({ failDomain: bank.firstDomain, omit: 'never-a-question' }), embed },
        );
        expect(result.outcome).toBe('PARTIAL');
        expect(result.items).toBe(bank.questions);
        expect(result.reason).toBe('MODEL_FAILED');
        const items = await globalPrisma.nis2ExternalEvaluationItem.findMany({
            where: { runId, verdict: 'NOT_ASSESSED' },
            select: { verdictReason: true, questionId: true },
        });
        expect(items.length).toBeGreaterThan(0);
        expect(new Set(items.map((i) => i.verdictReason))).toEqual(new Set(['MODEL_FAILED']));
        expect(items.map((i) => i.questionId)).toContain(bank.firstQuestion);

        const omitRun = await queuedRun(A, assessA);
        const omitted = await runNis2ExternalEvaluation(
            { tenantId: A, runId: omitRun },
            { evaluator: new Scripted({ omit: bank.firstQuestion }), embed },
        );
        expect(omitted).toMatchObject({ outcome: 'PARTIAL', reason: 'MODEL_OMITTED', items: bank.questions });
    }, 120_000);

    it('asks the gates again when the run starts', async () => {
        const runId = await queuedRun(A, assessA);
        await setSettings(A, { residency: 'LOCAL_ONLY', acknowledged: true });
        const evaluator = new Scripted();
        try {
            expect(await runNis2ExternalEvaluation({ tenantId: A, runId }, { evaluator, embed })).toMatchObject({
                outcome: 'FAILED',
                reason: 'LOCAL_ONLY_RESIDENCY',
            });
        } finally {
            await setSettings(A, { residency: 'EXTERNAL', acknowledged: true });
        }
        expect(evaluator.prompts).toHaveLength(0);
        expect(await globalPrisma.nis2ExternalEvaluationItem.count({ where: { runId } })).toBe(0);

        const unacked = await queuedRun(A, assessA);
        await setSettings(A, { residency: 'EXTERNAL', acknowledged: false });
        try {
            expect(await runNis2ExternalEvaluation({ tenantId: A, runId: unacked }, { evaluator, embed })).toMatchObject({
                outcome: 'FAILED',
                reason: 'EXTERNAL_AI_BUSINESS_DATA_UNACKNOWLEDGED',
            });
        } finally {
            await setSettings(A, { residency: 'EXTERNAL', acknowledged: true });
        }
        expect(evaluator.prompts).toHaveLength(0);
    }, 60_000);

    it('the start refuses by name, queues once, and closes an abandoned run', async () => {
        await globalPrisma.nis2ExternalEvaluationRun.deleteMany({ where: { tenantId: A } });
        (enqueue as jest.Mock).mockClear();

        await setSettings(A, { residency: 'LOCAL_ONLY', acknowledged: true });
        expect(await reasonOf(startNis2ExternalEvaluation(ctxOf(A), assessA))).toBe('LOCAL_ONLY_RESIDENCY');
        await setSettings(A, { residency: 'EXTERNAL', acknowledged: false });
        expect(await reasonOf(startNis2ExternalEvaluation(ctxOf(A), assessA))).toBe('EXTERNAL_AI_BUSINESS_DATA_UNACKNOWLEDGED');
        await setSettings(A, { residency: 'EXTERNAL', acknowledged: true });

        const unread = await assessmentWithFile(A, 'PENDING');
        expect(await reasonOf(startNis2ExternalEvaluation(ctxOf(A), unread))).toBe('NO_READABLE_FILE');
        expect(await reasonOf(startNis2ExternalEvaluation(makeRequestContext('EDITOR', { tenantId: A, userId: USER }), assessA))).toBe(
            'NIS2_EXTERNAL_ASSESSMENT_ADMIN_ONLY',
        );
        expect(enqueue).not.toHaveBeenCalled();
        expect(await globalPrisma.nis2ExternalEvaluationRun.count({ where: { tenantId: A } })).toBe(0);

        const first = await startNis2ExternalEvaluation(ctxOf(A), assessA);
        expect(first.status).toBe('QUEUED');
        expect(enqueue).toHaveBeenCalledWith('nis2-external-evaluate', expect.objectContaining({ tenantId: A, runId: first.id }));
        expect(await reasonOf(startNis2ExternalEvaluation(ctxOf(A), assessA))).toBe('EVALUATION_IN_PROGRESS');

        // A run nobody has moved for longer than the window is closed, and a new one starts.
        await globalPrisma.$executeRaw`
            UPDATE "Nis2ExternalEvaluationRun" SET "updatedAt" = ${new Date(Date.now() - EVALUATION_ABANDONED_AFTER_MS - 60_000)}
            WHERE "id" = ${first.id}`;
        const second = await startNis2ExternalEvaluation(ctxOf(A), assessA);
        expect(second.id).not.toBe(first.id);
        expect(await globalPrisma.nis2ExternalEvaluationRun.findUniqueOrThrow({ where: { id: first.id } })).toMatchObject({
            status: 'FAILED',
            statusReason: 'ABANDONED',
        });

        // The database holds one live run per assessment whoever writes it.
        await expect(queuedRun(A, assessA)).rejects.toThrow();
    }, 60_000);

    it("tenant B starts nothing on A's assessment and reads none of A's verdicts", async () => {
        expect(await reasonOf(startNis2ExternalEvaluation(ctxOf(B), assessA))).toBe('NotFoundError');
        expect(await reasonOf(getNis2ExternalEvaluation(ctxOf(B), assessA))).toBe('NotFoundError');

        const seen = await runInTenantContext(ctxOf(B), async (db) => ({
            runs: await db.nis2ExternalEvaluationRun.count(),
            items: await db.nis2ExternalEvaluationItem.count(),
        }));
        expect(seen).toEqual({ runs: 0, items: 0 });

        // B's own assessment is untouched by everything above, and evaluates on its own.
        expect((await getNis2ExternalEvaluation(ctxOf(B), assessB)).run).toBeNull();
    });

    it("the composite keys refuse a B run on A's assessment, and a B item on A's run", async () => {
        await expect(
            globalPrisma.nis2ExternalEvaluationRun.create({ data: { tenantId: B, assessmentId: assessA, requestedById: USER } }),
        ).rejects.toThrow();
        const aRun = await globalPrisma.nis2ExternalEvaluationRun.findFirstOrThrow({ where: { tenantId: A }, select: { id: true } });
        await expect(
            globalPrisma.nis2ExternalEvaluationItem.create({
                data: { tenantId: B, runId: aRun.id, questionId: bank.firstQuestion, domainId: 0, verdict: 'NOT_MET' },
            }),
        ).rejects.toThrow();
    });

    it('the database refuses a NOT_ASSESSED item with no reason, and a FAILED run with none', async () => {
        const aRun = await globalPrisma.nis2ExternalEvaluationRun.findFirstOrThrow({ where: { tenantId: A }, select: { id: true } });
        await expect(
            globalPrisma.nis2ExternalEvaluationItem.create({
                data: { tenantId: A, runId: aRun.id, questionId: 'q-made-up', domainId: 0, verdict: 'NOT_ASSESSED' },
            }),
        ).rejects.toThrow(/check/i);
        await expect(
            globalPrisma.nis2ExternalEvaluationRun.update({ where: { id: aRun.id }, data: { status: 'FAILED', statusReason: null } }),
        ).rejects.toThrow(/check/i);
    });
});
