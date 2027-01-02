/**
 * Every function that records a file through `FileRepository.createPending`
 * refuses bytes an earlier virus check found infected, or is named below with
 * the reason it does not; and nothing but the project module calls the scanner.
 *
 * Uploads are no longer checked (owner decision, 2026-12-26), so the hash of a
 * file condemned before that is all that keeps the same bytes out. What a path
 * does with such a file is proved in `evidence-infected-hash-dedup`,
 * `evidence-replace-infected-hash` and `erp-supplier-bills`; this reads the
 * list of paths from the code, so a new one that does not ask fails by name. A
 * recorder named `…InTx` is handed bytes already stored, so the asking is its
 * callers', and every caller is held to it.
 *
 * A file recorded with `fileRecord.create` directly is one Inflect wrote
 * itself, except a supplier bill, which is a person's file and asks for itself.
 * Those are listed too, so a new one is looked at.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import ts from 'typescript';
import { repoFiles } from '../helpers/repo-files';
import { codeOf, functionBodyOf } from '../helpers/source-blocks';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel: string): string => codeOf(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
const SOURCES = repoFiles()
    .map((f) => path.relative(ROOT, f))
    .filter((f) => /^src\/.*\.tsx?$/.test(f));

const ASKS = /\brefuseIfHashKnownInfected\(/;
const RECORDS = /\bFileRepository\.createPending\(/;

/** A module's top-level functions and constants: name → text. */
function topLevel(rel: string, text: string): Map<string, string> {
    const file = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true);
    const found = new Map<string, string>();
    for (const statement of file.statements) {
        if (ts.isVariableStatement(statement)) {
            for (const d of statement.declarationList.declarations) found.set(d.name.getText(file), d.getText(file));
        } else {
            const name = (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name;
            found.set(name ? name.text : `statement@${statement.pos}`, statement.getText(file));
        }
    }
    return found;
}

/** `file#function` of each recorder that asks neither itself nor through a function of its own module. */
function recordersThatDoNotAsk(rel: string, text: string, records = RECORDS): { recorders: string[]; silent: string[] } {
    const parts = topLevel(rel, text);
    const askers = [...parts].filter(([, body]) => ASKS.test(body)).map(([name]) => name);
    const recorders = [...parts].filter(([name, body]) => records.test(body.replace(new RegExp(`function ${name}\\(`), '')));
    const silent = recorders.filter(
        ([, body]) => !ASKS.test(body) && !askers.some((name) => new RegExp(`\\b${name}\\(`).test(body)),
    );
    const named = (list: [string, string][]) => list.map(([name]) => `${rel}#${name}`);
    return { recorders: named(recorders), silent: named(silent) };
}

/** Recorders handed stored bytes inside their caller's transaction. */
const HANDED_ON = /#\w+InTx$/;

/** These hand the bytes on, and the job that records them asks first (its own case below), or nobody can download what they record. */
const ASKED_BY_THE_JOB = [
    'src/app-layer/services/archive-import-rules.ts#EVIDENCE_IMPORT',
    'src/app-layer/services/nis2-external-unpack.ts#NIS2_EXTERNAL_IMPORT',
    'src/app-layer/services/stored-upload-purposes.ts#STAFF_PURPOSES',
    'src/app-layer/services/stored-upload-purposes.ts#evidencePurpose',
    'src/app-layer/usecases/audit-inventory-count-evidence.ts#INVENTORY_COUNT_UPLOAD',
    'src/app-layer/usecases/client-evidence-requests.ts#CLIENT_UPLOADS',
    // The archive itself: no evidence holds it, and it is deleted once its files were taken.
    'src/app-layer/usecases/evidence-bulk-import.ts#startEvidenceImport',
    'src/app-layer/usecases/evidence-request-templates.ts#REQUEST_TEMPLATE_UPLOADS',
];

/** Files Inflect writes itself, but for the supplier bill, which asks below. */
const RECORDED_DIRECTLY = [
    'src/app-layer/repositories/FileRepository.ts',
    'src/app-layer/usecases/access-review-agent.ts',
    'src/app-layer/usecases/access-review-connected.ts',
    'src/app-layer/usecases/access-review.ts',
    'src/app-layer/usecases/crm/delivery-notes.ts',
    'src/app-layer/usecases/crm/quote-documents.ts',
    'src/app-layer/usecases/erp/supplier-bills.ts',
    'src/app-layer/usecases/person-export/person-exports.ts',
    'src/app/api/t/[tenantSlug]/reports/pdf/generate/route.ts',
];

