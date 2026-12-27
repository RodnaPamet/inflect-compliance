/** The valid files the cases start from, and what each was made for. */
import fs from 'node:fs';
import path from 'node:path';
import type { SaftExpected } from '@/lib/erp/saft/validator';

const read = (...parts: string[]) => fs.readFileSync(path.join(__dirname, ...parts), 'utf8');
const TAXPAYER = '999999995';

export type FixtureFile = { readonly file: string; readonly xml: string; readonly expected: SaftExpected };

function own(file: string, datasetKind: SaftExpected['datasetKind'], periodLabel: string): FixtureFile {
    return { file: `own-examples/${file}`, xml: read('own-examples', file), expected: { datasetKind, periodLabel, taxpayerId: TAXPAYER, fileName: file } };
}
function published(file: string, datasetKind: SaftExpected['datasetKind'], periodLabel: string, fileName: string): FixtureFile {
    return { file: `nra-samples/${file}`, xml: read('nra-samples', file), expected: { datasetKind, periodLabel, taxpayerId: '000999999995', fileName } };
}

export const OWN = {
    month: own('999999995_01_2027.xml', 'MONTHLY', '2027-01'),
    empty: own('999999995_02_2027.xml', 'MONTHLY', '2027-02'),
    year: own('999999995_2026.xml', 'ANNUAL', '2026'),
    demand: own('999999995_01_01_2027_31_01_2027.xml', 'ON_DEMAND', '2027-01-01..2027-01-31'),
};

export const PUBLISHED = {
    monthly: published('monthly-1.0.1.masked.xml', 'MONTHLY', '2024-12', '000999999995_12_2024.xml'),
    annual: published('annual-1.0.masked.xml', 'ANNUAL', '2022', '000999999995_2022.xml'),
    onDemand: published('on-demand-1.0.masked.xml', 'ON_DEMAND', '2022-01-01..2022-01-31', '000999999995_01_01_2022_31_01_2022.xml'),
};
