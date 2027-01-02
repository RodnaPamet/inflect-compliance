'use client';

/**
 * What the fixed-asset dialogs choose from (Inflect Business P18): the
 * book's posting accounts that no subledger keeps, its cost centres and
 * departments, and the posted purchases an asset may be drafted from. Each
 * list is read when a dialog that needs it opens, a page of purchases at a time.
 */
import { useMemo } from 'react';
import { useLocale } from 'next-intl';
import { assetMoney } from '@/lib/erp/assets/register-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useAssetPages } from './use-asset-pages';

export interface PickerOption {
    value: string;
    label: string;
}

interface AccountRow {
    code: string;
    label: string;
}
interface ValueRow {
    dimension: string;
    code: string;
    label: string;
    active: boolean;
}
interface JournalRow {
    id: string;
    number: string | number;
    kind: string;
    entryDate: string;
    memo: string | null;
    totalMinor: number;
    currency: string;
    source: { sourceSystem: string } | null;
}
interface JournalDetail {
    lines: Array<{ accountCode: string; accountLabel: string; debitMinor: string | number; creditMinor: string | number }>;
}
interface BillRow {
    id: string;
    billNumber: string;
    documentDay: string;
    currency: string;
    netMinor: number;
    journalId: string | null;
}

export function useAssetAccounts(bookId: string) {
    const read = useTenantSWR<{ items: AccountRow[]; truncated: boolean }>(`/erp/books/${bookId}/accounts?kind=POSTING&controlKind=NONE`);
    const options = useMemo<PickerOption[]>(() => (read.data?.items ?? []).map((a) => ({ value: a.code, label: `${a.code} · ${a.label}` })), [read.data]);
    return { options, loading: read.isLoading && !read.data, failed: Boolean(read.error), truncated: read.data?.truncated === true };
}

export function useAssetDimensions(bookId: string) {
    const read = useTenantSWR<{ items: ValueRow[]; truncated: boolean }>(`/erp/books/${bookId}/dimension-values`);
    const of = (dimension: string, items: readonly ValueRow[]): PickerOption[] =>
        items.filter((v) => v.dimension === dimension && v.active).map((v) => ({ value: v.code, label: `${v.code} · ${v.label}` }));
    return useMemo(
        () => ({ costCentres: of('COST_CENTER', read.data?.items ?? []), departments: of('DEPARTMENT', read.data?.items ?? []), failed: Boolean(read.error), loading: read.isLoading && !read.data }),
        [read.data, read.error, read.isLoading],
    );
}

interface Listed<Row> {
    items: Row[];
    nextCursor: string | null;
}
const billsOf = (page: Listed<BillRow>) => page.items;
const journalsOf = (page: Listed<JournalRow>) => page.items;

/** Posted supplier bills in euro, newest first; `wanted` is whether the form asks for one now. */
export function useAssetBills(bookId: string, wanted: boolean) {
    const locale = useLocale();
    const list = useAssetPages<BillRow, Listed<BillRow>>(wanted ? `/erp/supplier-bills?bookId=${encodeURIComponent(bookId)}&status=APPROVED&limit=100` : null, billsOf);
    const bills = useMemo(() => list.rows.filter((b) => b.currency === 'EUR' && b.journalId !== null), [list.rows]);
    const options = useMemo<PickerOption[]>(
        () => bills.map((b) => ({ value: b.id, label: `${b.billNumber} · ${b.documentDay.slice(0, 10)} · ${assetMoney(b.netMinor, b.currency, locale)}` })),
        [bills, locale],
    );
    return { list, bills, options };
}

/** A bill's journal is capitalised from the bill, and the register's own from nowhere. */
const NOT_A_SOURCE: readonly string[] = ['ERP_BILLS', 'ERP_BILL_TAX', 'ERP_ASSETS'];

/** Posted journals in euro, newest first, and the debited accounts of the one chosen. */
export function useAssetJournals(bookId: string, wanted: boolean, journalId: string) {
    const locale = useLocale();
    const list = useAssetPages<JournalRow, Listed<JournalRow>>(wanted ? `/erp/books/${bookId}/journals?status=POSTED&limit=100` : null, journalsOf);
    const detail = useTenantSWR<JournalDetail>(wanted && journalId ? `/erp/journals/${journalId}` : null);
    const options = useMemo<PickerOption[]>(
        () =>
            list.rows
                .filter((j) => j.kind !== 'REVERSAL' && j.currency === 'EUR' && !NOT_A_SOURCE.includes(j.source?.sourceSystem ?? ''))
                .map((j) => ({ value: j.id, label: [`${j.number}`, j.entryDate.slice(0, 10), assetMoney(j.totalMinor, j.currency, locale), j.memo].filter(Boolean).join(' · ') })),
        [list.rows, locale],
    );
    // An account carries a purchase only as far as the journal debits it on balance.
    const accounts = useMemo<Array<PickerOption & { netMinor: number }>>(() => {
        const net = new Map<string, { label: string; minor: number }>();
        for (const l of detail.data?.lines ?? []) {
            const now = net.get(l.accountCode) ?? { label: l.accountLabel, minor: 0 };
            net.set(l.accountCode, { ...now, minor: now.minor + Number(l.debitMinor) - Number(l.creditMinor) });
        }
        return [...net]
            .filter(([, a]) => a.minor > 0)
            .map(([code, a]) => ({ value: code, label: `${code} · ${a.label} · ${assetMoney(a.minor, 'EUR', locale)}`, netMinor: a.minor }));
    }, [detail.data, locale]);
    return { list, options, accounts, readingLines: detail.isLoading && !detail.data, linesFailed: Boolean(detail.error) };
}
