/**
 * VIES rows (Inflect Business P17.2): which reported supplies go in the
 * recapitulative statement, and to whom. Pure.
 *
 * Eligibility is the entry's own tax code (an intra-Community supply of goods,
 * or a service under чл. 21 ал. 2), never the customer's address: a customer in
 * another member state who was charged Bulgarian tax gives no row, and a
 * domestic-only period gives none at all. One row per customer number and
 * original period, net of credit notes.
 */
import { taxCodeOn, type ErpTaxRuleset } from './ruleset';
import type { TaxEntryFacts, TaxLine } from './registers';

/** What a row is worked out from: a whole entry, or a sum of several alike. */
export type ViesFacts = Pick<TaxEntryFacts, 'id' | 'originPeriodCode' | 'taxPointDay'> & {
    readonly counterparty: Pick<TaxEntryFacts['counterparty'], 'vatNumber'>;
    readonly lines: ReadonlyArray<Pick<TaxLine, 'taxCode' | 'baseMinor'>>;
};

export interface ViesRow {
    readonly row: number;
    readonly vatNumber: string;
    readonly goodsMinor: number;
    readonly triangularMinor: number;
    readonly servicesMinor: number;
    /** The period the tax fell due in, when it is not the statement's own. */
    readonly originPeriodCode: string | null;
    readonly entryIds: readonly string[];
}

export interface ViesStatement {
    readonly rows: readonly ViesRow[];
    readonly goodsMinor: number;
    readonly servicesMinor: number;
    readonly totalMinor: number;
    /** Entries carrying a VIES code whose customer has no VAT number to report. */
    readonly withoutNumber: readonly string[];
}

export function buildVies(ruleset: ErpTaxRuleset, periodCode: string, entries: readonly ViesFacts[]): ViesStatement {
    const groups = new Map<string, { vatNumber: string; origin: string | null; goods: number; services: number; entryIds: string[] }>();
    const withoutNumber: string[] = [];
    for (const entry of entries) {
        for (const line of entry.lines) {
            const vies = taxCodeOn(ruleset, line.taxCode, entry.taxPointDay)?.vies ?? null;
            if (vies === null) continue;
            const vatNumber = entry.counterparty.vatNumber;
            if (!vatNumber) {
                if (!withoutNumber.includes(entry.id)) withoutNumber.push(entry.id);
                continue;
            }
            const origin = entry.originPeriodCode === periodCode ? null : entry.originPeriodCode;
            const key = `${vatNumber}\u0001${origin ?? ''}`;
            const group = groups.get(key) ?? { vatNumber, origin, goods: 0, services: 0, entryIds: [] };
            if (vies === 'GOODS') group.goods += line.baseMinor;
            else group.services += line.baseMinor;
            if (!group.entryIds.includes(entry.id)) group.entryIds.push(entry.id);
            groups.set(key, group);
        }
    }
    const rows = [...groups.entries()]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([, g]) => g)
        // A customer whose supplies and credit notes cancel out in its own period has nothing to report.
        .filter((g) => g.goods !== 0 || g.services !== 0)
        .map((g, i): ViesRow => ({
            row: i + 1, vatNumber: g.vatNumber, goodsMinor: g.goods, triangularMinor: 0, servicesMinor: g.services,
            originPeriodCode: g.origin, entryIds: [...g.entryIds].sort(),
        }));
    const goodsMinor = rows.reduce((sum, r) => sum + r.goodsMinor, 0);
    const servicesMinor = rows.reduce((sum, r) => sum + r.servicesMinor, 0);
    return { rows, goodsMinor, servicesMinor, totalMinor: goodsMinor + servicesMinor, withoutNumber: withoutNumber.sort() };
}

/** Why НАП would refuse a customer number for a period, or null. */
export function viesNumberProblem(row: Pick<ViesRow, 'vatNumber' | 'servicesMinor' | 'originPeriodCode'>, periodCode: string): 'VIES_NUMBER_GB' | 'VIES_NUMBER_XI' | 'VIES_XI_SERVICES' | null {
    const period = row.originPeriodCode ?? periodCode;
    const prefix = row.vatNumber.slice(0, 2);
    if (prefix === 'GB' && period > '2020-12') return 'VIES_NUMBER_GB';
    if (prefix === 'XI' && period < '2021-01') return 'VIES_NUMBER_XI';
    if (prefix === 'XI' && row.servicesMinor !== 0) return 'VIES_XI_SERVICES';
    return null;
}
