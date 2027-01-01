/**
 * IMPORTED CLIENT DATA HAS ONE DOOR, AND WHAT IT HOLDS NEVER LEAVES BY ANOTHER
 * (Infleqt Audit 6a).
 *
 *   1. Only seven repositories touch the tables, through a delegate, a relation
 *      of another model or raw SQL. Two write: one the imports and their lines,
 *      the other the summaries. The inventory work (7a), the calculations over
 *      whole lists (7c) and the cut-off test (7e), read and write nothing.
 *      So a dataset cannot be read half-loaded, changed after its seal, or
 *      written past its lease by a file that did not know the rule.
 *   2. Inside it, the statements that name a table of lines are listed, each
 *      with the state it asks for.
 *   3. What a line is worth is spelled in `kinds.ts` alone.
 *   4. What the auditor adds to it is added by one repository each and never
 *      changed: the balance in the accounts, the test counts (7b), of which a count is
 *      set aside once, what the auditor makes of them, of which evidence is taken off
 *      again, the calculations (7c), of which a run is set aside once, and the
 *      cut-off tests (7e), of which a test is set aside once.
 *   5. No log line, thrown sentence or audit row of the dataset files names a
 *      cell, a header, a file or an error's own message: a database error
 *      quotes the row it refused.
 */
import { readFileSync } from 'fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const REPOSITORY = 'src/app-layer/repositories/AuditDatasetRepository.ts';
const SUMMARIES = 'src/app-layer/repositories/AuditDatasetSummaryRepository.ts';
const READS = 'src/app-layer/repositories/AuditInventoryReadRepository.ts';
const VALUATION = 'src/app-layer/repositories/AuditInventoryValuationSql.ts';
const AGEING = 'src/app-layer/repositories/AuditInventoryAgeingSql.ts';
const COMPARISON = 'src/app-layer/repositories/AuditInventoryComparisonSql.ts';
const CUTOFF = 'src/app-layer/repositories/AuditInventoryCutoffSql.ts';
const MARGIN = 'src/app-layer/repositories/AuditInventoryMarginSql.ts';
const CUTOFFS = 'src/app-layer/repositories/AuditInventoryCutoffRepository.ts';
const FOLLOW_UPS = 'src/app-layer/repositories/AuditInventoryExceptionLinkRepository.ts';
const LEDGER = 'src/app-layer/repositories/AuditInventoryLedgerRepository.ts';
const COUNTS = 'src/app-layer/repositories/AuditInventoryCountRepository.ts';
const JUDGEMENT = 'src/app-layer/repositories/AuditInventoryJudgementRepository.ts';
const RUNS = 'src/app-layer/repositories/AuditInventoryRunRepository.ts';
const TOUCHES = /\.auditDataset(?:Item|ItemMonth|GroupMonth|StockRow|MovementRow|SalesRow|CostRow|PriceRow|Refusal|Mapping)?\s*\.|\b(?:FROM|JOIN|INTO|UPDATE)\s+(?:ONLY\s+)?(?:public\.)?"AuditDataset\w*"/;

/** The way in from another model: `include: { datasets: … }` on an audit, `salesRows` on a dataset. */
const BY_RELATION = /\b(?:datasets|auditDatasets|auditDatasetMappings|stockRows|movementRows|salesRows|costRows|priceRows|summaryItems|summaryItemMonths|summaryGroupMonths|ledgerBalanceLists)\s*:\s*(?:true\b|\{)/;

const sources = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] }).map((abs) => ({ rel: repoRelative(abs), code: codeOf(readFileSync(abs, 'utf8')) }));
const datasetFiles = sources.filter(({ rel }) => /audit-?(?:dataset|inventory)|audits\/(?:datasets|inventory)/i.test(rel));
const codeOfFile = (path: string) => sources.find(({ rel }) => rel === path)!.code;
const [repository, summaries, reads, ledger, counts, judgement, valuation, runs, ageing, comparison, cutoff, cutoffs, followUps, margin] = [REPOSITORY, SUMMARIES, READS, LEDGER, COUNTS, JUDGEMENT, VALUATION, RUNS, AGEING, COMPARISON, CUTOFF, CUTOFFS, FOLLOW_UPS, MARGIN].map(codeOfFile) as [string, string, string, string, string, string, string, string, string, string, string, string, string, string];

