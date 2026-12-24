'use client';

/**
 * Journal entry (Inflect Business P15.3b): a manual journal drafted in a
 * book, its entry date, a memo and two or more lines, each a posting account
 * of the chart, a side and an amount. The draft is checked here only to spare
 * a round trip (an account on every line, amounts that read, debits equal to
 * credits); the server checks it again and its refusal is shown as it gave
 * it. One command id per opening, kept across retries, so a lost answer sent
 * again replays the draft rather than making a second one.
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Heading } from '@/components/ui/typography';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { erpSend } from '@/lib/erp/send-ui';
import { journalDraftBody, journalFormTotals, newErpCommandId, type JournalFormLine } from '@/lib/erp/ledger-ui';

const SIDES = ['DEBIT', 'CREDIT'] as const;

function blankLine(side: JournalFormLine['side']): JournalFormLine {
    return { accountCode: '', side, amount: '', memo: '' };
}

export function JournalEntryModal({
    bookId,
    open,
    onClose,
    onDone,
}: {
    bookId: string;
    open: boolean;
    onClose: () => void;
    /** The draft was saved: the new journal's id. */
    onDone: (journalId: string) => void;
}) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const [entryDate, setEntryDate] = useState('');
    const [memo, setMemo] = useState('');
    const [lines, setLines] = useState<JournalFormLine[]>([blankLine('DEBIT'), blankLine('CREDIT')]);
    const [commandId, setCommandId] = useState(() => newErpCommandId('erp-journal'));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);

    if (open && !wasOpen) {
        setWasOpen(true);
        setEntryDate('');
        setMemo('');
        setLines([blankLine('DEBIT'), blankLine('CREDIT')]);
        setCommandId(newErpCommandId('erp-journal'));
        setError(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    const accountsRead = useTenantSWR<{ items: Array<{ code: string; label: string; controlKind: string }>; truncated: boolean }>(
        open ? `/erp/books/${bookId}/accounts?kind=POSTING&controlKind=NONE` : null,
    );
    const accountOptions: ComboboxOption[] = useMemo(
        () => (accountsRead.data?.items ?? []).map((a) => ({ value: a.code, label: `${a.code} · ${a.label}` })),
        [accountsRead.data],
    );
    const sideOptions: ComboboxOption[] = SIDES.map((s) => ({ value: s, label: t(`erp.journalEntry.side_${s}`) }));
    const totals = journalFormTotals(lines);

    function change(index: number, patch: Partial<JournalFormLine>) {
        setLines((current) => current.map((l, i) => (i === index ? { ...l, ...patch } : l)));
    }

    async function submit() {
        const built = journalDraftBody({ entryDate, memo, lines }, commandId);
        if (!built.ok) {
            setError(t(`erp.journalEntry.need.${built.missing}`));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await erpSend<{ id: string }>(apiUrl(`/erp/books/${bookId}/journals`), built.body, t('erp.journalEntry.failed'));
        setSaving(false);
        if (!result.ok) {
            setError(result.message);
            return;
        }
        onDone(result.body.id);
    }

    const title = t('erp.journalEntry.title');
    const description = t('erp.journalEntry.description');
    return (
        <Modal
            showModal={open}
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">
                    <FormField label={t('erp.journalEntry.entryDate')} required>
                        <DatePicker
                            id="erp-journal-entry-date"
                            className="w-full"
                            align="start"
                            value={parseYMD(entryDate)}
                            onChange={(next) => setEntryDate(toYMD(next) ?? '')}
                        />
                    </FormField>
                    <FormField label={t('erp.journalEntry.memo')}>
                        <Input id="erp-journal-entry-memo" value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={1000} />
                    </FormField>
                    {accountsRead.data?.truncated && <p className="text-xs text-content-muted">{t('erp.journalEntry.accountsTruncated')}</p>}
                    <ol className="space-y-default" aria-label={t('erp.journal.tabLines')}>
                        {lines.map((line, index) => (
                            <ShadedRow as="li" key={index} padding="none" className="space-y-compact p-default" data-testid="erp-journal-entry-line">
                                <div className="flex items-center justify-between gap-compact">
                                    <Heading level={3}>{t('erp.journalEntry.lineHeading', { line: index + 1 })}</Heading>
                                    {lines.length > 2 && (
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            onClick={() => setLines((current) => current.filter((_, i) => i !== index))}
                                            aria-label={t('erp.journalEntry.removeLine', { line: index + 1 })}
                                            id={`erp-journal-entry-remove-${index}`}
                                        >
                                            {t('erp.journalEntry.removeLine', { line: index + 1 })}
                                        </Button>
                                    )}
                                </div>
                                <div className="grid grid-cols-1 gap-compact md:grid-cols-3">
                                    <FormField label={t('erp.journalEntry.account')} required>
                                        <Combobox
                                            id={`erp-journal-entry-account-${index}`}
                                            options={accountOptions}
                                            selected={accountOptions.find((o) => o.value === line.accountCode) ?? null}
                                            setSelected={(o) => change(index, { accountCode: o?.value ?? '' })}
                                            matchTriggerWidth
                                            buttonProps={{ className: 'w-full' }}
                                            caret
                                        />
                                    </FormField>
                                    <FormField label={t('erp.journalEntry.side')} required>
                                        <Combobox
                                            hideSearch
                                            id={`erp-journal-entry-side-${index}`}
                                            options={sideOptions}
                                            selected={sideOptions.find((o) => o.value === line.side) ?? null}
                                            setSelected={(o) => change(index, { side: o?.value === 'CREDIT' ? 'CREDIT' : 'DEBIT' })}
                                            matchTriggerWidth
                                            buttonProps={{ className: 'w-full' }}
                                            caret
                                        />
                                    </FormField>
                                    <FormField label={t('erp.journalEntry.amount')} required>
                                        <Input
                                            id={`erp-journal-entry-amount-${index}`}
                                            inputMode="decimal"
                                            autoComplete="off"
                                            value={line.amount}
                                            onChange={(e) => change(index, { amount: e.target.value })}
                                            maxLength={20}
                                        />
                                    </FormField>
                                </div>
                                <FormField label={t('erp.journalEntry.lineMemo')}>
                                    <Input id={`erp-journal-entry-line-memo-${index}`} value={line.memo} onChange={(e) => change(index, { memo: e.target.value })} maxLength={600} />
                                </FormField>
                            </ShadedRow>
                        ))}
                    </ol>
                    <div className="flex flex-wrap items-center justify-between gap-compact">
                        <Button
                            variant="secondary"
                            icon={<Plus />}
                            onClick={() => setLines((current) => [...current, blankLine('DEBIT')])}
                            disabled={lines.length >= 200}
                            id="erp-journal-entry-add-line"
                        >
                            {t('erp.journalEntry.addLine')}
                        </Button>
                        <p className="text-sm tabular-nums text-content-muted" id="erp-journal-entry-totals" aria-live="polite">
                            {totals
                                ? t('erp.journalEntry.totals', { debit: totals.debit, credit: totals.credit })
                                : t('erp.journalEntry.need.amount')}
                        </p>
                    </div>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="erp-journal-entry-error">
                            {error}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('erp.journalEntry.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="erp-journal-entry-save">
                        {t('erp.journalEntry.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
