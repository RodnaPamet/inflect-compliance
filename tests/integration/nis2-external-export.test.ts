/**
 * External NIS2 assessment, step 4: the spreadsheet and the opt-in tasks (#6290).
 *
 * Against the real database with RLS live:
 *   - the workbook carries four sheets; every question's final verdict and
 *     whether an assessor confirmed it; the gaps ranked with their numbered
 *     remediation steps; the evidence index; sources named by file, page and
 *     section and NEVER quoted; the wording in the exporter's language;
 *   - an assessment with no finished run is refused, and another tenant's
 *     assessment is not found;
 *   - a task is made only for a CONFIRMED gap, by an administrator, once per
 *     gap, labelled with the assessment, and nothing but the task is made;
 *   - the export and each task are audited.
 */
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';
import JSZip from 'jszip';
import { DB_URL, DB_AVAILABLE } from './db-helper';
import { reviewNis2ExternalVerdict } from '@/app-layer/usecases/nis2-external-review';
import { getNis2ExternalEvaluation } from '@/app-layer/usecases/nis2-external-evaluation';
import {
    createNis2ExternalGapTask,
    exportNis2ExternalAssessment,
} from '@/app-layer/usecases/nis2-external-export';
import { reportWording } from '@/lib/pdf/wording';
import { runInTenantContext } from '@/lib/db-context';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';

const globalPrisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: DB_URL }),
    transactionOptions: TENANT_TX_OPTIONS,
});
const describeFn = DB_AVAILABLE ? describe : describe.skip;

const TAG = `nis2exp-${randomUUID().slice(0, 8)}`;
const A = `t-${TAG}-a`;
const B = `t-${TAG}-b`;
let USER = '';

const admin = (tenantId: string) => makeRequestContext('ADMIN', { tenantId, userId: USER, role: 'ADMIN' });
const reader = (tenantId: string) => makeRequestContext('READER', { tenantId, userId: USER, role: 'READER' });

const QUOTE = 'The CEO approved the information security policy on 3 March.';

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
    return bank.questions.slice(0, 4).map((q) => q.id);
}

async function workbook(bytes: Uint8Array): Promise<Record<string, string>> {
    const zip = await JSZip.loadAsync(bytes);
    const out: Record<string, string> = {};
    for (const name of ['xl/workbook.xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml', 'xl/worksheets/sheet3.xml', 'xl/worksheets/sheet4.xml']) {
        out[name] = (await zip.file(name)?.async('string')) ?? '';
    }
    return out;
}

/** Each row of a sheet as its cells' text, in order. */
function rowsOf(sheetXml: string): string[][] {
    return [...sheetXml.matchAll(/<row r="\d+">([\s\S]*?)<\/row>/g)].map((m) =>
        [...m[1].matchAll(/<c r="[A-Z]+\d+"[^>]*?(?:\/>|>([\s\S]*?)<\/c>)/g)].map((c) => {
            const inner = c[1] ?? '';
            const text = /<t[^>]*>([\s\S]*?)<\/t>/.exec(inner)?.[1] ?? /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? '';
            return text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
        }),
    );
}

async function reasonOf(p: Promise<unknown>): Promise<unknown> {
    try {
        await p;
    } catch (err) {
        return (err as { details?: { reason?: unknown } }).details?.reason ?? (err as Error).name;
    }
    return 'NOT_REFUSED';
}

