/** The year's file: the fixed assets and what happened to them, over a closed year (Inflect Business P19). */
import { openAssetMovements, writeAsset, writeAssetMovement, writeNoAssetMovements } from '@/lib/erp/saft/write-annual';
import type { SaftFlow, SaftStage, StageRun } from './build';
import { nraAccountOf, watched } from './company';
import type { SaftYear } from './period';
import { loadAssets, type OwnParty } from './sections/assets';
import { companyFacts, startFile } from './sections/header';
import { addKey } from './tally';
import { tieYearInTx, type SaftTie } from './tie-outs';

export interface YearTally {
    assets: number;
    movements: number;
    /** The register's balances at the year's end by our own account code, debit positive. */
    balances: Record<string, string>;
    ties: SaftTie[];
}

type Run = StageRun<YearTally>;

/** An asset is written with several records, and reads two years of its history. */
const ASSET_WORK = 5;

async function page(x: Run) {
    const profile = await companyFacts(x.db, x.c);
    const own: OwnParty = { id: x.c.ownId, name: x.c.book.entityLabel, address: profile?.address ?? { street: null, number: null, detail: null, building: null, city: '-', postalCode: null, region: null, country: 'BG' } };
    return loadAssets(x.db, x.c, own, typeof x.cursor === 'number' ? x.cursor : 0);
}

const scanAssets = async (x: Run) => {
    const { entries, next } = await page(x);
    for (const e of entries) {
        x.tally.assets += e.records.length;
        x.tally.movements += e.movements.length;
        for (const b of e.balances) {
            addKey(x.tally.balances, b.account, b.minor);
            nraAccountOf(x.c, x.c.byCode.get(b.account));
        }
    }
    return { next, work: entries.length * ASSET_WORK };
};

const writeAssets = async (x: Run) => {
    const { c, w, cursor } = x;
    if (cursor === null) {
        await startFile(x, { kind: 'ANNUAL', startsOn: c.startsOn, endsOn: c.endsOn });
        w.open('MasterFilesAnnual').open('Assets');
    }
    const { entries, next } = await page(x);
    for (const e of entries) watched(c, w, e.subject, () => { for (const a of e.records) writeAsset(w, a); });
    if (next === null) w.close('Assets').close('MasterFilesAnnual').open('SourceDocumentsAnnual');
    return { next, work: entries.length * ASSET_WORK };
};

const writeMovements = async (x: Run) => {
    const { c, w, cursor, tally: t } = x;
    if (t.movements === 0) {
        writeNoAssetMovements(w);
        w.close('SourceDocumentsAnnual').close('AuditFile');
        return { next: null, work: 0 };
    }
    if (cursor === null) openAssetMovements(w, t.movements);
    const { entries, next } = await page(x);
    for (const e of entries) watched(c, w, e.subject, () => { for (const m of e.movements) writeAssetMovement(w, m); });
    if (next === null) w.close('AssetTransactions').close('SourceDocumentsAnnual').close('AuditFile');
    return { next, work: entries.length * ASSET_WORK };
};

const emptyYear = (): YearTally => ({ assets: 0, movements: 0, balances: {}, ties: [] });
const scanRegister: SaftStage<YearTally> = { name: 'SCAN_ASSETS', run: scanAssets };

/** The scan that shows what a year still wants from the company, which needs no locked year. */
export const yearGapScan = { empty: emptyYear, stages: [scanRegister] };

export function annualFlow(year: SaftYear): SaftFlow<YearTally> {
    return {
        kind: 'ANNUAL', empty: emptyYear, ties: (t) => t.ties,
        scan: [
            scanRegister,
            {
                name: 'TIE_OUTS',
                run: async ({ db, c, tally: t }) => {
                    await companyFacts(db, c);
                    // The format takes no year without an asset, and НАП publishes no record that stands for none.
                    if (t.assets === 0) c.findings.block('NO_ASSETS_IN_YEAR', null, { year: c.label });
                    await tieYearInTx(db, c, year.december.close.frozen, t.balances, t.ties);
                    return { next: null, work: 100 };
                },
            },
        ],
        write: [{ name: 'ASSETS', run: writeAssets }, { name: 'MOVEMENTS', run: writeMovements }],
        expected: (t) => ({ assets: t.assets, assetTransactions: t.movements }),
    };
}
