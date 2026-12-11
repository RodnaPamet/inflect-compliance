/**
 * External NIS2 assessment, step 3: the assessor's review (#6289).
 *
 * Against the real database with RLS live:
 *   - an administrator accepts a draft or overrides it with a note; the draft
 *     never changes, and the note is stored encrypted;
 *   - a not-assessed question cannot be accepted, an override needs a note
 *     and another verdict, and only an administrator reviews;
 *   - the score counts NO_EVIDENCE as not met, leaves NOT_ASSESSED out, and is
 *     provisional until every scored question is confirmed;
 *   - a newer run that is still going holds the review, and a newer run that
 *     failed does not hide the reviewed verdicts;
 *   - the history lists each external assessment's latest finished run,
 *     labelled, to its own tenant only;
 *   - the database refuses a review that contradicts the draft.
 */
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';
import { DB_URL, DB_AVAILABLE } from './db-helper';
import { reviewNis2ExternalVerdict, listNis2ExternalHistory } from '@/app-layer/usecases/nis2-external-review';
import { getNis2ExternalEvaluation } from '@/app-layer/usecases/nis2-external-evaluation';
import { runInTenantContext } from '@/lib/db-context';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';

const globalPrisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: DB_URL }),
    transactionOptions: TENANT_TX_OPTIONS,
});
const describeFn = DB_AVAILABLE ? describe : describe.skip;

const TAG = `nis2rev-${randomUUID().slice(0, 8)}`;
const A = `t-${TAG}-a`;
const B = `t-${TAG}-b`;
let USER = '';

const admin = (tenantId: string) => makeRequestContext('ADMIN', { tenantId, userId: USER, role: 'ADMIN' });

async function seedQuestionBank(): Promise<string[]> {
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
    return bank.questions.slice(0, 5).map((q) => q.id);
}

/** A finished run with the given drafts, written as the job writes them. */
async function finishedRun(
    tenantId: string,
    assessmentId: string,
    drafts: Array<{ questionId: string; verdict: string; verdictReason?: string }>,
    status: 'COMPLETED' | 'PARTIAL' | 'FAILED' | 'QUEUED' = 'COMPLETED',
): Promise<string> {
    const run = await globalPrisma.nis2ExternalEvaluationRun.create({
        data: {
            tenantId,
            assessmentId,
            requestedById: USER,
            status,
            statusReason: status === 'FAILED' || status === 'PARTIAL' ? 'MODEL_FAILED' : null,
            domainsTotal: 1,
            domainsDone: status === 'COMPLETED' ? 1 : 0,
            finishedAt: status === 'QUEUED' ? null : new Date(),
        },
    });
    if (drafts.length > 0) {
        await runInTenantContext(admin(tenantId), (db) =>
            db.nis2ExternalEvaluationItem.createMany({
                data: drafts.map((d) => ({
                    tenantId,
                    runId: run.id,
                    questionId: d.questionId,
                    domainId: 0,
                    verdict: d.verdict,
                    verdictReason: d.verdictReason ?? null,
                    rationale: 'Drafted by the model.',
                })),
            }),
        );
    }
    return run.id;
}

async function reasonOf(p: Promise<unknown>): Promise<unknown> {
    try {
        await p;
    } catch (err) {
        return (err as { details?: { reason?: unknown } }).details?.reason ?? (err as Error).name;
    }
    return 'NOT_REFUSED';
}

