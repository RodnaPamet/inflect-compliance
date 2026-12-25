/**
 * What every section of a SAF-T file needs to know about the company: its
 * accounts with НАП's codes beside ours, its VAT treatments, and where to
 * report what is missing (Inflect Business P19). Read again at each step, so
 * a step holds nothing from the one before it but codes and counts.
 */
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import { datasetKindOf, filingPeriodBounds } from '@/lib/erp/filing/contract';
import { accountTypeOf, type SaftAccountType } from '@/lib/erp/saft/mappings';
import { ownSaftId } from '@/lib/erp/saft/identification';
import type { SaftXmlWriter } from '@/lib/erp/saft/xml-writer';
import type { FilingBook } from '../filing/packet-service';
import type { SaftFindings } from './findings';
import { newestSaftMappingsInTx, type StoredMapping } from './mappings';

/**
 * Whether approved accounting rules register the book for VAT on any day of
 * the span. Today's registration says nothing about a month before it, or
 * after it ended. A book with no approved rules answers with its number.
 */
export async function vatRegisteredInTx(db: PrismaTx, tenantId: string, book: FilingBook, days: { readonly startsOn: string; readonly endsOn: string }): Promise<boolean> {
    const policies = await db.erpAccountingPolicy.findMany({
        where: { tenantId, bookId: book.id, status: 'APPROVED' }, orderBy: { effectiveFrom: 'desc' }, take: 200, select: { effectiveFrom: true, vatStatus: true },
    });
    if (policies.length === 0) return book.vatNumber !== null;
    const upTo = policies.filter((p) => dateAsDay(p.effectiveFrom) <= days.endsOn);
    const atStart = upTo.findIndex((p) => dateAsDay(p.effectiveFrom) <= days.startsOn);
    return upTo.slice(0, atStart === -1 ? upTo.length : atStart + 1).some((p) => p.vatStatus === 'REGISTERED');
}

/** More accounts than one book has. */
const ACCOUNTS_MAX = 20_000;

export interface SaftAccountFacts {
    readonly id: string;
    readonly code: string;
    readonly label: string;
    readonly controlKind: string;
    /** НАП's account, null while nobody chose one. */
    readonly nra: string | null;
    readonly type: SaftAccountType;
}

export interface SaftSpan {
    readonly year: number;
    /** Null in a file of a year. */
    readonly month: number | null;
    /** The period as the packet names it. */
    readonly label: string;
    readonly startsOn: string;
    readonly endsOn: string;
}

/** What a period's label says about the days a file covers. */
export function saftSpanOf(label: string): SaftSpan {
    return { label, year: Number(label.slice(0, 4)), month: datasetKindOf('SAF_T', label) === 'MONTHLY' ? Number(label.slice(5, 7)) : null, ...filingPeriodBounds(label) };
}

export interface SaftCompany extends SaftSpan {
    readonly tenantId: string;
    readonly book: FilingBook;
    readonly currency: string;
    readonly ownId: string;
    /** On any day of the period, not today. */
    readonly vatRegistered: boolean;
    readonly accounts: ReadonlyMap<string, SaftAccountFacts>;
    readonly byCode: ReadonlyMap<string, SaftAccountFacts>;
    readonly vat: ReadonlyMap<string, StoredMapping>;
    readonly findings: SaftFindings;
}

export async function loadSaftCompanyInTx(db: PrismaTx, tenantId: string, book: FilingBook, span: SaftSpan, findings: SaftFindings): Promise<SaftCompany> {
    const [stored, rows, mapped, vat] = [
        await db.erpBook.findFirst({ where: { id: book.id, tenantId }, select: { baseCurrency: true } }),
        await db.erpAccount.findMany({
            where: { tenantId, bookId: book.id }, orderBy: { code: 'asc' }, take: ACCOUNTS_MAX, select: { id: true, code: true, label: true, nature: true, controlKind: true },
        }),
        await newestSaftMappingsInTx(db, tenantId, book.id, 'ACCOUNT'),
        await newestSaftMappingsInTx(db, tenantId, book.id, 'VAT_TREATMENT'),
    ];
    if (stored?.baseCurrency !== 'EUR') {
        throw new ConflictError('This file is written in euro only.', { reason: 'ERP_SAFT_CURRENCY', currency: stored?.baseCurrency ?? null });
    }
    const facts = rows.map((a): SaftAccountFacts => {
        const m = mapped.get(a.code);
        return { id: a.id, code: a.code, label: a.label, controlKind: a.controlKind, nra: m?.targetCode ?? null, type: accountTypeOf(a, m?.detail ?? null) };
    });
    return {
        ...span, tenantId, book, currency: stored.baseCurrency, ownId: ownSaftId(book.taxpayerId), vatRegistered: await vatRegisteredInTx(db, tenantId, book, span),
        accounts: new Map(facts.map((a) => [a.id, a])), byCode: new Map(facts.map((a) => [a.code, a])), vat, findings,
    };
}

/** НАП's account for one of ours. A gap is reported and the file is not written, so the stand-in is never seen. */
export function nraAccountOf(company: SaftCompany, account: SaftAccountFacts | undefined): string {
    if (account?.nra) return account.nra;
    company.findings.block('ACCOUNT_UNMAPPED', account?.code ?? null);
    return '998';
}

export const isBankAccount = (a: SaftAccountFacts | undefined): boolean => a !== undefined && (a.controlKind === 'BANK' || /^50\d/.test(a.nra ?? ''));
export const isPartyAccount = (a: SaftAccountFacts | undefined): boolean => a?.controlKind === 'RECEIVABLE' || a?.controlKind === 'PAYABLE';

/** Write one record and report what its texts did not take, naming the record and never the text. */
export function watched(company: SaftCompany, w: SaftXmlWriter, subject: string, write: () => void): void {
    const before = w.problems().length;
    write();
    for (const p of w.problems().slice(before)) {
        if (p.code === 'TEXT_TOO_LONG') company.findings.warn('TEXT_CUT', subject, { element: p.element });
        else company.findings.block(p.code === 'NESTING' ? 'FILE_STRUCTURE' : p.code, subject, { element: p.element });
    }
}
