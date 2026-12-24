/**
 * What a person states about a tax year (Inflect Business P19): what the
 * ledger cannot know, such as the kind of a donation or whether the right to
 * carry a loss was chosen. The whole statement is written at once, so what is
 * left out reads as not stated rather than as kept from before.
 */
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest } from '@/lib/errors/types';
import { canonicalJson } from '@/lib/canonical-json';
import {
    CIT_ACTIVITIES, CIT_ADVANCE_REGIMES, CIT_DONATION_FIELDS, CIT_INTEREST_FIELDS, CIT_LOSS_ELECTIONS, CIT_OVERPAID_USES, factMinor, type CitFacts,
} from '@/lib/erp/cit/contract';
import { assertErpPerson, erpStaleVersion } from '../policy';
import { asJson, lockTaxBook, oneOf, readTaxBook } from '../tax-support';
import { readCitFactsInTx } from './source';
import { citAudit, cleanTaxYear, requireCitRules } from './support';

export interface CitFactsInput {
    readonly bookId: string;
    readonly taxYear: number;
    readonly activity: string;
    readonly lossElection?: string | null;
    readonly advanceRegime?: string | null;
    /** Decimal text in the currency of the tax year, as every amount below. */
    readonly advancesDetermined?: string | null;
    readonly overpaidUse?: string | null;
    readonly donations?: Readonly<Record<string, unknown>> | null;
    readonly interest?: Readonly<Record<string, unknown>> | null;
    readonly nextYear?: { readonly netSales: string; readonly forecastProfit: string; readonly formedInYear?: number | null; readonly choosesQuarterly?: boolean } | null;
    /** The version that was read, or 0 when the year had none. */
    readonly expectedVersion: number;
}

function amount(value: unknown, field: string, signed = false): string {
    const minor = factMinor(value, signed);
    if (minor === null) throw badRequest('An amount is written like 1234.56, and zero when there was none.', { reason: 'ERP_FIELD_INVALID', field });
    return minor;
}

function amounts<K extends string>(from: Readonly<Record<string, unknown>>, fields: readonly K[], signed: readonly string[] = []): Record<K, string> {
    return Object.fromEntries(fields.map((f) => [f, amount(from[f], f, signed.includes(f))])) as Record<K, string>;
}

const optional = <T extends string>(value: string | null | undefined, allowed: readonly T[], field: string): T | null =>
    value === null || value === undefined ? null : oneOf(value, allowed, field);

function cleanFormedIn(value: number | null | undefined, taxYear: number): number | null {
    if (value === null || value === undefined) return null;
    if (!Number.isInteger(value) || value < 1900 || value > taxYear) {
        throw badRequest('A company is formed in the tax year or before it.', { reason: 'ERP_FIELD_INVALID', field: 'formedInYear' });
    }
    return value;
}

export function cleanCitFacts(input: CitFactsInput, taxYear: number): CitFacts {
    const next = input.nextYear ?? null;
    return {
        activity: oneOf(input.activity, CIT_ACTIVITIES, 'activity'),
        lossElection: optional(input.lossElection, CIT_LOSS_ELECTIONS, 'lossElection'),
        advanceRegime: optional(input.advanceRegime, CIT_ADVANCE_REGIMES, 'advanceRegime'),
        advancesDetermined: input.advancesDetermined === null || input.advancesDetermined === undefined ? null : amount(input.advancesDetermined, 'advancesDetermined'),
        overpaidUse: optional(input.overpaidUse, CIT_OVERPAID_USES, 'overpaidUse'),
        donations: input.donations ? amounts(input.donations, CIT_DONATION_FIELDS) : null,
        interest: input.interest ? amounts(input.interest, CIT_INTEREST_FIELDS, ['equityOpening', 'equityClosing']) : null,
        nextYear: next && {
            netSales: amount(next.netSales, 'netSales'), forecastProfit: amount(next.forecastProfit, 'forecastProfit'),
            formedInYear: cleanFormedIn(next.formedInYear, taxYear), choosesQuarterly: next.choosesQuarterly === true,
        },
    };
}

/** The facts as they stand, or null when nobody has stated any. */
export async function citFactsViewInTx(db: PrismaTx, tenantId: string, bookId: string, taxYear: number) {
    const row = await readCitFactsInTx(db, tenantId, bookId, taxYear);
    if (!row) return null;
    const { citFactsJson, ...rest } = row;
    return { ...rest, facts: citFactsJson as unknown as CitFacts };
}

export async function setErpCitFacts(ctx: RequestContext, input: CitFactsInput) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpCitYear', input.bookId);
    const taxYear = cleanTaxYear(input.taxYear);
    requireCitRules(taxYear);
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0) {
        throw badRequest('Name the version that was read.', { reason: 'ERP_FIELD_INVALID', field: 'expectedVersion' });
    }
    const facts = cleanCitFacts(input, taxYear);
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        await lockTaxBook(db, book.id);
        const before = await citFactsViewInTx(db, ctx.tenantId, book.id, taxYear);
        // Stating what already stands changes nobody's statement, so a second click never makes the author somebody else.
        if (before && canonicalJson(before.facts) === canonicalJson(facts)) return { ...before, replayed: true };
        if ((before?.version ?? 0) !== input.expectedVersion) throw erpStaleVersion('ErpCitYear', before);
        const values = { citFactsJson: asJson(facts), updatedByUserId: ctx.userId };
        if (before) await db.erpCitYear.updateMany({ where: { id: before.id, tenantId: ctx.tenantId, version: before.version }, data: { ...values, version: before.version + 1 } });
        else await db.erpCitYear.create({ data: { ...values, tenantId: ctx.tenantId, bookId: book.id, taxYear, statedByUserId: ctx.userId } });
        const after = await citFactsViewInTx(db, ctx.tenantId, book.id, taxYear);
        await logEvent(db, ctx, {
            action: 'ERP_CIT_FACTS_SET', entityType: 'ErpCitYear', entityId: after?.id ?? book.id,
            detailsJson: citAudit('erp_cit_facts_set', book.id, taxYear, { version: after?.version ?? null }),
        });
        return { ...after, replayed: false };
    });
}