describeFn('External NIS2 assessment review', () => {
    let q: string[] = [];
    let assessA = '';
    let runA = '';

    beforeAll(async () => {
        q = await seedQuestionBank();
        for (const id of [A, B]) {
            await globalPrisma.tenant.upsert({ where: { id }, update: {}, create: { id, name: id, slug: id } });
        }
        USER = (await globalPrisma.user.create({ data: { email: `${TAG}@example.test`, emailHash: TAG, name: 'Ana Assessor' } })).id;
        assessA = (await globalPrisma.nis2ExternalAssessment.create({ data: { tenantId: A, title: 'Client A Ltd' } })).id;
        runA = await finishedRun(A, assessA, [
            { questionId: q[0], verdict: 'MET' },
            { questionId: q[1], verdict: 'PARTIAL' },
            { questionId: q[2], verdict: 'NO_EVIDENCE' },
            { questionId: q[3], verdict: 'NOT_ASSESSED', verdictReason: 'MODEL_FAILED' },
            { questionId: q[4], verdict: 'NOT_MET' },
        ]);
    }, 60_000);

    afterAll(async () => {
        await globalPrisma.nis2ExternalAssessment.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await deleteAuditRowsForTenants(globalPrisma, A);
        await deleteAuditRowsForTenants(globalPrisma, B);
        await globalPrisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
        if (USER) await globalPrisma.user.deleteMany({ where: { id: USER } });
        await globalPrisma.$disconnect();
    });

    it('scores the drafts: NO_EVIDENCE as not met, NOT_ASSESSED left out, and provisional', async () => {
        const view = await getNis2ExternalEvaluation(admin(A), assessA);
        expect(view.reviewedRunId).toBe(runA);
        expect(view.items.every((i) => i.review === null)).toBe(true);
        expect(view.readiness).toMatchObject({ answered: 4, confirmed: 0, provisional: true, gapCount: 3 });
        expect(view.readiness?.overall).toBeGreaterThan(0);
        expect(view.readiness?.overall).toBeLessThan(100);
    });

    it('accepts a draft and overrides another with a note, leaving the drafts as they were', async () => {
        await reviewNis2ExternalVerdict(admin(A), assessA, q[0], { decision: 'ACCEPT' });
        await reviewNis2ExternalVerdict(admin(A), assessA, q[1], {
            decision: 'OVERRIDE',
            verdict: 'NOT_MET',
            note: 'The <b>policy</b> was never approved.',
        });

        const view = await getNis2ExternalEvaluation(admin(A), assessA);
        const accepted = view.items.find((i) => i.questionId === q[0]);
        const overridden = view.items.find((i) => i.questionId === q[1]);
        expect(accepted).toMatchObject({ verdict: 'MET', review: { decision: 'ACCEPTED', finalVerdict: 'MET', reviewerName: 'Ana Assessor' } });
        expect(overridden).toMatchObject({ verdict: 'PARTIAL', review: { decision: 'OVERRIDDEN', finalVerdict: 'NOT_MET' } });
        expect(overridden?.review?.note).toBe('The policy was never approved.');
        expect(view.readiness).toMatchObject({ confirmed: 2, provisional: true });

        // Encrypted at rest.
        const raw = await globalPrisma.$queryRaw<Array<{ reviewNote: string }>>`
            SELECT "reviewNote" FROM "Nis2ExternalEvaluationItem" WHERE "runId" = ${runA} AND "questionId" = ${q[1]}`;
        expect(raw[0].reviewNote).not.toContain('never approved');

        // Audited without the note.
        const audit = await globalPrisma.auditLog.findFirst({
            where: { tenantId: A, action: 'NIS2_EXTERNAL_VERDICT_REVIEWED', entity: 'Nis2ExternalEvaluationItem' },
            orderBy: { createdAt: 'desc' },
        });
        expect(JSON.stringify(audit?.detailsJson)).toContain('OVERRIDDEN');
        expect(JSON.stringify(audit?.detailsJson)).not.toContain('never approved');
    });

    it('refuses by name what a review cannot be', async () => {
        expect(await reasonOf(reviewNis2ExternalVerdict(admin(A), assessA, q[3], { decision: 'ACCEPT' }))).toBe(
            'NOT_ASSESSED_CANNOT_BE_ACCEPTED',
        );
        expect(
            await reasonOf(reviewNis2ExternalVerdict(admin(A), assessA, q[4], { decision: 'OVERRIDE', verdict: 'NOT_MET', note: 'x' })),
        ).toBe('OVERRIDE_SAME_AS_DRAFT');
        expect(
            await reasonOf(reviewNis2ExternalVerdict(admin(A), assessA, q[4], { decision: 'OVERRIDE', verdict: 'MET', note: '  ' })),
        ).toBe('OVERRIDE_NEEDS_NOTE');
        expect(
            await reasonOf(
                reviewNis2ExternalVerdict(makeRequestContext('EDITOR', { tenantId: A, userId: USER }), assessA, q[4], {
                    decision: 'ACCEPT',
                }),
            ),
        ).toBe('NIS2_EXTERNAL_ASSESSMENT_ADMIN_ONLY');
        expect(await reasonOf(reviewNis2ExternalVerdict(admin(B), assessA, q[4], { decision: 'ACCEPT' }))).toBe('NotFoundError');
        expect(await reasonOf(reviewNis2ExternalVerdict(admin(A), assessA, 'not-a-question', { decision: 'ACCEPT' }))).toBe(
            'NotFoundError',
        );
    });

    it('overriding a not-assessed question scores it, and confirming every scored one makes the score final', async () => {
        await reviewNis2ExternalVerdict(admin(A), assessA, q[3], { decision: 'OVERRIDE', verdict: 'PARTIAL', note: 'Seen on site.' });
        await reviewNis2ExternalVerdict(admin(A), assessA, q[2], { decision: 'ACCEPT', note: 'Nothing was provided.' });
        await reviewNis2ExternalVerdict(admin(A), assessA, q[4], { decision: 'ACCEPT' });
        const view = await getNis2ExternalEvaluation(admin(A), assessA);
        expect(view.readiness).toMatchObject({ answered: 5, confirmed: 5, provisional: false });
    });

    it('a failed newer run does not hide the reviewed verdicts; a live one holds the review', async () => {
        const failed = await finishedRun(A, assessA, [], 'FAILED');
        const view = await getNis2ExternalEvaluation(admin(A), assessA);
        expect(view.run?.id).toBe(failed);
        expect(view.reviewedRunId).toBe(runA);
        expect(view.items.find((i) => i.questionId === q[0])?.review?.decision).toBe('ACCEPTED');

        const live = await finishedRun(A, assessA, [], 'QUEUED');
        expect(await reasonOf(reviewNis2ExternalVerdict(admin(A), assessA, q[0], { decision: 'ACCEPT' }))).toBe(
            'EVALUATION_IN_PROGRESS',
        );
        await globalPrisma.nis2ExternalEvaluationRun.update({
            where: { id: live },
            data: { status: 'FAILED', statusReason: 'ABANDONED', finishedAt: new Date() },
        });
    });

    it('lists each external assessment in the history, scored and labelled, to its own tenant only', async () => {
        const history = await listNis2ExternalHistory(admin(A));
        expect(history).toEqual([
            expect.objectContaining({
                id: assessA,
                source: 'EXTERNAL',
                title: 'Client A Ltd',
                runId: runA,
                status: 'REVIEWED',
                answered: 5,
                confirmed: 5,
            }),
        ]);
        expect(await listNis2ExternalHistory(admin(B))).toEqual([]);
    });

    it('the database refuses a review that contradicts the draft', async () => {
        const item = await globalPrisma.nis2ExternalEvaluationItem.findFirstOrThrow({ where: { runId: runA, questionId: q[4] } });
        await expect(
            globalPrisma.nis2ExternalEvaluationItem.update({ where: { id: item.id }, data: { finalVerdict: 'MET' } }),
        ).rejects.toThrow(/check/i);
        await expect(
            globalPrisma.nis2ExternalEvaluationItem.update({
                where: { id: item.id },
                data: { reviewDecision: 'OVERRIDDEN', finalVerdict: 'MET', reviewNote: null },
            }),
        ).rejects.toThrow(/check/i);
        await expect(
            globalPrisma.nis2ExternalEvaluationItem.update({
                where: { id: item.id },
                data: { reviewDecision: null, finalVerdict: null, reviewedAt: null, reviewedById: USER },
            }),
        ).rejects.toThrow(/check/i);
    });
});
