/**
 * The RAG eval corpus holds one seed template as a PARSED evidence PDF when a
 * parser is configured (owner, 2026-12-12), so the record is for the revision
 * production runs, whose parser term names Docling.
 *
 * Real: the database (RLS), the product's policy PDF export, the evidence
 * upload, the AV webhook route that passes the file CLEAN, the index job and
 * its section chunker, the passage check. Faked: Docling itself — the parse
 * seam (`deps.files.parse`) answers as Docling would, with the template's own
 * text (read by the stub's Markdown reader and labelled as Docling's), after
 * checking it was handed the PDF the export made. The parser's
 * base URL is a placeholder nothing dials.
 */
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { DB_URL, DB_AVAILABLE } from './db-helper';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';
import { checkRagEvaluationSet } from '@/lib/ai/evals/rag-record';
import { hashForLookup } from '@/lib/security/encryption';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import type { CorpusManifest } from '../../scripts/rag-eval/corpus';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(300_000);

const ROOT = path.resolve(__dirname, '../..');
const SUITE = `ep${randomUUID().slice(0, 6)}-`;
const setCheck = checkRagEvaluationSet(JSON.parse(fs.readFileSync(path.join(ROOT, 'evals/rag/fixtures/mini-set.json'), 'utf-8')));
if (!setCheck.ok) throw new Error(setCheck.detail);
const SET = setCheck.set;
const KEY = 'access-management-policy';
const PASSAGES = SET.cases.flatMap((c) => c.groundTruth.refs.map((r) => r.passage));
const TEMPLATE_TEXT = `# Access Management Policy\n\n${PASSAGES.join('\n\n')}`;
const templateIds: string[] = [];
const ENV_KEYS = ['DOC_PARSER_BASE_URL', 'STORAGE_PROVIDER', 'FILE_STORAGE_ROOT'] as const;
const savedEnv: Record<string, string | undefined> = {};
let storageRoot = '';

/** What the parse seam was handed, and what it answers: the template's text, cut by the stub's Markdown reader. */
function fakeDocling(opts: { drop?: string } = {}) {
    const seen: Array<{ mime: string; pdf: boolean }> = [];
    const parse = async (input: { bytes: Uint8Array; mime: string }) => {
        seen.push({ mime: input.mime, pdf: Buffer.from(input.bytes.subarray(0, 5)).toString('latin1') === '%PDF-' });
        const { createStubParser } = await import('@/lib/ai/parsing/stub-provider');
        const text = opts.drop ? TEMPLATE_TEXT.split(opts.drop).join('This paragraph says something else entirely.') : TEMPLATE_TEXT;
        const read = await createStubParser().parse({ bytes: new TextEncoder().encode(text), mime: 'text/markdown' });
        if (!read.ok) throw new Error(`the fake could not read the template: ${read.reason}`);
        // As Docling answers: the stub's own answer is the plain path, never a parse.
        return { ok: true as const, document: { ...read.document, backend: 'docling' as const } };
    };
    return { parse, seen };
}

async function buildCorpus(prefix: string, files: { parse: ReturnType<typeof fakeDocling>['parse'] }): Promise<CorpusManifest> {
    const { prepareRagEvalCorpus } = await import('../../scripts/rag-eval/corpus');
    const { embedderDeps } = await import('../../scripts/rag-eval/shared');
    return prepareRagEvalCorpus({
        set: SET,
        probeTenantChunks: 10,
        scaleMultiple: 1,
        deps: { ...embedderDeps('stub', 384), files },
        slugPrefix: prefix,
        parserConfigured: true,
        pdfSourceKey: KEY,
    });
}

