/**
 * IMPORTED CLIENT DATA HAS ONE DOOR, AND WHAT IT HOLDS NEVER LEAVES BY ANOTHER
 * (Infleqt Audit 6a).
 *
 *   1. Only `AuditDatasetRepository` touches the eight tables, through a
 *      delegate, a relation of another model or raw SQL, to read or to write. So a dataset cannot be read
 *      half-loaded, changed after its seal, or written past its lease by a file
 *      that did not know the rule.
 *   2. Inside it, the statements that name a table of lines are listed, each
 *      with the state it asks for.
 *   3. What a line is worth is spelled in `kinds.ts` alone.
 *   4. No log line, thrown sentence or audit row of the dataset files names a
 *      cell, a header, a file or an error's own message: a database error
 *      quotes the row it refused.
 */
import { readFileSync } from 'fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const REPOSITORY = 'src/app-layer/repositories/AuditDatasetRepository.ts';
const TOUCHES = /\.auditDataset(?:StockRow|MovementRow|SalesRow|CostRow|PriceRow|Refusal|Mapping)?\s*\.|\b(?:FROM|JOIN|INTO|UPDATE)\s+(?:ONLY\s+)?(?:public\.)?"AuditDataset\w*"/;

/** The way in from another model: `include: { datasets: … }` on an audit, `salesRows` on a dataset. */
const BY_RELATION = /\b(?:datasets|auditDatasets|auditDatasetMappings|stockRows|movementRows|salesRows|costRows|priceRows)\s*:\s*(?:true\b|\{)/;

const sources = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] }).map((abs) => ({ rel: repoRelative(abs), code: codeOf(readFileSync(abs, 'utf8')) }));
const datasetFiles = sources.filter(({ rel }) => /audit-?dataset|audits\/datasets/i.test(rel));
const repository = sources.find(({ rel }) => rel === REPOSITORY)!.code;