describe('the tables of imported client data', () => {
    it('are touched by eight repositories and nothing else', () => {
        expect(sources.filter(({ code }) => TOUCHES.test(code)).map(({ rel }) => rel).sort()).toEqual([REPOSITORY, SUMMARIES, READS, VALUATION, AGEING, COMPARISON, CUTOFF, MARGIN].sort());
    });

    it('are only read by the inventory work, which asks each time that the import is complete', () => {
        expect(reads).not.toMatch(/\b(?:INSERT|UPDATE|DELETE|TRUNCATE|MERGE)\b|\$executeRaw|\.(?:create|update|upsert|delete)(?:Many|ManyAndReturn)?\(/);
        // Every statement that names items or lines, up to the next method.
        const naming = reads.split('static async ').slice(1).filter((text) => /"AuditDataset(?:Item|StockRow)"/.test(text));
        expect(naming.map((text) => /^\w+/.exec(text)![0])).toEqual(['listsWithValue', 'items', 'itemsOfCodes', 'facets', 'item', 'itemLines', 'itemElsewhere']);
        expect(naming.filter((text) => !/\$\{itemsOf\(ctx, datasetId\)\}|d\."status" = 'COMPLETE'/.test(text))).toEqual([]);
        // The draw of a test count reads the lines through one condition, and joins the names of what it drew.
        const [before] = reads.split('static async ');
        expect(before!.match(/"AuditDatasetStockRow"/g)).toHaveLength(1);
        expect(before).toMatch(/const linesOf = [^`]*`\s*"AuditDatasetStockRow" l WHERE [^`]*d\."datasetKind" = 'STOCK_LIST' AND d\."status" = 'COMPLETE' AND d\."linesRemovedAt" IS NULL/);
        expect(before!.match(/"AuditDatasetItem"/g)).toHaveLength(1);
        expect(before).toMatch(/FROM drawn d LEFT JOIN "AuditDatasetItem" i/);
        expect(reads).toMatch(/const itemsOf = [^`]*`[^`]*d\."status" = 'COMPLETE' AND d\."summaryStatus" = 'READY'/);
        // A line, only while the lines are there.
        expect(naming.find((text) => text.startsWith('itemLines'))).toMatch(/d\."linesRemovedAt" IS NULL/);
    });

    it('are read by a valuation through one condition each, that they are complete and there', () => {
        // It writes nothing, and runs nothing: whoever keeps what it finds puts it into their own statement.
        expect(valuation).not.toMatch(/\b(?:INSERT|UPDATE|DELETE|TRUNCATE|MERGE)\b|\$(?:execute|query)Raw|\bdb\b/);
        // The rows of any file.
        expect(valuation.match(/DATASET_KIND_SPECS\[kind\]\.table/g)).toHaveLength(1);
        expect(valuation).toMatch(/"\$\{DATASET_KIND_SPECS\[kind\]\.table\}"`\)\} r WHERE [^`]*d\."datasetKind" = \$\{kind\} AND d\."status" = 'COMPLETE' AND d\."linesRemovedAt" IS NULL/);
        expect(valuation).not.toMatch(/"AuditDataset(?:Stock|Movement|Sales|Cost|Price)Row"/);
        // The items, and what those that are listed are called.
        expect(valuation.match(/"AuditDatasetItem"/g)).toHaveLength(2);
        expect(valuation).toMatch(/FROM "AuditDatasetItem" i\s+WHERE [^`]*d\."datasetKind" = 'STOCK_LIST' AND d\."status" = 'COMPLETE' AND d\."summaryStatus" = 'READY'/);
        expect(valuation).toMatch(/called AS \(SELECT [^`]*FROM "AuditDatasetItem" i WHERE i\."tenantId" = \$\{ctx\.tenantId\} AND i\."datasetId" = \$\{stockDatasetId\}\)`/);
    });

    it('are read by an ageing through one condition each, that they are complete and there', () => {
        // It writes nothing and runs nothing: the run repository keeps what it finds, the read repository runs what the form reads.
        expect(ageing).not.toMatch(/\b(?:INSERT|UPDATE|DELETE|TRUNCATE|MERGE)\b|\$(?:execute|query)Raw|\bdb\b/);
        // The lines of the movements, through one condition that every file chosen is complete and has its lines.
        expect(ageing.match(/"AuditDatasetMovementRow"/g)).toHaveLength(1);
        expect(ageing).toMatch(/const movementRows = [^`]*`\s*"AuditDatasetMovementRow" r WHERE [^`]*d\."datasetKind" = 'STOCK_MOVEMENTS' AND d\."status" = 'COMPLETE' AND d\."linesRemovedAt" IS NULL\) = \$\{datasetIds\.length\}`/);
        expect(ageing).not.toMatch(/"AuditDataset(?:Stock|Sales|Cost|Price)Row"/);
        // The items of the list: as an ageing and its facts read them, and what those listed are called.
        expect(ageing.match(/"AuditDatasetItem"/g)).toHaveLength(3);
        expect(ageing.match(/FROM "AuditDatasetItem" i\s+WHERE [^`]*d\."datasetKind" = 'STOCK_LIST' AND d\."status" = 'COMPLETE' AND d\."summaryStatus" = 'READY'/g)).toHaveLength(2);
        expect(ageing).toMatch(/called AS \(SELECT [^`]*FROM "AuditDatasetItem" i WHERE i\."tenantId" = \$\{ctx\.tenantId\} AND i\."datasetId" = \$\{stockDatasetId\}\)`/);
        // Every use of the lines goes through that condition.
        expect(ageing.match(/\$\{movementRows\(ctx, [^)]*\)\}/g)).toHaveLength(3);
    });

    it('are read by a comparison through one condition each, that they are complete and there', () => {
        // It writes nothing and runs nothing: the run repository keeps what it finds, the read repository runs what it reads.
        expect(comparison).not.toMatch(/\b(?:INSERT|UPDATE|DELETE|TRUNCATE|MERGE)\b|\$(?:execute|query)Raw|\bdb\b/);
        // The lines of the list and of the movements, each through one condition that the files are complete and have their lines.
        expect(comparison.match(/"AuditDatasetStockRow"/g)).toHaveLength(1);
        expect(comparison).toMatch(/const stockRows = [^`]*`\s*"AuditDatasetStockRow" l WHERE [^`]*d\."datasetKind" = 'STOCK_LIST' AND d\."status" = 'COMPLETE' AND d\."linesRemovedAt" IS NULL\)`/);
        expect(comparison.match(/"AuditDatasetMovementRow"/g)).toHaveLength(1);
        expect(comparison).toMatch(/const movementRows = [^`]*`\s*"AuditDatasetMovementRow" r WHERE [^`]*d\."datasetKind" = 'STOCK_MOVEMENTS' AND d\."status" = 'COMPLETE' AND d\."linesRemovedAt" IS NULL\) = \$\{datasetIds\.length\}`/);
        expect(comparison).not.toMatch(/"AuditDataset(?:Item|Sales|Cost|Price)(?:Row)?"/);
        // Every use of the lines goes through those conditions.
        expect(comparison.match(/\$\{stockRows\(ctx, [^)]*\)\}/g)).toHaveLength(1);
        expect(comparison.match(/\$\{movementRows\(ctx, [^)]*\)\}/g)).toHaveLength(2);
    });

    it('are read by a cut-off test through one condition, that the file is complete and there', () => {
        // It writes nothing and runs nothing: the cut-off repository keeps what the auditor reads, the read repository runs what it reads.
        expect(cutoff).not.toMatch(/\b(?:INSERT|UPDATE|DELETE|TRUNCATE|MERGE)\b|\$(?:execute|query)Raw|\bdb\b/);
        expect(cutoff.match(/"AuditDatasetMovementRow"/g)).toHaveLength(1);
        expect(cutoff).toMatch(/const movementRows = [^`]*`\s*"AuditDatasetMovementRow" r WHERE [^`]*d\."datasetKind" = 'STOCK_MOVEMENTS' AND d\."status" = 'COMPLETE' AND d\."linesRemovedAt" IS NULL\)`/);
        expect(cutoff).not.toMatch(/"AuditDataset(?:Item|Stock|Sales|Cost|Price)(?:Row)?"/);
        // Every use of the lines goes through that condition.
        expect(cutoff.match(/\$\{movementRows\(ctx, [^)]*\)\}/g)).toHaveLength(4);
    });

    it('are read by a margin through one condition, that each file is complete and there', () => {
        // It writes nothing and runs nothing: the run repository keeps what it finds.
        expect(margin).not.toMatch(/\b(?:INSERT|UPDATE|DELETE|TRUNCATE|MERGE)\b|\$(?:execute|query)Raw|\bdb\b/);
        // The lines of the sales and of the purchases, of one kind each, through the one condition.
        expect(margin.match(/DATASET_KIND_SPECS\[kind\]\.table/g)).toHaveLength(1);
        expect(margin).toMatch(/"\$\{DATASET_KIND_SPECS\[kind\]\.table\}"`\)\} r WHERE [^`]*d\."datasetKind" = \$\{kind\} AND d\."status" = 'COMPLETE' AND d\."linesRemovedAt" IS NULL/);
        expect(margin).not.toMatch(/"AuditDataset(?:Item|Stock|Movement|Sales|Cost|Price)(?:Row)?"/);
        expect(margin.match(/\$\{rowsOf\(ctx, '(?:SALES_LINES|PURCHASE_COSTS)', [^)]*\)\}/g)).toHaveLength(2);
    });

    it('have the cut-off tests beside them, added by one repository, of which a test is only set aside and a check only added', () => {
        const TOUCHES_CUTOFFS = /\.auditInventoryCutoff(?:Test|Check)\s*\.|"AuditInventoryCutoff(?:Test|Check)"|\b(?:cutoffTests|inventoryCutoffTests|auditInventoryCutoffTests|auditInventoryCutoffChecks)\s*:\s*(?:true\b|\{)/;
        const touching = sources.filter(({ rel, code }) => TOUCHES_CUTOFFS.test(code) && !/route-permissions|encrypted-fields|person-columns/.test(rel)).map(({ rel }) => rel);
        expect(touching).toEqual([CUTOFFS]);
        expect([...cutoffs.matchAll(/\.(update|upsert|delete|create)\w*\(/g)].map((match) => match[0])).toEqual(['.create(', '.updateMany(', '.create(']);
        expect(cutoffs).toMatch(/\.auditInventoryCutoffTest\.updateMany\(\{\s*where: \{[^}]*setAsideAt: null \}/);
        expect(cutoffs).not.toMatch(/\$(?:execute|query)Raw/);
    });

    it('have what an exception was raised as beside them, only added, by one repository', () => {
        const TOUCHES_FOLLOW_UPS = /\.auditInventoryExceptionLink\s*\.|"AuditInventoryExceptionLink"|\b(?:inventoryExceptionLinks|auditInventoryExceptionLinks)\s*:\s*(?:true\b|\{)/;
        const touching = sources.filter(({ rel, code }) => TOUCHES_FOLLOW_UPS.test(code) && !/route-permissions|encrypted-fields|person-columns/.test(rel)).map(({ rel }) => rel);
        expect(touching).toEqual([FOLLOW_UPS]);
        expect([...followUps.matchAll(/\.(update|upsert|delete|create)\w*\(/g)].map((match) => match[0])).toEqual(['.createMany(']);
        expect(followUps).not.toMatch(/\$(?:execute|query)Raw/);
    });

    it('have the calculations over them beside them, added by one repository, of which a run is only set aside', () => {
        const TOUCHES_RUNS = /\.auditInventory(?:Run|RunSource|Result)\s*\.|"AuditInventory(?:Run|RunSource|Result)"|\b(?:inventoryRuns|inventoryRunSources|auditInventoryRuns)\s*:\s*(?:true\b|\{)/;
        const touching = sources.filter(({ rel, code }) => TOUCHES_RUNS.test(code) && !/route-permissions|encrypted-fields|person-columns/.test(rel)).map(({ rel }) => rel);
        expect(touching).toEqual([RUNS]);
        expect([...runs.matchAll(/\.(update|upsert|delete|create)\w*\(/g)].map((match) => match[0])).toEqual(['.updateMany(']);
        expect(runs).toMatch(/\.auditInventoryRun\.updateMany\(\{\s*where: \{[^}]*setAsideAt: null \}/);
        // The three are added by one statement.
        expect([...runs.matchAll(/\b(INSERT INTO|UPDATE|DELETE FROM) "(\w+)"/g)].map((match) => `${match[1]} ${match[2]}`)).toEqual(['INSERT INTO AuditInventoryRun', 'INSERT INTO AuditInventoryRunSource', 'INSERT INTO AuditInventoryResult']);
        expect(runs).not.toMatch(/\$executeRaw/);
    });

    it('have the balance in the accounts beside them, added by one repository and never changed', () => {
        const TOUCHES_LEDGER = /\.auditInventoryLedgerBalance(?:List)?\s*\.|"AuditInventoryLedgerBalance(?:List)?"|\binventoryLedgerBalances\s*:/;
        const touching = sources.filter(({ rel, code }) => TOUCHES_LEDGER.test(code) && !/route-permissions|encrypted-fields/.test(rel)).map(({ rel }) => rel);
        expect(touching.sort()).toEqual([LEDGER].sort());
        expect(ledger).toMatch(/\.create\(/);
        expect(ledger).not.toMatch(/\.(?:update|upsert|delete)(?:Many)?\(|\$executeRaw|\$queryRaw/);
    });

    it('have the test counts beside them, added by one repository, of which one is only set aside', () => {
        const TOUCHES_COUNTS = /\.auditInventoryCount(?:Place|Line|Entry)?\s*\.|"AuditInventoryCount(?:Place|Line|Entry)?"|\b(?:inventoryCounts|auditInventoryCounts|placeRecords)\s*:\s*(?:true\b|\{)/;
        const touching = sources.filter(({ rel, code }) => TOUCHES_COUNTS.test(code) && !/route-permissions|encrypted-fields|person-columns/.test(rel)).map(({ rel }) => rel);
        expect(touching).toEqual([COUNTS]);
        // One update in all: of a count that was not set aside yet, to set it aside.
        expect([...counts.matchAll(/\.(update|upsert|delete)\w*\(/g)].map((match) => match[0])).toEqual(['.updateMany(']);
        expect(counts).toMatch(/\.auditInventoryCount\.updateMany\(\{\s*where: \{ id: countId, tenantId: ctx\.tenantId, version, setAsideAt: null \}/);
        expect([...counts.matchAll(/\$executeRaw`([^`]*)/g)].map((match) => match[1])).toEqual([expect.stringMatching(/^SELECT pg_advisory_xact_lock\(/)]);
        expect(counts).not.toMatch(/\b(?:INSERT|UPDATE|DELETE)\b/);
    });

    it('have what the auditor makes of them beside them, added by one repository, of which only evidence is marked as taken off', () => {
        const TOUCHES_JUDGEMENT = /\.auditInventory(?:Decision|SignOff|Evidence)\s*\.|"AuditInventory(?:Decision|SignOff|Evidence)"|\b(?:inventoryDecisions|inventorySignOffs|inventoryEvidence|auditInventoryDecisions|auditInventorySignOffs|auditInventoryEvidence|inventoryWorkLinks)\s*:\s*(?:true\b|\{)/;
        const touching = sources.filter(({ rel, code }) => TOUCHES_JUDGEMENT.test(code) && !/route-permissions|encrypted-fields|person-columns/.test(rel)).map(({ rel }) => rel);
        // The register of evidence asks how often a record is attached now, and nothing more.
        expect(touching.sort()).toEqual([JUDGEMENT, 'src/app-layer/usecases/evidence.ts'].sort());
        expect(codeOfFile('src/app-layer/usecases/evidence.ts').match(/inventoryWorkLinks\s*:\s*(?:true\b|\{.*?\}\s*\}|\{)/g)).toEqual(['inventoryWorkLinks: { where: { takenOffAt: null } }']);
        // Nor from a count, whose own repository leaves them alone.
        expect(counts.match(/\b(?:decisions|signOffs|evidence)\s*:\s*(?:true\b|\{)/g)).toBeNull();
        expect([...judgement.matchAll(/\.(\w+)\.(update|upsert|delete)\w*\(/g)].map((match) => match[1])).toEqual(['auditInventoryEvidence']);
        expect(judgement).not.toMatch(/\.delete\w*\(/);
        expect(judgement.match(/\$executeRaw|\b(?:INSERT|UPDATE|DELETE)\b/g)).toBeNull();
    });

    it('are shared between the two that write: one writes imports and lines, the other the summaries', () => {
        // The first only asks whether a summary is left, before it says a dataset is cleared.
        expect([...repository.matchAll(/(\w+)\s+(?:"AuditDataset(?:Item|ItemMonth|GroupMonth)")/g)].map((match) => match[1])).toEqual(['FROM', 'FROM']);
        expect(repository).not.toMatch(/\.auditDataset(?:Item|ItemMonth|GroupMonth)\b/);
        expect(summaries).not.toMatch(/"AuditDataset(?:Stock|Movement|Sales|Cost|Price)Row"|"AuditDataset(?:Refusal|Mapping)"|\.auditDataset(?:StockRow|MovementRow|SalesRow|CostRow|PriceRow|Refusal|Mapping)\b/);
        // Of a dataset itself it writes what is said of the summaries, and its turn.
        const written = [...summaries.matchAll(/UPDATE "AuditDataset"\s+SET ([\s\S]*?)\bWHERE\b/g)].flatMap((match) => [...match[1]!.matchAll(/"(\w+)" = /g)].map((set) => set[1]!));
        written.push(...[...summaries.matchAll(/\bdata: \{([^}]*)\}/g)].flatMap((match) => [...match[1]!.matchAll(/(\w+):/g)].map((set) => set[1]!)));
        expect([...new Set(written)].sort()).toEqual(['leaseExpiresAt', 'leaseHolder', 'nextTryAt', 'summarisedAt', 'summaryCutOffs', 'summaryFailure', 'summaryStatus', 'summaryTries', 'updatedAt']);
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
        const outside = sources.filter(({ rel }) => /\/(?:client|external-audit)(?:\/|[-\w]*\.tsx?$)/.test(rel));
        expect(outside.length).toBeGreaterThan(20);
        expect(outside.filter(({ code }) => /audit-?(?:dataset|inventory)|audits\/(?:datasets|inventory)/i.test(code)).map(({ rel }) => rel)).toEqual([]);
    });

    it('have their lines named by six statements of it, each asking for a state', () => {
        /** The method, and what keeps it to the lines it may touch. */
        const asks: Record<string, RegExp> = {
            // The only read of lines for anybody.
            linesAfter: /EXISTS \(SELECT 1 FROM "AuditDataset" d [^`]*d\."status" = 'COMPLETE' AND d\."linesRemovedAt" IS NULL/,
            // The seal and the check of a seal add up what is there; their callers hold it LOADING or COMPLETE.
            totalsStored: /count\(\*\)::int AS "rows"/,
            // A line's number and nothing of it, for the run that holds the dataset.
            lastLineStored: /SELECT "lineNo" FROM \$\{tableOf/,
            storeBatch: /"status" = 'LOADING' AND "leaseHolder" = /,
            clearNextLines: /AND \$\{LINES_ARE_OVER\}/,
            markLinesCleared: /AND \$\{LINES_ARE_OVER\}/,
        };
        // Each method up to the next one, so no order of them matters.
        const methods = repository.split('static async ').slice(1).map((text) => ({ name: /^\w+/.exec(text)![0], text }));
        expect(methods.length).toBeGreaterThan(12);
        const naming = methods.filter(({ text }) => /tableOf\(/.test(text));
        expect(naming.map(({ name }) => name).sort()).toEqual(Object.keys(asks).sort());
        expect(naming.filter(({ name, text }) => !asks[name]!.test(text)).map(({ name }) => name)).toEqual([]);
        // Ended, or complete with its lines removed by a person: never one anybody may still read.
        expect(repository).toMatch(/const LINES_ARE_OVER = raw\(`\("status" IN \(\$\{CLEARED_DATASET_STATUSES\.map\([^`]*`'\$\{status\}'`\)\.join\(', '\)\}\) OR \("status" = 'COMPLETE' AND "linesRemovedAt" IS NOT NULL\)\)`\)/);
    });

    it('have their summaries added from the lines in one run that ends COMPLETE, and deleted only for a deleted dataset', () => {
        const bodyOf = (name: string) => summaries.split('static async ').find((text) => text.startsWith(`${name}(`))!;
        expect(bodyOf('settle')).toMatch(/status: 'COMPLETE', summaryStatus: 'PENDING', leaseHolder: holder/);
        expect(bodyOf('clearNext')).toMatch(/"status" = 'DELETED'/);
        expect(bodyOf('itemMonths')).toMatch(/ON d\."status" = 'COMPLETE' AND d\."summaryStatus" = 'READY' AND/);
        expect(summaries.match(/DELETE FROM/g)).toHaveLength(1);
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