describeFn('the RAG eval corpus holds a seed template as a parsed evidence PDF', () => {
    let manifest: CorpusManifest;
    const docling = fakeDocling();

    beforeAll(async () => {
        for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
        storageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-eval-files-'));
        process.env.DOC_PARSER_BASE_URL = 'http://docling.invalid:5001';
        process.env.STORAGE_PROVIDER = 'local';
        process.env.FILE_STORAGE_ROOT = storageRoot;
        const prose = Array.from({ length: 40 }, (_, i) =>
            `Requirement ${i} of the operating procedures states that each owner records the review of controls for that period.`,
        ).join(' ');
        for (const [title, contentText] of [
            ['Access Management Policy', TEMPLATE_TEXT],
            [`Distractor library ${SUITE}`, prose],
        ]) {
            const t = await prisma.policyTemplate.create({ data: { title, contentText, contentType: 'MARKDOWN', source: SUITE } });
            templateIds.push(t.id);
        }
        manifest = await buildCorpus(SUITE, docling);
    });

    afterAll(async () => {
        const { purgeSoftDeletedTenants } = await import('@/app-layer/usecases/tenant-purge');
        const tenants = await prisma.tenant.findMany({ where: { slug: { startsWith: SUITE.slice(0, 8) } }, select: { id: true, slug: true } });
        const ids = tenants.map((t) => t.id);
        for (const id of ids) {
            await prisma.tenant.update({ where: { id }, data: { deletedAt: new Date('2026-01-01T00:00:00Z') } });
            await purgeSoftDeletedTenants({ tenantId: id });
        }
        await deleteAuditRowsForTenants(prisma, ids).catch(() => {});
        await prisma.tenant.deleteMany({ where: { id: { in: ids } } });
        const hashes = tenants.flatMap((t) => ['owner', 'approver'].map((who) => hashForLookup(`${who}@${t.slug}.rag-eval.test`)));
        await prisma.user.deleteMany({ where: { emailHash: { in: hashes } } });
        await prisma.policyTemplate.deleteMany({ where: { id: { in: templateIds } } });
        for (const k of ENV_KEYS) {
            if (savedEnv[k] === undefined) delete process.env[k];
            else process.env[k] = savedEnv[k];
        }
        fs.rmSync(storageRoot, { recursive: true, force: true });
        await prisma.$disconnect();
    });

    it('holds the template as evidence, not as a policy, in the answer tenant', () => {
        const sources = manifest.answerTenant.sources;
        expect(sources.map((s) => [s.sourceKey, s.kind, s.sourceModel])).toEqual([[KEY, 'seed-evidence', 'FileRecord']]);
        expect(sources[0].chunks).toBeGreaterThan(0);
        // The probe tenant still holds it as a policy: the PDF was exported from there.
        expect(manifest.probeTenant.sources.find((s) => s.sourceKey === KEY)?.kind).toBe('seed-policy');
    });

    it('parsed the PDF the product’s export made, once', () => {
        expect(docling.seen).toEqual([{ mime: 'application/pdf', pdf: true }]);
    });

    it('passed it CLEAN through the AV webhook and filed it under an evidence record', async () => {
        const file = await prisma.fileRecord.findUniqueOrThrow({
            where: { id: manifest.answerTenant.sources[0].sourceId },
            select: { scanStatus: true, mimeType: true, tenantId: true },
        });
        expect(file).toEqual({ scanStatus: 'CLEAN', mimeType: 'application/pdf', tenantId: manifest.answerTenant.id });
        expect(await prisma.evidence.count({ where: { tenantId: manifest.answerTenant.id, fileRecordId: manifest.answerTenant.sources[0].sourceId } })).toBe(1);
    });

    it('cut it with the section chunker under the configured parser’s revision', async () => {
        const rows = await prisma.knowledgeChunk.findMany({
            where: { tenantId: manifest.answerTenant.id, sourceModel: 'FileRecord' },
            select: { chunkerRevision: true },
            take: 100,
        });
        expect(rows.length).toBe(manifest.answerTenant.sources[0].chunks);
        for (const r of rows) expect(r.chunkerRevision).toMatch(/^sections@1\+docling-serve@/);
    });

    it('refuses the corpus when the parsed PDF lacks a ground-truth passage', async () => {
        const dropping = fakeDocling({ drop: PASSAGES[0] });
        await expect(buildCorpus(`${SUITE.slice(0, 8)}x-`, dropping)).rejects.toThrow(/ground-truth passage\(s\) for access-management-policy are not in the parsed PDF/);
    });
});
