'use client';

/**
 * The lines of the opening balances (Inflect Business): an account, a side and
 * an amount each. An account kept by customer or supplier also asks whose
 * balance it is, and may name the invoice it comes from.
 */
import { useMemo } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Heading } from '@/components/ui/typography';
import { partyKindOf, partyPickerPath, type OpeningLine, type PartyKind, type SetupAccounts } from '@/lib/erp/setup-ui';
import { RecordPicker } from '../sales-orders/RecordPicker';
import { useErpT } from '../_shared/use-erp-ui';

interface PartyRow {
    id: string;
    legalName: string;
}

export function OpeningLines({ lines, accounts, onChange, onRemove }: {
    lines: readonly OpeningLine[];
    accounts: ReadonlyMap<string, SetupAccounts['items'][number]>;
    onChange: (key: string, patch: Partial<OpeningLine>) => void;
    onRemove: (key: string) => void;
}) {
    const t = useErpT();
    const accountOptions: ComboboxOption[] = useMemo(() => [...accounts.values()].map((a) => ({ value: a.code, label: `${a.code} · ${a.label}` })), [accounts]);
    const sides: ComboboxOption[] = (['DEBIT', 'CREDIT'] as const).map((s) => ({ value: s, label: t(`erp.journalEntry.side_${s}`) }));

    const party = (line: OpeningLine, kind: PartyKind, index: number) => (
        <div className="grid grid-cols-1 gap-compact md:grid-cols-2">
            <FormField label={t(`erp.setup.opening.${kind}`)} required>
                <RecordPicker<PartyRow>
                    // Another kind of account asks for another kind of record.
                    key={kind}
                    id={`erp-setup-opening-party-${index}`}
                    pathFor={(term) => partyPickerPath(kind, term)}
                    optionOf={(row) => ({ value: row.id, label: row.legalName })}
                    selected={line.party}
                    onSelect={(next) => onChange(line.key, { party: next })}
                    placeholder={t(`erp.setup.opening.pick_${kind}`)}
                    searchPlaceholder={t(`erp.setup.opening.search_${kind}`)}
                />
            </FormField>
            <FormField label={t('erp.setup.opening.documentRef')}>
                <Input id={`erp-setup-opening-document-${index}`} value={line.documentRef} onChange={(e) => onChange(line.key, { documentRef: e.target.value })} maxLength={100} autoComplete="off" />
            </FormField>
        </div>
    );

    return (
        <ol className="space-y-default" aria-label={t('erp.setup.opening.lines')}>
            {lines.map((line, index) => {
                const kind = partyKindOf(accounts.get(line.accountCode));
                return (
                    <ShadedRow as="li" key={line.key} padding="none" className="space-y-compact p-default" data-testid="erp-setup-opening-line">
                        <div className="flex flex-wrap items-center justify-between gap-compact">
                            <Heading level={3}>{t('erp.journalEntry.lineHeading', { line: index + 1 })}</Heading>
                            {lines.length > 2 && (
                                <Button variant="ghost" size="sm" onClick={() => onRemove(line.key)} id={`erp-setup-opening-remove-${index}`}>
                                    {t('erp.journalEntry.removeLine', { line: index + 1 })}
                                </Button>
                            )}
                        </div>
                        <div className="grid grid-cols-1 gap-compact md:grid-cols-3">
                            <FormField label={t('erp.journalEntry.account')} required>
                                <Combobox
                                    id={`erp-setup-opening-account-${index}`}
                                    options={accountOptions}
                                    selected={accountOptions.find((o) => o.value === line.accountCode) ?? null}
                                    // A customer chosen for one account is not a supplier of the next one.
                                    setSelected={(o) => {
                                        const accountCode = o?.value ?? '';
                                        onChange(line.key, { accountCode, ...(partyKindOf(accounts.get(accountCode)) === kind ? {} : { party: null }) });
                                    }}
                                    matchTriggerWidth
                                    buttonProps={{ className: 'w-full' }}
                                    caret
                                />
                            </FormField>
                            <FormField label={t('erp.journalEntry.side')} required>
                                <Combobox
                                    hideSearch
                                    id={`erp-setup-opening-side-${index}`}
                                    options={sides}
                                    selected={sides.find((o) => o.value === line.side) ?? null}
                                    setSelected={(o) => onChange(line.key, { side: o?.value === 'CREDIT' ? 'CREDIT' : 'DEBIT' })}
                                    matchTriggerWidth
                                    buttonProps={{ className: 'w-full' }}
                                    caret
                                />
                            </FormField>
                            <FormField label={t('erp.journalEntry.amount')} required>
                                <Input
                                    id={`erp-setup-opening-amount-${index}`}
                                    inputMode="decimal"
                                    autoComplete="off"
                                    value={line.amount}
                                    onChange={(e) => onChange(line.key, { amount: e.target.value })}
                                    maxLength={20}
                                />
                            </FormField>
                        </div>
                        {kind && party(line, kind, index)}
                    </ShadedRow>
                );
            })}
        </ol>
    );
}
