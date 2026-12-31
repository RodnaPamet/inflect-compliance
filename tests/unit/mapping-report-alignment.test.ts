/**
 * The NIS2 code table the two mapping reports join on
 * (`domain/mapping-report-alignment.ts`), held to the shipped data.
 *
 * The catalogue's NIS2 rows are the directive's articles and the library's are
 * twelve domains, so nothing but this table says that `Art.21(2)(a)` is
 * `NIS2-RM`. It is derived here a second time — control template → requirement
 * code (the fixture) and control template → library node
 * (`nis2-library-map.json`, which has its own guardrail) — so a table that
 * drifts from either turns red.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { loadLibrary, parseLibraryFile } from '@/app-layer/libraries';
import {
    canonicalRequirementCode,
    ISO27001_FAMILY_URN,
    requirementCodeSpellings,
} from '@/app-layer/domain/framework-representation';
import {
    alignedLibraryRow,
    mappingReportCodes,
    NIS2_FAMILY_URN,
} from '@/app-layer/domain/mapping-report-alignment';

const ROOT = path.resolve(__dirname, '../..');
const json = <T,>(rel: string): T => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8')) as T;

const catalogue = json<{ requirements: { code: string }[]; templates: { code: string; requirementCodes?: string[]; requirements?: string[] }[] }>(
    'prisma/fixtures/nis2-control-templates.json',
);
const libraryMap = json<{ map: Record<string, string> }>('prisma/fixtures/nis2-library-map.json').map;
const articles = catalogue.requirements.map((r) => r.code);
const libraryCodes = loadLibrary(
    parseLibraryFile(path.join(ROOT, 'src/data/libraries/nis2-2022.yaml')),
    'nis2-2022.yaml',
).framework.nodes.filter((n) => n.assessable).map((n) => n.refId);

/** Articles the library has no row for: they bind Member States, or are voluntary. */
const NO_LIBRARY_ROW = ['Art.24(1)', 'Art.25', 'Art.28(1)', 'Art.29(1)', 'Art.7(1)'];

describe('the NIS2 code alignment of the mapping reports', () => {
    it('says what the control templates and the library map say together', () => {
        const derived: Record<string, string> = {};
        for (const template of catalogue.templates) {
            const row = libraryMap[template.code];
            if (!row) continue;
            for (const code of template.requirementCodes ?? template.requirements ?? []) derived[code] = row;
        }
        expect(Object.keys(derived)).toHaveLength(15);
        expect(
            Object.fromEntries(articles.flatMap((code) => {
                const row = alignedLibraryRow(NIS2_FAMILY_URN, code);
                return row ? [[code, row.code]] : [];
            })),
        ).toEqual(derived);
    });

    it('leaves exactly the five articles the library has no row for', () => {
        expect(articles.filter((code) => !alignedLibraryRow(NIS2_FAMILY_URN, code)).sort()).toEqual(NO_LIBRARY_ROW);
    });

    it('reaches every assessable library row, and marks an article sharing one as a part of it', () => {
        const byRow = new Map<string, string[]>();
        for (const code of articles) {
            const row = alignedLibraryRow(NIS2_FAMILY_URN, code);
            if (row) byRow.set(row.code, [...(byRow.get(row.code) ?? []), code]);
        }
        expect([...byRow.keys()].sort()).toEqual([...libraryCodes].sort());
        for (const sharing of byRow.values()) {
            for (const code of sharing) {
                expect([code, alignedLibraryRow(NIS2_FAMILY_URN, code)?.part]).toEqual([code, sharing.length > 1]);
            }
        }
    });

    it('never makes two articles under one library row each other\u2019s', () => {
        expect(mappingReportCodes(NIS2_FAMILY_URN, 'Art.23(1)')).toEqual(['Art.23(1)', 'NIS2-RE']);
        expect(mappingReportCodes(NIS2_FAMILY_URN, 'NIS2-RE')).toEqual(['NIS2-RE', 'Art.23(1)', 'Art.23(2)', 'Art.23(3)']);
    });

    it('stays out of the join key coverage, the SoA and readiness count with', () => {
        for (const code of [...articles, ...libraryCodes]) {
            expect(canonicalRequirementCode(NIS2_FAMILY_URN, code)).toBe(code);
            expect(requirementCodeSpellings(NIS2_FAMILY_URN, code)).toEqual([code]);
        }
    });

    it('adds nothing to a family whose codes already agree', () => {
        expect(mappingReportCodes(ISO27001_FAMILY_URN, '5.15')).toEqual(['5.15', 'A.5.15']);
        expect(alignedLibraryRow('urn:inflect:library:dora-2022', 'Art.21(2)(a)')).toBeNull();
    });
});
