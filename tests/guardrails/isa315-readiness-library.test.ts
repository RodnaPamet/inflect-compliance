/**
 * ISA 315 IT risk areas — a readiness view, complete, originally worded, and
 * mapped onto controls a tenant already runs (#6014, docs/isa-integration-design.md).
 *
 * ── WHY THESE ASSERTIONS ────────────────────────────────────────────────────
 *
 * The International Standards on Auditing bind the AUDITOR, not the organisation
 * being audited, and they are copyright IFAC. So this library is a readiness
 * view of what a financial-statement auditor examines, carried as numbers and
 * our own paraphrase only. Four things are worth guarding:
 *
 *   · THE FILE LOADS. The library loader SKIPS an invalid file with a warning,
 *     and every other guardrail then passes over a library that never reaches a
 *     database. Loading it through `parseLibraryFile` + `loadLibrary` here throws
 *     instead.
 *   · IT SAYS WHAT IT IS. Its description and copyright line state that it is
 *     not a standard the organisation complies with and that no IAASB text is
 *     reproduced. Dropping either sentence is how a readiness view turns into a
 *     compliance claim, or a licensing one.
 *   · THE PROSE IS OURS. A length floor and no two descriptions alike, the same
 *     copy-and-adjust detector the COSO guardrail uses. It cannot judge
 *     paraphrase that is too close; only a person can.
 *   · EVERY AREA ANSWERS TO SOMETHING. Each assessable area is mapped in at
 *     least one crosswalk, every general IT control area reaches COSO P11, and
 *     every row targets an ASSESSABLE node (a row onto a grouping node resolves
 *     and writes nothing). No row is EQUAL: an auditor's area is never the same
 *     obligation as a control-framework requirement.
 *
 * Resolution of every ref against its library is `mapping-targets-exist`'s job
 * and is deliberately not repeated here.
 */
import fs from 'node:fs';
import path from 'node:path';

import yaml from 'js-yaml';

import { loadLibrary, parseLibraryFile } from '@/app-layer/libraries/library-loader';

const ROOT = path.resolve(__dirname, '../..');
const LIBS = path.join(ROOT, 'src/data/libraries');
const MAPPINGS = path.join(LIBS, 'mappings');

const SETS = {
    'isa315-to-coso.yaml': { target: 'COSO-ICF-2013', file: 'coso-icf-2013.yaml' },
    'isa315-to-iso27001.yaml': { target: 'ISO27001-2022', file: 'iso27001-2022.yaml' },
    'isa315-to-soc2.yaml': { target: 'SOC2-2017', file: 'soc2-2017.yaml' },
} as const;

const stored = parseLibraryFile(path.join(LIBS, 'isa-315-it-risk-areas.yaml'));
const library = loadLibrary(stored, 'isa-315-it-risk-areas.yaml');
const nodes = library.framework.nodes;
const areas = nodes.filter((n) => n.assessable);
const groups = nodes.filter((n) => !n.assessable);

type MappingSet = {
    source_framework_ref: string;
    target_framework_ref: string;
    mapping_entries: { source_ref: string; target_ref: string; strength: string; rationale: string }[];
};
const read = (file: string) => yaml.load(fs.readFileSync(path.join(MAPPINGS, file), 'utf8')) as MappingSet;

const assessableOf = (file: string) =>
    new Set(
        loadLibrary(parseLibraryFile(path.join(LIBS, file)), file)
            .framework.nodes.filter((n) => n.assessable)
            .map((n) => String(n.refId)),
    );

describe('the ISA 315 readiness library', () => {
    it('loads, under its own key, with four groups and nineteen areas', () => {
        expect(stored.ref_id).toBe('ISA315-IT-2019');
        expect(groups.map((n) => String(n.refId)).sort()).toEqual(
            ['ISA315-ENV', 'ISA315-GITC', 'ISA315-INFO', 'ISA315-SVC'].sort(),
        );
        expect(areas).toHaveLength(19);
    });

    it('says it is a readiness view, not a standard the organisation complies with', () => {
        expect(stored.description).toMatch(/not a standard the organisation\s+complies with/);
        expect(stored.description).toMatch(/the ISAs bind the auditor/);
    });

    it('says no IAASB text is reproduced', () => {
        expect(stored.copyright).toMatch(/reproduces no IAASB text/);
    });

    it('gives every area a description of its own, long enough to be a statement', () => {
        const descriptions = areas.map((n) => String(n.description ?? '').trim());
        for (const d of descriptions) expect(d.length).toBeGreaterThan(80);
        expect(new Set(descriptions).size).toBe(descriptions.length);
    });

    it('gives every area its expected evidence and a checklist', () => {
        for (const n of areas) {
            expect(String(n.artifacts ?? '').length).toBeGreaterThan(0);
            expect((n.checklist ?? []).length).toBeGreaterThanOrEqual(3);
        }
    });
});

describe('the ISA 315 crosswalks', () => {
    it('map from the ISA side onto COSO, ISO/IEC 27001 and SOC 2', () => {
        for (const [file, { target }] of Object.entries(SETS)) {
            const set = read(file);
            expect([set.source_framework_ref, set.target_framework_ref]).toEqual(['ISA315-IT-2019', target]);
        }
    });

    it('map every area somewhere', () => {
        const mapped = new Set(
            Object.keys(SETS).flatMap((file) => read(file).mapping_entries.map((e) => e.source_ref)),
        );
        const unmapped = areas.map((n) => String(n.refId)).filter((ref) => !mapped.has(ref));
        expect(unmapped).toEqual([]);
    });

    it('reach COSO principle 11 from every general IT control area', () => {
        const coso = read('isa315-to-coso.yaml');
        const toP11 = new Set(coso.mapping_entries.filter((e) => e.target_ref === 'P11').map((e) => e.source_ref));
        const gitc = areas.map((n) => String(n.refId)).filter((ref) => ref.startsWith('ISA315-GITC-'));
        expect(gitc.length).toBeGreaterThan(0);
        expect(gitc.filter((ref) => !toP11.has(ref))).toEqual([]);
    });

    it('target only assessable nodes, from only assessable areas, and claim no equivalence', () => {
        const sources = new Set(areas.map((n) => String(n.refId)));
        const inert: string[] = [];
        for (const [file, { file: targetFile }] of Object.entries(SETS)) {
            const targets = assessableOf(targetFile);
            for (const e of read(file).mapping_entries) {
                if (!sources.has(e.source_ref) || !targets.has(String(e.target_ref)) || e.strength === 'EQUAL') {
                    inert.push(`${file}: ${e.source_ref} -> ${e.target_ref} (${e.strength})`);
                }
            }
        }
        expect(inert).toEqual([]);
    });

    it('give every row a rationale in our own words, and no two alike', () => {
        for (const file of Object.keys(SETS)) {
            const rationales = read(file).mapping_entries.map((e) => e.rationale.trim());
            for (const r of rationales) expect(r.length).toBeGreaterThan(30);
            expect(new Set(rationales).size).toBe(rationales.length);
        }
    });
});