describeFn('External NIS2 assessment spreadsheet and tasks', () => {
    let q: string[] = [];
    let assessA = '';
    let emptyA = '';
    let fileId = '';

    beforeAll(async () => {
        q = await seedQuestionBank();
        for (const id of [A, B]) {
            await globalPrisma.tenant.upsert({ where: { id }, update: {}, create: { id, name: id, slug: id } });
        }
        USER = (await globalPrisma.user.create({ data: { email: `${TAG}@example.test`, emailHash: TAG, name: 'Ana Assessor' } })).id;
        assessA = (await globalPrisma.nis2ExternalAssessment.create({ data: { tenantId: A, title: 'Client A Ltd' } })).id;
        emptyA = (await globalPrisma.nis2ExternalAssessment.create({ data: { tenantId: A, title: 'Not evaluated' } })).id;
        const record = await globalPrisma.fileRecord.create({
            data: {
                tenantId: A,
                pathKey: `${A}/${randomUUID()}.txt`,
                originalName: 'isms-policy.pdf',
                mimeType: 'application/pdf',
                sizeBytes: 10,
                sha256: 'c'.repeat(64),
                status: 'STORED',
                scanStatus: 'CLEAN',
                uploadedByUserId: USER,
            },
        });
        fileId = (
            await globalPrisma.nis2ExternalAssessmentFile.create({
                data: { tenantId: A, assessmentId: assessA, fileRecordId: record.id, originalName: 'isms-policy.pdf', status: 'READY', chunkCount: 3, charCount: 300 },
            })
        ).id;
        const run = await globalPrisma.nis2ExternalEvaluationRun.create({
            data: { tenantId: A, assessmentId: assessA, requestedById: USER, status: 'COMPLETED', domainsTotal: 1, domainsDone: 1, finishedAt: new Date() },
        });
        const citation = JSON.stringify([
            { fileId, fileName: 'isms-policy.pdf', page: 4, sectionPath: 'Governance > Approval', quote: QUOTE },
        ]);
        await runInTenantContext(admin(A), (db) =>
            db.nis2ExternalEvaluationItem.createMany({
                data: [
                    { questionId: q[0], verdict: 'MET', citations: citation, rationale: 'The policy is approved.' },
                    {
                        questionId: q[1],
                        verdict: 'PARTIAL',
                        gap: 'No review cycle is defined.',
                        remediation: JSON.stringify(['Define an annual review.', 'Record each review.']),
                        citations: citation,
                    },
                    { questionId: q[2], verdict: 'NO_EVIDENCE', gap: 'No incident procedure was provided.', remediation: JSON.stringify(['Write the procedure.']) },
                    { questionId: q[3], verdict: 'NOT_ASSESSED', verdictReason: 'MODEL_FAILED' },
                ].map((d) => ({ tenantId: A, runId: run.id, domainId: 0, ...d })),
            }),
        );
        await reviewNis2ExternalVerdict(admin(A), assessA, q[0], { decision: 'ACCEPT' });
        await reviewNis2ExternalVerdict(admin(A), assessA, q[1], { decision: 'OVERRIDE', verdict: 'NOT_MET', note: 'Never reviewed since 2019.' });
    }, 60_000);

    afterAll(async () => {
        await globalPrisma.task.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await globalPrisma.nis2ExternalAssessment.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await globalPrisma.fileRecord.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await deleteAuditRowsForTenants(globalPrisma, A);
        await deleteAuditRowsForTenants(globalPrisma, B);
        await globalPrisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
        if (USER) await globalPrisma.user.deleteMany({ where: { id: USER } });
        await globalPrisma.$disconnect();
    });

    it('exports four sheets: verdicts, ranked gaps with steps, and the evidence index, naming sources without quoting them', async () => {
        const { filename, bytes } = await exportNis2ExternalAssessment(reader(A), assessA, await reportWording('en'));
        expect(filename).toBe('nis2-external-client-a-ltd.xlsx');
        const xml = await workbook(bytes);
        expect(xml['xl/workbook.xml']).toContain('name="Summary"');
        expect(xml['xl/workbook.xml']).toContain('name="Gaps &amp; remediation"');
        expect(xml['xl/workbook.xml']).toContain('name="Evidence index"');
        // Never the client's own words.
        const everySheet = Object.values(xml).join('\n');
        expect(everySheet).not.toContain('approved the information security policy');

        const summary = rowsOf(xml['xl/worksheets/sheet1.xml']);
        expect(summary).toContainEqual(['Assessment', 'Client A Ltd']);
        expect(summary.find((r) => r[0] === 'Score status')?.[1]).toMatch(/^Provisional/);
        expect(summary).toContainEqual(['Gaps', '2']);

        const assessment = rowsOf(xml['xl/worksheets/sheet2.xml']);
        expect(assessment).toHaveLength(5); // header + four questions
        const row = (id: string) => assessment.find((r) => r[1] === id) ?? [];
        expect(row(q[0]).slice(5, 8)).toEqual(['Met', 'Confirmed by assessor', '']);
        expect(row(q[1]).slice(5, 8)).toEqual(['Not met', 'Overridden by assessor', 'Partly met']);
        expect(row(q[1])[10]).toBe('Never reviewed since 2019.');
        expect(row(q[1])[11]).toBe('isms-policy.pdf, p. 4, Governance > Approval');
        expect(row(q[2]).slice(5, 7)).toEqual(['No evidence', 'AI draft']);
        expect(row(q[3])[5]).toBe('Not assessed');

        const gaps = rowsOf(xml['xl/worksheets/sheet3.xml']).slice(1);
        expect(gaps.map((r) => r[3]).sort()).toEqual([q[1], q[2]].sort());
        expect(gaps.map((r) => r[0])).toEqual(['1', '2']);
        expect(gaps.find((r) => r[3] === q[1])?.[10]).toBe('1. Define an annual review.\n2. Record each review.');

        const evidence = rowsOf(xml['xl/worksheets/sheet4.xml']).slice(1);
        expect(evidence).toEqual([['isms-policy.pdf', 'Read', '', '3', [q[0], q[1]].sort().join(', '), '2']]);

        const audit = await globalPrisma.auditLog.findFirst({
            where: { tenantId: A, action: 'NIS2_EXTERNAL_ASSESSMENT_EXPORTED', entityId: assessA },
        });
        expect(audit).not.toBeNull();
    });

    it('writes the spreadsheet in the exporter\'s language', async () => {
        const { bytes } = await exportNis2ExternalAssessment(reader(A), assessA, await reportWording('bg'));
        const xml = await workbook(bytes);
        expect(xml['xl/workbook.xml']).toContain('name="Обобщение"');
        const assessment = rowsOf(xml['xl/worksheets/sheet2.xml']);
        expect(assessment.find((r) => r[1] === q[0])?.[5]).toBe('Изпълнено');
    });

    it('refuses an assessment with no finished evaluation, and another tenant\'s', async () => {
        const w = await reportWording('en');
        expect(await reasonOf(exportNis2ExternalAssessment(admin(A), emptyA, w))).toBe('NO_FINISHED_EVALUATION');
        expect(await reasonOf(exportNis2ExternalAssessment(admin(B), assessA, w))).toBe('NotFoundError');
    });

    it('makes a task only for a confirmed gap, once, labelled with the assessment, and nothing else', async () => {
        const [risksBefore, controlsBefore] = await Promise.all([
            globalPrisma.risk.count({ where: { tenantId: A } }),
            globalPrisma.control.count({ where: { tenantId: A } }),
        ]);
        expect(await reasonOf(createNis2ExternalGapTask(admin(A), assessA, q[2]))).toBe('VERDICT_NOT_CONFIRMED');
        expect(await reasonOf(createNis2ExternalGapTask(admin(A), assessA, q[0]))).toBe('NOT_A_GAP');
        expect(await reasonOf(createNis2ExternalGapTask(reader(A), assessA, q[1]))).toBe('NIS2_EXTERNAL_ASSESSMENT_ADMIN_ONLY');
        expect(await reasonOf(createNis2ExternalGapTask(admin(B), assessA, q[1]))).toBe('NotFoundError');

        const first = await createNis2ExternalGapTask(admin(A), assessA, q[1]);
        expect(first.created).toBe(true);
        const again = await createNis2ExternalGapTask(admin(A), assessA, q[1]);
        expect(again).toEqual({ taskId: first.taskId, key: first.key, created: false });

        const task = await runInTenantContext(admin(A), (db) => db.task.findFirst({ where: { id: first.taskId } }));
        expect(task?.title).toMatch(/^Remediate \(Client A Ltd\): /);
        expect(task?.type).toBe('CONTROL_GAP');
        expect(task?.description).toContain('Define an annual review.');
        expect(task?.metadataJson).toMatchObject({ source: 'NIS2_EXTERNAL_GAP', assessmentId: assessA, questionId: q[1] });
        expect(await globalPrisma.task.count({ where: { tenantId: A } })).toBe(1);
        expect(await globalPrisma.risk.count({ where: { tenantId: A } })).toBe(risksBefore);
        expect(await globalPrisma.control.count({ where: { tenantId: A } })).toBe(controlsBefore);

        const view = await getNis2ExternalEvaluation(admin(A), assessA);
        expect(view.items.find((i) => i.questionId === q[1])?.gapTask).toEqual({ id: first.taskId, key: first.key });
        expect(view.items.find((i) => i.questionId === q[2])?.gapTask).toBeNull();
        expect(await globalPrisma.auditLog.count({ where: { tenantId: A, action: 'NIS2_EXTERNAL_GAP_TASK_CREATED' } })).toBe(1);
    });
});