describe('a path that takes a file refuses a known infected hash', () => {
    const scanned = SOURCES.map((rel) => ({ rel, text: read(rel) }))
        .filter(({ text }) => RECORDS.test(text))
        .map(({ rel, text }) => recordersThatDoNotAsk(rel, text));

    it('every recorder asks', () => {
        // The evidence usecase's two paths are found, so the scan is not empty.
        expect(scanned.flatMap((s) => s.recorders)).toEqual(
            expect.arrayContaining([
                'src/app-layer/usecases/evidence.ts#recordEvidenceFileInTx',
                'src/app-layer/usecases/evidence.ts#recordEvidenceReplacementInTx',
            ]),
        );
        expect(scanned.flatMap((s) => s.silent).filter((name) => !HANDED_ON.test(name))).toEqual([]);
    });

    it('every caller of a recorder that is handed stored bytes asks', () => {
        const names = scanned.flatMap((s) => s.silent).filter((name) => HANDED_ON.test(name)).map((name) => name.split('#')[1]);
        expect(names.length).toBeGreaterThan(0);
        const calls = new RegExp(`\\b(?:${names.join('|')})\\(`);
        const callers = SOURCES.map((rel) => ({ rel, text: read(rel) })).filter(({ text }) => calls.test(text)).map(({ rel, text }) => recordersThatDoNotAsk(rel, text, calls));
        expect(callers.flatMap((c) => c.recorders)).toEqual(expect.arrayContaining([
            'src/app-layer/usecases/evidence.ts#uploadEvidenceFile',
            'src/app-layer/usecases/evidence.ts#replaceEvidenceFile',
            'src/app-layer/services/stored-upload.ts#storeUpload',
            'src/app-layer/services/stored-upload.ts#storeUploadAlone',
        ]));
        expect(callers.flatMap((c) => c.silent).sort()).toEqual(ASKED_BY_THE_JOB);
    });

    it('the finishing job asks before it records, and nothing else records for a purpose', () => {
        const uses = SOURCES.filter((rel) => /\bUPLOAD_PURPOSES\b/.test(read(rel))).sort();
        expect(uses).toEqual([
            'src/app-layer/services/stored-upload-finish.ts',
            'src/app-layer/services/stored-upload-purposes.ts',
        ]);
        expect(read('src/app-layer/usecases/stored-uploads.ts')).not.toMatch(/\.record\(/);
        const body = functionBodyOf(read('src/app-layer/services/stored-upload-finish.ts'), 'recordUpload');
        expect(ASKS.test(body.slice(0, body.indexOf('rules.record(')))).toBe(true);
    });

    it('a ZIP import asks for every file before it records it, and nothing else uses its rules to record', () => {
        const uses = SOURCES.filter((rel) => /\bARCHIVE_IMPORT_RULES\b/.test(read(rel))).sort();
        expect(uses).toEqual(['archive-import-end', 'archive-import-rules', 'archive-import'].map((name) => `src/app-layer/services/${name}.ts`));
        const source = read('src/app-layer/services/archive-import.ts');
        expect(source.match(/this\.rules\.record\(/g)).toHaveLength(1);
        expect(source.match(/this\.record\(/g)).toHaveLength(1);
        const take = source.slice(source.indexOf('private async take('), source.indexOf('await this.record('));
        expect(ASKS.test(take)).toBe(true);
    });

    it('a new path in a file that already has one that asks is still found', () => {
        const text = `
            export async function asks(db) { await refuseIfHashKnownInfected(ctx); FileRepository.createPending(db); }
            async function check() { await refuseIfHashKnownInfected(ctx); }
            export async function through(db) { await check(); FileRepository.createPending(db); }
            export const forgets = wrap(async (db) => FileRepository.createPending(db));`;
        expect(recordersThatDoNotAsk('x.ts', text).silent).toEqual(['x.ts#forgets']);
    });

    it('nothing else records a file', () => {
        const direct = SOURCES.filter((rel) => /\bfileRecord\.(?:create|createMany|upsert)\(/.test(read(rel))).sort();
        expect(direct).toEqual([...RECORDED_DIRECTLY].sort());
    });

    it('a supplier bill asks before the original is stored', () => {
        const body = functionBodyOf(read('src/app-layer/usecases/erp/supplier-bills.ts'), 'captureErpSupplierBill');
        const asked = body.indexOf("'ERP_BILL_FILE_INFECTED'");
        expect(asked).toBeGreaterThan(-1);
        expect(body.indexOf('storage.write(')).toBeGreaterThan(asked);
    });
});

describe('the scanner is the project module’s alone', () => {
    it('nothing else in src calls it', () => {
        const callers = SOURCES.filter((rel) => /\bscan(?:Buffer|Stream)\(/.test(read(rel))).sort();
        expect(callers).toEqual(['src/lib/pm/files/scanner.ts', 'src/lib/storage/av-scan.ts']);
    });
});
