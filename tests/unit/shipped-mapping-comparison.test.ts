/**
 * "Compare with another framework" over the data the product ships.
 *
 * The browsable row of a framework (the control-template catalogue's, e.g.
 * `ISO27001`) and the row its mapping sets are authored against (the library's,
 * `ISO27001-2022`) are two rows with two keys. The comparison walked from the
 * browsable one alone, so from fourteen shipped frameworks it reported every
 * requirement of every other framework as "Not reached — what it adds".
 *
 * An in-memory database built from the shipped libraries, catalogues and
 * mapping sets stands in for Postgres, so the REAL usecase runs over the real
 * data; `tests/integration/framework-mapping-reports.test.ts` holds the same
 * behaviour against a real database on a synthetic catalogue.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as yaml from 'js-yaml';

import type { PrismaTx } from '@/lib/db-context';
import { loadLibrary, parseLibraryFile } from '@/app-layer/libraries';
import { alignedLibraryRow, NIS2_FAMILY_URN } from '@/app-layer/domain/mapping-report-alignment';
import { performGapAnalysis } from '@/app-layer/usecases/gap-analysis';
import { MAPPING_WALK_MAX_DEPTH } from '@/lib/mapping-report-bounds';

jest.mock('@/lib/observability/logger', () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const ROOT = path.resolve(__dirname, '../..');
const LIB_DIR = path.join(ROOT, 'src/data/libraries');
const FIXTURE_DIR = path.join(ROOT, 'prisma/fixtures');

interface FrameworkRow { id: string; key: string; name: string; sourceUrn: string | null }
interface RequirementRow { id: string; code: string; title: string; frameworkId: string; framework: FrameworkRow }
interface MappingRow {
    id: string;
    strength: string;
    rationale: null;
    sourceRequirementId: string;
    sourceRequirement: RequirementRow;
    targetRequirement: RequirementRow;
}

const frameworks: FrameworkRow[] = [];
const requirements: RequirementRow[] = [];
const mappings: MappingRow[] = [];
const shippedPairs: { source: string; target: string }[] = [];
/** The browsable (catalogue) row of a library framework, when the two differ. */
const browsableOf = new Map<string, string>();

function addFramework(key: string, sourceUrn: string | null, codes: readonly { code: string; title: string }[]) {
    if (frameworks.some((f) => f.key === key)) return;
    const framework = { id: `fw:${key}`, key, name: key, sourceUrn };
    frameworks.push(framework);
    for (const { code, title } of codes) {
        requirements.push({ id: `${key}|${code}`, code, title, frameworkId: framework.id, framework });
    }
}

for (const file of fs.readdirSync(LIB_DIR).filter((f) => f.endsWith('.yaml'))) {
    const library = loadLibrary(parseLibraryFile(path.join(LIB_DIR, file)), file);
    addFramework(
        library.framework.refId,
        library.urn,
        library.framework.nodes.filter((n) => n.assessable).map((n) => ({ code: n.refId, title: n.name ?? n.refId })),
    );
}
for (const file of fs.readdirSync(FIXTURE_DIR).filter((f) => f.endsWith('-control-templates.json'))) {
    const raw = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, file), 'utf8')) as {
        framework?: { key: string; sourceUrn?: string };
        requirements?: { code: string; title: string }[];
    };
    if (!raw.framework || !raw.requirements) continue;
    const twin = frameworks.find((f) => f.sourceUrn !== null && f.sourceUrn === raw.framework?.sourceUrn);
    if (twin && twin.key !== raw.framework.key) browsableOf.set(twin.key, raw.framework.key);
    addFramework(raw.framework.key, raw.framework.sourceUrn ?? null, raw.requirements);
}
const requirementById = new Map(requirements.map((r) => [r.id, r]));
for (const file of fs.readdirSync(path.join(LIB_DIR, 'mappings'))) {
    const set = yaml.load(fs.readFileSync(path.join(LIB_DIR, 'mappings', file), 'utf8')) as {
        source_framework_ref: string;
        target_framework_ref: string;
        mapping_entries: { source_ref: string; target_ref: string; strength: string }[];
    };
    shippedPairs.push({ source: set.source_framework_ref, target: set.target_framework_ref });
    set.mapping_entries.forEach((entry, i) => {
        const source = requirementById.get(`${set.source_framework_ref}|${entry.source_ref}`);
        const target = requirementById.get(`${set.target_framework_ref}|${entry.target_ref}`);
        if (!source || !target) return;
        mappings.push({
            id: `${file}#${i}`,
            strength: entry.strength,
            rationale: null,
            sourceRequirementId: source.id,
            sourceRequirement: source,
            targetRequirement: target,
        });
    });
}

