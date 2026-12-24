/**
 * What the company still has to supply before a period's SAF-T file can be
 * written (Inflect Business P19). It asks the same readers the build asks, so
 * a gap it does not name is one the build would not stop at either, and it
 * answers for a month that is still open: the details are gathered while the
 * month runs, not in the fourteen days after it.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import { SAFT_GAP_CODES, SAFT_SUBJECTS_MAX, type SaftGapCode, type SaftReadiness } from '@/lib/erp/saft/contract';
import { SAFT_WARNING_CODES } from '@/lib/erp/saft/warnings';
import { SaftXmlWriter } from '@/lib/erp/saft/xml-writer';
import { filingPeriodBounds } from '@/lib/erp/filing/contract';
import { cleanFilingPeriod } from '../filing/support';
import { assertErp } from '../policy';
import { readTaxBook } from '../tax-support';
import { yearGapScan } from './annual-build';
import type { SaftStage, StageRun } from './build';
import { loadSaftCompanyInTx, saftSpanOf } from './company';
import { SaftFindings } from './findings';
import { monthGapScan } from './monthly-build';
import { findSaftMonthInTx, findSaftYearInTx } from './period';
import { stockGapScan } from './stock-build';
import { saftStockRegistry, type SaftStockSource } from './stock-source';

/** Records one transaction reads, and transactions one answer takes. A larger period is answered in part, and says so. */
const READ_AT_ONCE = 500;
const READS_MAX = 12;

/** Build findings that ask for the same thing. */
const GAP_OF: Readonly<Record<string, SaftGapCode>> = {
    PARTY_COUNTRY_UNKNOWN: 'PARTY_NUMBER', PARTY_NUMBER_INVALID: 'PARTY_NUMBER', PARTY_NUMBER_MISSING: 'PARTY_NUMBER',
    ...Object.fromEntries(SAFT_GAP_CODES.map((code) => [code, code])),
};

function warningsOf(findings: SaftFindings): SaftReadiness['warnings'] {
    const state = findings.state();
    return SAFT_WARNING_CODES.flatMap((code) => {
        const group = state[code];
        return group ? [{ code, count: group.subjects.length + group.more, subjects: group.subjects.flatMap((s) => (s.subject === null ? [] : [s.subject])) }] : [];
    });
}

function gapsOf(findings: SaftFindings): SaftReadiness['gaps'] {
    const gaps = new Map<SaftGapCode, { count: number; subjects: string[] }>();
    for (const [code, group] of Object.entries(findings.state())) {
        const gap = GAP_OF[code];
        if (!gap) continue;
        const at = gaps.get(gap) ?? { count: 0, subjects: [] };
        at.count += group.subjects.length + group.more;
        at.subjects.push(...group.subjects.flatMap((s) => (s.subject === null ? [] : [s.subject])));
        gaps.set(gap, at);
    }
    return SAFT_GAP_CODES.flatMap((code) => {
        const at = gaps.get(code);
        return at ? [{ code, count: at.count, subjects: at.subjects.slice(0, SAFT_SUBJECTS_MAX) }] : [];
    });
}

export async function getErpSaftReadiness(ctx: RequestContext, input: { bookId: string; periodLabel: string }): Promise<SaftReadiness> {
    await assertErp(ctx, 'view', 'ErpBook', input.bookId);
    const period = cleanFilingPeriod('SAF_T', input.periodLabel);
    const { periodLabel } = period;
    // The fourth kind of dataset is the corporate tax return's.
    const datasetKind = period.datasetKind as SaftReadiness['datasetKind'];
    const { tenantId } = ctx;
    const findings = new SaftFindings({}, SAFT_SUBJECTS_MAX);

    /** Pages from where the last transaction stopped, each in a transaction short enough to be sure of ending. */
    const scan = async <T>(empty: T, stages: readonly SaftStage<T>[]): Promise<boolean> => {
        let at: { stage: number; cursor: StageRun<T>['cursor'] } = { stage: 0, cursor: null };
        for (let read = 0; read < READS_MAX && at.stage < stages.length; read += 1) {
            // guardrail-allow: n+1 — at most READS_MAX transactions, each a bounded batch
            at = await runInTenantContext(ctx, async (db) => {
                const c = await loadSaftCompanyInTx(db, tenantId, await readTaxBook(db, ctx, input.bookId), saftSpanOf(periodLabel), findings);
                let { stage, cursor } = at;
                let work = 0;
                while (stage < stages.length && work < READ_AT_ONCE) {
                    // guardrail-allow: n+1 — whole pages, until this transaction has done its share
                    const page = await stages[stage].run({ db, c, w: new SaftXmlWriter(), cursor, tally: empty, createdOn: c.endsOn });
                    work += page.work;
                    cursor = page.next;
                    if (page.next === null) stage += 1;
                }
                return { stage, cursor };
            });
        }
        return at.stage >= stages.length;
    };

    const scope = { tenantId, bookId: input.bookId, ...filingPeriodBounds(periodLabel) };
    const stock = await runInTenantContext(ctx, async (db): Promise<SaftStockSource | null> => {
        const book = await readTaxBook(db, ctx, input.bookId);
        if (datasetKind === 'ON_DEMAND') {
            const { source } = saftStockRegistry;
            if (await source?.reconciled(db, scope)) return source;
            findings.block('STOCK_SOURCE_MISSING');
        } else {
            const locked = datasetKind === 'MONTHLY' ? await findSaftMonthInTx(db, tenantId, book.id, periodLabel) : await findSaftYearInTx(db, tenantId, book.id, periodLabel);
            if (!locked) findings.block('PERIOD_NOT_LOCKED', periodLabel);
        }
        return null;
    });
    const stockScan = stock && stockGapScan(stock, scope);
    const complete = datasetKind === 'ON_DEMAND' ? stockScan === null || await scan(stockScan.empty(), stockScan.stages)
        : datasetKind === 'MONTHLY' ? await scan(monthGapScan.empty(), monthGapScan.stages) : await scan(yearGapScan.empty(), yearGapScan.stages);
    const gaps = gapsOf(findings);
    return { periodLabel, datasetKind, ready: complete && gaps.length === 0, complete, gaps, warnings: warningsOf(findings) };
}
