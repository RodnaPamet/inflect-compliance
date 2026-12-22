/**
 * Customers and suppliers in a SAF-T file (Inflect Business P19): who each one
 * is, and what it owed at the start and at the end of the period.
 *
 * A name and an address are read here, printed and forgotten: a finding names
 * the record, because a person's name or number has no place in one.
 */
import type { PrismaTx } from '@/lib/db-context';
import { dateAsDay } from '@/lib/erp/books';
import { vatPrefixOfCountry } from '@/lib/erp/vat/ruleset';
import { saftPartyId } from '@/lib/erp/saft/identification';
import type { SaftAddress } from '@/lib/erp/saft/profile-rules';
import type { SaftPartyRecord, SaftStructure } from '@/lib/erp/saft/records';
import { nraAccountOf, isPartyAccount, type SaftCompany } from '../company';
import { newestSaftPartiesInTx } from '../profile';
import { closingOf, ledgerPartyIdsInTx, partySumsInTx, type LedgerSum, type PartySide } from './ledger-sums';

export const PARTY_PAGE = 500;
const NOWHERE: SaftAddress = { street: null, number: null, detail: null, building: null, city: '-', postalCode: null, region: null, country: 'BG' };

/** One counterparty as the file names it. */
export interface SaftParty {
    readonly recordId: string;
    readonly id: string;
    readonly structure: SaftStructure;
}

const registrations = {
    where: { registrationKind: { in: ['VAT', 'COMPANY'] as ('VAT' | 'COMPANY')[] } }, orderBy: { validFrom: 'desc' as const }, take: 50,
    select: { registrationKind: true, countryCode: true, registrationNumber: true, validFrom: true, validTo: true },
};
const partySelect = { id: true, legalName: true, partyKind: true, countryCode: true, taxRegistrations: registrations };

async function recordsOf(db: PrismaTx, tenantId: string, side: PartySide, ids: readonly string[]) {
    const where = { tenantId, id: { in: [...ids] } };
    if (side === 'CUSTOMER') {
        const rows = await db.erpCustomer.findMany({ where, take: ids.length, select: { ...partySelect, customerNumber: true } });
        return rows.map(({ customerNumber, ...r }) => ({ ...r, number: customerNumber }));
    }
    const rows = await db.erpSupplier.findMany({ where, take: ids.length, select: { ...partySelect, supplierNumber: true } });
    return rows.map(({ supplierNumber, ...r }) => ({ ...r, number: supplierNumber }));
}

/** The named parties, each checked. What one lacks is reported, and the file is not written while anything is. */
export async function loadSaftParties(db: PrismaTx, c: SaftCompany, side: PartySide, wanted: Iterable<string>): Promise<Map<string, SaftParty>> {
    const ids = [...new Set(wanted)];
    if (ids.length === 0) return new Map();
    const rows = await recordsOf(db, c.tenantId, side, ids);
    const details = await newestSaftPartiesInTx(db, c.tenantId, c.book.id, side, rows.map((r) => ({ id: r.id, countryCode: r.countryCode })));
    return new Map(rows.map((r) => {
        const stored = details.get(r.id)?.details ?? null;
        if (!stored) c.findings.block(side === 'CUSTOMER' ? 'CUSTOMER_DETAILS_MISSING' : 'SUPPLIER_DETAILS_MISSING', r.id);
        // As registered on the last day the file covers, whatever has changed since.
        const live = r.taxRegistrations.filter((t) => dateAsDay(t.validFrom) <= c.endsOn && (t.validTo === null || dateAsDay(t.validTo) >= c.endsOn));
        const numbers = (kind: string) => live.filter((t) => t.registrationKind === kind).map((t) => ({ countryCode: t.countryCode, number: t.registrationNumber }));
        const vatNumbers = numbers('VAT');
        const outcome = saftPartyId({
            partyKind: side, partyNumber: r.number, isPerson: r.partyKind === 'PERSON', countryCode: r.countryCode, vatNumbers, companyNumbers: numbers('COMPANY'),
            identifier: stored?.identifier ?? null,
        });
        if (!outcome.ok) c.findings.block(outcome.code, r.id, { side });
        const vat = vatNumbers.find((v) => v.countryCode === r.countryCode);
        return [r.id, {
            recordId: r.id, id: outcome.ok ? outcome.id : '0',
            structure: {
                registrationNumber: outcome.ok ? outcome.registrationNumber : '0', name: r.legalName, latin: r.countryCode !== 'BG', address: stored?.address ?? NOWHERE,
                vatNumber: vat ? `${vatPrefixOfCountry(vat.countryCode)}${vat.number}` : null, related: stored?.related ?? false,
            },
        }];
    }));
}

/** What a party's balances add up to, by the control account's kind, for the tie-out. */
export type PartyTotals = Record<string, { opening: bigint; closing: bigint }>;

/**
 * One page of the list. A party stands once for each of НАП's accounts it has
 * a balance or a movement on. One that only other accounts name (a cost line
 * with a supplier on it) is listed on those, because the ledger's lines refer
 * to it all the same.
 */
export async function loadPartyRecords(
    db: PrismaTx, c: SaftCompany, side: PartySide, after: string, totals: PartyTotals,
): Promise<{ records: Array<{ subject: string; record: SaftPartyRecord }>; next: string | null }> {
    const page = await ledgerPartyIdsInTx(db, c, side, after, PARTY_PAGE + 1);
    const ids = page.slice(0, PARTY_PAGE);
    const sums = await partySumsInTx(db, c, side, ids);
    const live = new Map<string, LedgerSum[]>();
    const matters = (s: LedgerSum) => s.entries > 0 || s.openingMinor !== BigInt(0);
    for (const id of ids) {
        const all = sums.get(id) ?? [];
        const own = all.filter((s) => isPartyAccount(c.accounts.get(s.accountId)) && matters(s));
        for (const s of own) {
            const kind = c.accounts.get(s.accountId)?.controlKind as string;
            const t = (totals[kind] ??= { opening: BigInt(0), closing: BigInt(0) });
            t.opening += s.openingMinor;
            t.closing += closingOf(s);
        }
        const used = own.length > 0 ? own : all.filter((s) => s.entries > 0);
        if (used.length > 0) live.set(id, used);
    }
    const parties = await loadSaftParties(db, c, side, live.keys());
    const records = [...live].flatMap(([id, used]) => {
        const party = parties.get(id);
        if (!party) return [];
        const byAccount = new Map<string, { opening: bigint; closing: bigint }>();
        for (const s of used) {
            const nra = nraAccountOf(c, c.accounts.get(s.accountId));
            const at = byAccount.get(nra) ?? { opening: BigInt(0), closing: BigInt(0) };
            byAccount.set(nra, { opening: at.opening + s.openingMinor, closing: at.closing + closingOf(s) });
        }
        return [...byAccount].sort(([a], [b]) => (a < b ? -1 : 1)).map(([accountId, at]) => ({
            subject: id, record: { id: party.id, structure: party.structure, accountId, openingMinor: at.opening, closingMinor: at.closing },
        }));
    });
    return { records, next: page.length > PARTY_PAGE ? ids[ids.length - 1] : null };
}
