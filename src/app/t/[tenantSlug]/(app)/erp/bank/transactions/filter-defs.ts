/**
 * Filters for the bank transactions work list (Inflect Business P20.3): the
 * book, the bank account and whether matched transactions are shown too, each
 * kept in the URL and read by the server, and a search over payer, reference
 * and text inside the pages the server returned.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { BookOpen, CircleDot, Landmark } from 'lucide-react';
import { BANK_WORK_STATES } from '@/lib/erp/bank-match-ui';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

export const BANK_TRANSACTION_FILTER_KEYS = ['book', 'account', 'state'] as const;

export interface BankTransactionFilterOptions {
    books: ReadonlyArray<{ id: string; code: string; entityLabel: string }>;
    accounts: ReadonlyArray<{ id: string; name: string }>;
}

function bankTransactionFilterDefsInput(t: T, tGroup: TGroup, options: BankTransactionFilterOptions) {
    return {
        book: {
            label: t('erp.bankWork.transactions.filters.book'),
            description: t('erp.bankWork.transactions.filters.bookDesc'),
            group: tGroup('attributes'),
            icon: BookOpen,
            options: options.books.map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` })),
            multiple: false,
            resetBehavior: 'clearable',
        },
        account: {
            label: t('erp.bankWork.transactions.filters.account'),
            description: t('erp.bankWork.transactions.filters.accountDesc'),
            group: tGroup('attributes'),
            icon: Landmark,
            options: options.accounts.map((a) => ({ value: a.id, label: a.name })),
            multiple: false,
            resetBehavior: 'clearable',
        },
        state: {
            label: t('erp.bankWork.transactions.filters.state'),
            description: t('erp.bankWork.transactions.filters.stateDesc'),
            group: tGroup('attributes'),
            icon: CircleDot,
            options: optionsFromEnum(Object.fromEntries(BANK_WORK_STATES.map((s) => [s, t(`erp.bankWork.transactions.state.${s}`)]))),
            multiple: false,
            resetBehavior: 'clearable',
        },
    } as const;
}

export function buildBankTransactionFilters(t: T, tGroup: TGroup, options: BankTransactionFilterOptions) {
    return createTypedFilterDefs()(bankTransactionFilterDefsInput(t, tGroup, options)).filters;
}