describe('the tables of imported client data', () => {
    it('are touched by the repository and nothing else', () => {
        expect(sources.filter(({ code }) => TOUCHES.test(code)).map(({ rel }) => rel)).toEqual([REPOSITORY]);
    });

    it('are not reached through a relation of another model either', () => {
        expect(sources.filter(({ code }) => BY_RELATION.test(code)).map(({ rel }) => rel)).toEqual([]);
        for (const code of [
            'db.audit.findFirst({ where, include: { datasets: { include: { salesRows: true } } } })',
            'db.auditEvidenceRequest.findMany({ select: { id: true, datasets: { select: { label: true } } } })',
            'db.audit.findMany({ where: { datasets: { some: {} } } })',
            'db.tenant.findFirst({ select: { auditDatasetMappings: true } })',
        ]) {
            expect([code, BY_RELATION.test(code)]).toEqual([code, true]);
        }
        // A view that carries a list of them is no read.
        expect(BY_RELATION.test('Promise<{ datasets: DatasetView[] }>')).toBe(false);
    });

    it('covers every relation the schema gives them', () => {
        const schema = repoFiles({ under: 'prisma/schema', extensions: ['.prisma'] }).map((abs) => readFileSync(abs, 'utf8')).join('\n');
        const relations = [...schema.matchAll(/^\s+(\w+)\s+AuditDataset\w*\[\]/gm)].map((match) => match[1]!);
        expect(relations.length).toBeGreaterThan(9);
        // A dataset is reached first, so its refusals are named only inside one of the others.
        expect([...new Set(relations)].filter((name) => name !== 'refusals' && !BY_RELATION.test(`${name}: true`))).toEqual([]);
    });

    it('the pattern sees a read and a write of each kind', () => {
        for (const code of ['db.auditDataset.findMany({})', 'tx.auditDatasetSalesRow.count()', 'db.auditDatasetMapping\n  .upsert({})', 'FROM "AuditDatasetStockRow" s', 'INSERT INTO "AuditDatasetRefusal" (', 'UPDATE "AuditDataset" SET']) {
            expect([code, TOUCHES.test(code)]).toEqual([code, true]);
        }
        expect(TOUCHES.test("await import('./audit-datasets')")).toBe(false);
    });

    it('are named by nothing a Client or an External auditor reaches', () => {
        const outside = sources.filter(({ rel }) => /\/(?:client|external-audit)\/|\/(?:client|external-audit)[-\w]*\.tsx?$/.test(rel));
        expect(outside.length).toBeGreaterThan(20);
        expect(outside.filter(({ code }) => /audit-?dataset|audits\/datasets/i.test(code)).map(({ rel }) => rel)).toEqual([]);
    });

    it('have their lines named by six statements of it, each asking for a state', () => {
        /** The method, and what keeps it to the lines it may touch. */
        const asks: Record<string, RegExp> = {
            // The only read of lines for anybody.
            linesAfter: /EXISTS \(SELECT 1 FROM "AuditDataset" d [^`]*d\."status" = 'COMPLETE'/,
            // The seal and the check of a seal add up what is there; their callers hold it LOADING or COMPLETE.
            totalsStored: /count\(\*\)::int AS "rows"/,
            // A line's number and nothing of it, for the run that holds the dataset.
            lastLineStored: /SELECT "lineNo" FROM \$\{tableOf/,
            storeBatch: /"status" = 'LOADING' AND "leaseHolder" = /,
            clearNextLines: /"status" = ANY\(\$\{\[\.\.\.CLEARED_DATASET_STATUSES\]\}/,
            markLinesCleared: /"status" = ANY\(\$\{\[\.\.\.CLEARED_DATASET_STATUSES\]\}/,
        };
        // Each method up to the next one, so no order of them matters.
        const methods = repository.split('static async ').slice(1).map((text) => ({ name: /^\w+/.exec(text)![0], text }));
        expect(methods.length).toBeGreaterThan(12);
        const naming = methods.filter(({ text }) => /tableOf\(/.test(text));
        expect(naming.map(({ name }) => name).sort()).toEqual(Object.keys(asks).sort());
        expect(naming.filter(({ name, text }) => !asks[name]!.test(text)).map(({ name }) => name)).toEqual([]);
    });
});

describe('what a line is worth', () => {
    it('is spelled in kinds.ts alone', () => {
        const spelled = sources.filter(({ code }) => /round\(\s*(?:\w+\.)?"quantity"\s*\*/.test(code)).map(({ rel }) => rel);
        expect(spelled).toEqual(['src/lib/audit-datasets/kinds.ts']);
        // Nor worked out from the canonical text by hand.
        const products = datasetFiles.filter(({ code }) => /toMillionths\([^)]*\)\s*\*/.test(code)).map(({ rel }) => rel);
        expect(products).toEqual(['src/lib/audit-datasets/kinds.ts']);
    });
});

/** Each call that says something to somebody, with its whole argument list. */
function sayings(code: string): string[] {
    const found: string[] = [];
    for (const match of code.matchAll(/\b(?:logger\.\w+|log|logEvent|record|recordDenial|appendAuditEntry|new \w*Error|forbidden|internal|notFound|badRequest|conflict)\(/g)) {
        let depth = 0;
        for (let at = match.index + match[0].length - 1; at < code.length; at++) {
            if (code[at] === '(') depth++;
            else if (code[at] === ')' && --depth === 0) {
                found.push(code.slice(match.index, at + 1));
                break;
            }
        }
    }
    return found;
}

const CLIENT_WORDS = /\.message\b|\.stack\b|\bcellText\b|\.values\b|\bvalues\b|\bheaders\b|\bheaderKey\b|\bitem(?:Code|Name|Group)\b|\bdocumentNumber\b|\bsourceFileName\b|\bsheetName\b|\blabel\b|\bmappingJson\b|\breadingJson\b|String\(|(?<!failureCode\()\berr\b/;

describe('what the dataset files say', () => {
    it('is codes, counts and ids', () => {
        const all = datasetFiles.flatMap(({ rel, code }) => sayings(code).map((said) => `${rel}: ${said}`));
        // A walk that found nothing would pass.
        expect(datasetFiles.length).toBeGreaterThan(10);
        expect(all.length).toBeGreaterThan(20);
        expect(all.filter((said) => CLIENT_WORDS.test(said))).toEqual([]);
        expect(datasetFiles.filter(({ code }) => /\bconsole\./.test(code)).map(({ rel }) => rel)).toEqual([]);
    });

    it('the pattern sees a value, an error and a header', () => {
        for (const said of ['logger.warn("x", { err })', 'internal(`bad: ${err.message}`)', 'logEvent(db, ctx, { detailsJson: { label: row.label } })', 'new Error(line.values.join())', "record(run, db, 'A', 'b', { code, first: listed[0]?.cellText })", 'recordDenial(ctx, dataset.label, reason)']) {
            expect([said, sayings(said).some((s) => CLIENT_WORDS.test(s))]).toEqual([said, true]);
        }
        expect(CLIENT_WORDS.test('logger.warn("x", { code: failureCode(err) })')).toBe(false);
    });
});
