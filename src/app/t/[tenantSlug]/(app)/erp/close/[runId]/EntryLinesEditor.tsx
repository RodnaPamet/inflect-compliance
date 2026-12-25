'use client';

/**
 * The lines of a closing entry (Inflect Business P18): an account, its side
 * and an amount. An account that asks for a cost center, a project or a
 * department gets a field for it, from the book's own list.
 */
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { closeAmountInput, closeMoney } from '@/lib/erp/close/close-ui';
import { parseAmountMinor } from '@/lib/erp/ledger';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ChoiceField } from '../fields';
import { accountOption, type CloseAccount } from './use-close-accounts';

const DIMENSION_FIELD = { COST_CENTER: 'costCenter', PROJECT: 'project', DEPARTMENT: 'department' } as const;
type Dimension = keyof typeof DIMENSION_FIELD;

export interface EntryLine {
    key: number;
    accountCode: string;
    side: 'DEBIT' | 'CREDIT';
    amount: string;
    costCenter: string;
    project: string;
    department: string;
}

export const blankEntryLine = (key: number, side: EntryLine['side']): EntryLine => ({ key, accountCode: '', side, amount: '', costCenter: '', project: '', department: '' });

/** Debits less credits, in minor units; null while an amount cannot be read. */
export function entryDifference(lines: readonly EntryLine[]): bigint | null {
    let sum = BigInt(0);
    for (const line of lines) {
        const minor = parseAmountMinor(closeAmountInput(line.amount));
        if (minor === null) return null;
        sum += line.side === 'DEBIT' ? BigInt(minor) : -BigInt(minor);
    }
    return sum;
}

const dimensionsOf = (line: EntryLine, accounts: readonly CloseAccount[]): Dimension[] => accounts.find((a) => a.code === line.accountCode)?.requiredDimensions ?? [];

export function entryLinesReady(lines: readonly EntryLine[], accounts: readonly CloseAccount[]): boolean {
    return (
        lines.length >= 2 &&
        lines.every((l) => l.accountCode !== '' && dimensionsOf(l, accounts).every((d) => l[DIMENSION_FIELD[d]] !== '')) &&
        entryDifference(lines) === BigInt(0)
    );
}

/** The lines as the API takes them: only the values each account asks for. */
export function entryLinesBody(lines: readonly EntryLine[], accounts: readonly CloseAccount[]) {
    return lines.map((l) => ({
        accountCode: l.accountCode,
        side: l.side,
        amount: closeAmountInput(l.amount),
        ...Object.fromEntries(dimensionsOf(l, accounts).map((d) => [DIMENSION_FIELD[d], l[DIMENSION_FIELD[d]]])),
    }));
}

function DimensionField({ id, bookId, dimension, value, onChange }: { id: string; bookId: string; dimension: Dimension; value: string; onChange: (value: string) => void }) {
    const t = useTranslations('modules');
    const { data, error } = useTenantSWR<{ items: Array<{ dimension: string; code: string; label: string; active?: boolean }> }>(`/erp/books/${bookId}/dimension-values?dimension=${dimension}`);
    return (
        <ChoiceField
            id={id}
            search
            label={t(`erp.close.dimension.${dimension}`)}
            description={error ? t('erp.close.dimensionFailed') : undefined}
            options={(data?.items ?? []).filter((v) => v.active !== false).map(accountOption)}
            value={value}
            onChange={onChange}
        />
    );
}

export function EntryLinesEditor({
    bookId,
    currency,
    accounts,
    lines,
    onChange,
}: {
    bookId: string;
    currency: string;
    accounts: readonly CloseAccount[];
    lines: readonly EntryLine[];
    onChange: (lines: EntryLine[]) => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const change = (key: number, over: Partial<EntryLine>) => onChange(lines.map((l) => (l.key === key ? { ...l, ...over } : l)));
    const difference = entryDifference(lines);
    const sides = [
        { value: 'DEBIT', label: t('erp.close.side.DEBIT') },
        { value: 'CREDIT', label: t('erp.close.side.CREDIT') },
    ];
    return (
        <div className="space-y-default" id="erp-close-entry-lines">
            {lines.map((line, index) => (
                <div key={line.key} className="space-y-compact border-t border-border-subtle pt-default">
                    <ChoiceField
                        id={`erp-close-line-account-${index}`}
                        search
                        label={t('erp.close.propose.account', { no: index + 1 })}
                        options={accounts.map(accountOption)}
                        value={line.accountCode}
                        onChange={(accountCode) => change(line.key, { accountCode, costCenter: '', project: '', department: '' })}
                    />
                    <div className="grid grid-cols-1 gap-compact md:grid-cols-2">
                        <ChoiceField
                            id={`erp-close-line-side-${index}`}
                            label={t('erp.close.propose.side')}
                            options={sides}
                            value={line.side}
                            onChange={(side) => change(line.key, { side: side === 'CREDIT' ? 'CREDIT' : 'DEBIT' })}
                        />
                        <FormField label={t('erp.close.propose.amount', { currency })} required>
                            <Input id={`erp-close-line-amount-${index}`} inputMode="decimal" value={line.amount} onChange={(e) => change(line.key, { amount: e.target.value })} />
                        </FormField>
                    </div>
                    {dimensionsOf(line, accounts).map((d) => (
                        <DimensionField
                            key={d}
                            id={`erp-close-line-${DIMENSION_FIELD[d]}-${index}`}
                            bookId={bookId}
                            dimension={d}
                            value={line[DIMENSION_FIELD[d]]}
                            onChange={(value) => change(line.key, { [DIMENSION_FIELD[d]]: value })}
                        />
                    ))}
                    {lines.length > 2 && (
                        <Button variant="ghost" size="sm" onClick={() => onChange(lines.filter((l) => l.key !== line.key))}>
                            {t('erp.close.propose.removeLine')}
                        </Button>
                    )}
                </div>
            ))}
            <div className="flex flex-wrap items-center justify-between gap-compact">
                <Button
                    variant="secondary"
                    size="sm"
                    id="erp-close-line-add"
                    disabled={lines.length >= 200}
                    onClick={() => onChange([...lines, blankEntryLine(Math.max(...lines.map((l) => l.key)) + 1, 'CREDIT')])}
                >
                    {t('erp.close.propose.addLine')}
                </Button>
                <p className="text-sm text-content-muted" role="status" id="erp-close-entry-balance">
                    {difference === null
                        ? t('erp.close.propose.amountsMissing')
                        : difference === BigInt(0)
                          ? t('erp.close.propose.balanced')
                          : t('erp.close.propose.unbalanced', { difference: closeMoney((difference < BigInt(0) ? -difference : difference).toString(), currency, locale) })}
                </p>
            </div>
        </div>
    );
}