type Filter = string | { in: string[] } | undefined;
const matches = (value: string, filter: Filter) =>
    filter === undefined || (typeof filter === 'string' ? value === filter : filter.in.includes(value));

let mappingReads = 0;
const db = {
    framework: {
        findUnique: async ({ where }: { where: { key: string } }) => frameworks.find((f) => f.key === where.key) ?? null,
        findMany: async () => frameworks,
    },
    frameworkRequirement: {
        findMany: async ({ where }: { where: { frameworkId?: Filter; code?: Filter; framework?: { sourceUrn: string } } }) =>
            requirements.filter((r) =>
                matches(r.frameworkId, where.frameworkId) &&
                matches(r.code, where.code) &&
                (where.framework === undefined || r.framework.sourceUrn === where.framework.sourceUrn)),
    },
    requirementMapping: {
        findMany: async ({ where, take }: { where: { sourceRequirementId: Filter }; take?: number }) => {
            mappingReads++;
            return mappings.filter((m) => matches(m.sourceRequirementId, where.sourceRequirementId)).slice(0, take);
        },
    },
} as unknown as PrismaTx;

async function compare(source: string, target: string) {
    const result = await performGapAnalysis(
        { sourceFrameworkKey: source, targetFrameworkKey: target, maxDepth: MAPPING_WALK_MAX_DEPTH },
        db,
    );
    if (!result) throw new Error(`nothing to compare: ${source} with ${target}`);
    return result;
}

