'use client';

/**
 * Everything the set-up page reads for one company (Inflect Business), and one
 * way to read it all again after a change. What the server drew is used only
 * for the company it was drawn for.
 */
import { useMemo } from 'react';
import {
    accountsPath, bookPath, BOOKS_PATH, NAP_AUTHORITIES_PATH, openingPath, routesPath, rulesMonthOf,
    type SetupAccounts, type SetupAuthority, type SetupBook, type SetupBookRow, type SetupFacts, type SetupJournals, type SetupRouting,
} from '@/lib/erp/setup-ui';
import { saftProfilePath, type SaftProfileWire } from '@/lib/erp/saft/saft-ui';
import { taxRulesPath, type TaxRulesWire } from '@/lib/erp/tax-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';

export function useSetupReads(bookId: string | null, seeded: boolean, initial: SetupFacts) {
    const seed = <T,>(value: T | null): { fallbackData: T | undefined } => ({ fallbackData: seeded && value !== null ? value : undefined });
    const book = useTenantSWR<SetupBook>(bookId ? bookPath(bookId) : null, seed(initial.book));
    const routing = useTenantSWR<SetupRouting>(bookId ? routesPath(bookId) : null, seed(initial.routing));
    const accounts = useTenantSWR<SetupAccounts>(bookId ? accountsPath(bookId) : null, seed(initial.accounts));
    const company = useTenantSWR<SaftProfileWire>(bookId ? saftProfilePath(bookId) : null, seed(initial.company));
    const opening = useTenantSWR<SetupJournals>(bookId ? openingPath(bookId) : null, seed(initial.opening));
    const authorities = useTenantSWR<{ items: SetupAuthority[] }>(NAP_AUTHORITIES_PATH, {
        fallbackData: initial.authorities ? { items: initial.authorities } : undefined,
    });
    const month = rulesMonthOf(book.data ?? null);
    const seededMonth = seeded && month !== null && month === rulesMonthOf(initial.book);
    const rules = useTenantSWR<TaxRulesWire>(bookId && month ? taxRulesPath(bookId, month) : null, {
        fallbackData: seededMonth && initial.rules ? initial.rules : undefined,
    });

    const reads = [book, routing, accounts, company, opening, authorities, rules];
    const refresh = () => reads.forEach((read) => void read.mutate());

    const facts: SetupFacts = useMemo(
        () => ({
            book: book.data ?? null,
            routing: routing.data ?? null,
            accounts: accounts.data ?? null,
            company: company.data ?? null,
            opening: opening.data ?? null,
            authorities: authorities.data?.items ?? null,
            rules: rules.data ?? null,
        }),
        [book.data, routing.data, accounts.data, company.data, opening.data, authorities.data, rules.data],
    );
    const waiting = [book, routing, accounts, company, opening, authorities].some((r) => r.data === undefined && !r.error) && bookId !== null;
    return { facts, month, refresh, loading: waiting, failed: bookId !== null && Boolean(book.error) && !book.data };
}

export function useSetupBooks(initial: SetupBookRow[]) {
    const read = useTenantSWR<{ items: SetupBookRow[] }>(BOOKS_PATH, { fallbackData: { items: initial } });
    return { books: read.data?.items ?? initial, reread: read.mutate };
}
