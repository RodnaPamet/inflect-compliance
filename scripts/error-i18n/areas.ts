/**
 * Which file of `src/data/error-i18n/bg/` an error sentence belongs in (#6712).
 *
 * The dictionary is one file per area, so that two pull requests of two areas do
 * not write in the same file. A sentence belongs in the file of the area that
 * raises it. One that several areas raise may be in any of theirs or in
 * `platform.json`: somebody who raises a sentence that is already translated has
 * nothing to move.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import type { ErrorSource } from './sources';

export const ERROR_AREAS = ['audit', 'crm', 'erp', 'platform', 'pm'] as const;
export type ErrorArea = (typeof ERROR_AREAS)[number];
export type AreaDictionaries = Readonly<Record<ErrorArea, Readonly<Record<string, string>>>>;

const DICTIONARY_DIR = path.resolve(__dirname, '../../src/data/error-i18n/bg');

/**
 * The area of a source file: the first of its folders, or its own name, that is an
 * area or begins with one and a dash (`usecases/pm/cycle.ts`, `lib/erp-money.ts`,
 * `usecases/audit-datasets.ts`). Everything else is the Platform's.
 */
export function areaOf(file: string): ErrorArea {
    const area = /(?:^|\/)(audit|crm|erp|pm)(?=[/.-])/.exec(file)?.[1];
    return ERROR_AREAS.find((a) => a === area) ?? 'platform';
}

/** The files a sentence may stand in; a new one goes to the first of them. */
export function areasOf(source: ErrorSource): readonly ErrorArea[] {
    const raising = ERROR_AREAS.filter((area) => source.sites.some((site) => areaOf(site) === area));
    return raising.length === 1 ? raising : ['platform', ...raising.filter((area) => area !== 'platform')];
}

export function areaFile(area: ErrorArea): string {
    return `src/data/error-i18n/bg/${area}.json`;
}

export function readAreas(): AreaDictionaries {
    return Object.fromEntries(
        ERROR_AREAS.map((area) => [area, JSON.parse(fs.readFileSync(path.join(DICTIONARY_DIR, `${area}.json`), 'utf8'))]),
    ) as AreaDictionaries;
}

/** Every sentence of every area with its translation. */
export function allSentences(areas: AreaDictionaries): ReadonlyMap<string, string> {
    return new Map(ERROR_AREAS.flatMap((area) => Object.entries(areas[area])));
}

/**
 * The same sentences, each in a file it may stand in and every file sorted. A
 * sentence that is nowhere raised any more keeps its place: whether it goes is for
 * a person to say. Two translations of one sentence are refused, not chosen between.
 */
export function placed(areas: AreaDictionaries, sources: readonly ErrorSource[]): AreaDictionaries {
    const allowed = new Map(sources.map((source) => [source.source, areasOf(source)]));
    const homes = new Map<string, { area: ErrorArea; translation: string }>();
    for (const area of ERROR_AREAS) {
        for (const [sentence, translation] of Object.entries(areas[area])) {
            const may = allowed.get(sentence);
            const before = homes.get(sentence);
            if (before && before.translation !== translation) {
                throw new Error(`"${sentence}" is translated twice, in ${before.area}.json and ${area}.json, and not the same.`);
            }
            if (before) homes.set(sentence, { area: may?.[0] ?? before.area, translation });
            else homes.set(sentence, { area: !may || may.includes(area) ? area : may[0], translation });
        }
    }
    const order = ([a]: [string, unknown], [b]: [string, unknown]) => (a < b ? -1 : a > b ? 1 : 0);
    return Object.fromEntries(
        ERROR_AREAS.map((area) => [
            area,
            Object.fromEntries(
                [...homes]
                    .filter(([, home]) => home.area === area)
                    .sort(order)
                    .map(([sentence, home]) => [sentence, home.translation]),
            ),
        ]),
    ) as AreaDictionaries;
}

export function writeAreas(areas: AreaDictionaries): void {
    for (const area of ERROR_AREAS) {
        fs.writeFileSync(path.join(DICTIONARY_DIR, `${area}.json`), `${JSON.stringify(areas[area], null, 2)}\n`);
    }
}