describe('comparing shipped frameworks from the row a user can open', () => {
    it('the shipped data actually loaded', () => {
        expect(mappings.length).toBeGreaterThan(1600);
        expect(browsableOf.get('ISO27001-2022')).toBe('ISO27001');
        expect(browsableOf.get('NIS2-2022')).toBe('NIS2');
    });

    it('ISO 27001 reaches SOC 2, and says from which of its own requirements', async () => {
        const result = await compare('ISO27001', 'SOC2');
        expect(result.summary.totalTargetRequirements).toBe(17);
        expect(result.summary.notCovered).toBeLessThan(17);
        const own = new Set(requirements.filter((r) => r.framework.key === 'ISO27001').map((r) => r.code));
        const reached = result.entries.filter((e) => e.bestSource);
        expect(reached.length).toBeGreaterThan(0);
        for (const entry of reached) {
            // `5.15`, never the library's `A.5.15`.
            expect(own.has(entry.bestSource?.requirementCode ?? '')).toBe(true);
            expect(entry.bestSource?.frameworkKey).toBe('ISO27001');
        }
    });

    it('every shipped mapping set is reached from the browsable row of its source', async () => {
        const unreached: string[] = [];
        for (const { source, target } of shippedPairs) {
            const from = browsableOf.get(source) ?? source;
            const to = browsableOf.get(target) ?? target;
            const { summary } = await compare(from, to);
            if (summary.notCovered === summary.totalTargetRequirements) unreached.push(`${from} -> ${to}`);
        }
        expect(unreached).toEqual([]);
    });

    it('DORA reaches the NIS2 articles dora-to-nis2 maps, and an article is held to less than its whole library row', async () => {
        const result = await compare('DORA', 'NIS2');
        const status = new Map(result.entries.map((e) => [e.targetRequirement.requirementCode, e.status]));
        const viaLibraryRow = new Map(
            (await compare('DORA-2022', 'NIS2-2022')).entries.map((e) => [e.targetRequirement.requirementCode, e.status]),
        );
        // One article, one library row: the same answer.
        expect(viaLibraryRow.get('NIS2-RM')).toBe('PARTIALLY_COVERED');
        expect(status.get('Art.21(2)(a)')).toBe('PARTIALLY_COVERED');
        // Three articles share NIS2-RE: an overlap with the whole does not
        // say which of them it is with, so each is for review.
        expect(viaLibraryRow.get('NIS2-RE')).toBe('PARTIALLY_COVERED');
        expect(['Art.23(1)', 'Art.23(2)', 'Art.23(3)'].map((c) => status.get(c))).toEqual(Array(3).fill('REVIEW_NEEDED'));
        // The articles the library has no row for stay unreached.
        expect(['Art.24(1)', 'Art.25', 'Art.28(1)', 'Art.29(1)', 'Art.7(1)'].map((c) => status.get(c))).toEqual(
            Array(5).fill('NOT_COVERED'),
        );
    });

    it('a NIS2 article maps directly to the controls its own text is about', async () => {
        // `nis2-to-iso27001` read NIS2-AS, NIS2-CH and NIS2-CR from their letters
        // (asset security, cryptography and hashing, cyber resilience), so the
        // training article reached cryptography, and the cryptography article
        // reached malware and vulnerability management.
        const direct = (article: string) => {
            const row = alignedLibraryRow(NIS2_FAMILY_URN, article)?.code;
            return mappings
                .filter((m) => m.sourceRequirementId === `NIS2-2022|${row}`)
                .map((m) => m.targetRequirement.code)
                .sort();
        };
        expect(direct('Art.21(2)(f)')).toEqual(['A.8.15']);
        expect(direct('Art.21(2)(g)')).toEqual(['A.6.3']);
        expect(direct('Art.21(2)(h)')).toEqual(['A.8.24']);

        // And as the page reports it: the article named beside each control.
        const { entries } = await compare('NIS2', 'ISO27001');
        const from = Object.fromEntries(entries.map((e) => [
            e.targetRequirement.requirementCode,
            e.bestSource?.isDirect ? `${e.bestSource.requirementCode} ${e.status}` : null,
        ]));
        expect(from).toMatchObject({
            '8.24': 'Art.21(2)(h) PARTIALLY_COVERED',
            '6.3': 'Art.21(2)(g) PARTIALLY_COVERED',
            '8.15': 'Art.21(2)(f) REVIEW_NEEDED',
            '5.9': 'Art.21(2)(i) PARTIALLY_COVERED',
            '8.8': 'Art.21(2)(e) PARTIALLY_COVERED',
            '5.12': 'Art.21(2)(a) REVIEW_NEEDED',
            '8.7': 'Art.21(2)(a) REVIEW_NEEDED',
        });
    });

    it('a route made of overlaps alone reads Related, not partially reached', async () => {
        // Every ISO 27001 → ISO 42001 route ran through a third framework by
        // overlap after overlap, and all of them read "Partially reached".
        const { summary } = await compare('ISO27001', 'ISO42001');
        expect(summary.reviewNeeded).toBeGreaterThan(0);
        expect(summary.partiallyCovered).toBe(0);
        expect(summary.covered).toBe(0);
    });

    it('costs one mapping read per level, however large the framework is', async () => {
        for (const source of ['SOC2', 'ISO27001', 'OWASP-ASVS']) {
            mappingReads = 0;
            const { summary } = await compare(source, 'NIST-CSF-2.0');
            expect(summary.notCovered).toBeLessThan(summary.totalTargetRequirements);
            expect(mappingReads).toBeLessThanOrEqual(MAPPING_WALK_MAX_DEPTH + 1);
        }
    });
});
