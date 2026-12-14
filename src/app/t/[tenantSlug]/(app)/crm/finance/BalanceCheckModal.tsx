'use client';

/**
 * Record what finance's own books show is unpaid on an entry's invoice, or
 * correct a check recorded earlier (Inflect Business P07.3c over P07.3b).
 *
 * A check states what is unpaid, in the entry's currency, and the day the
 * books show it for; the server keeps it beside every other reading and the
 * latest one by that day decides the payment standing, shown with its age,
 * never as a silent zero. A correction names the check and why: it keeps the
 * old check in the history and stops it counting, and "entered in error"
 * withdraws it without stating figures. One command id per opening, so a
 * retry records once.
 */
import { useState } from 'react';
import { useLocale } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import { formatDate } from '@inflect/ui/lib/format-date';
import { crmSend } from '@/lib/crm/send';
import { formatMinorAsDecimal } from '@/lib/crm/money';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmT } from '../_shared/use-crm-ui';
import { formatQuoteMinor, newQuoteCommandId } from '../quotes/quote-ui';
import {
    BALANCE_CORRECTION_VALUES,
    balanceCheckBody,
    REFERENCE_NOTE_MAX,
    type BalanceCorrectionValue,
    type BalanceResultWire,
    type IntentWire,
    type ObservationWire,
} from './finance-ui';

/** Today in the reader's own calendar, as the picker's `YYYY-MM-DD`. */
function localToday(): string {
    const now = new Date();
    return toYMD(new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()))) ?? '';
}

export function BalanceCheckModal({
    intent,
    corrects,
    open,
    onClose,
    onDone,
}: {
    intent: Pick<IntentWire, 'id' | 'currency' | 'grossMinor'>;
    /** The check this one corrects, or null for a new check. */
    corrects: ObservationWire | null;
    open: boolean;
    onClose: () => void;
    /** Recorded: the sheet reads the entry again. */
    onDone: () => void;
}) {
    const t = useCrmT();
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const [unpaid, setUnpaid] = useState('');
    const [day, setDay] = useState('');
    const [correctionCode, setCorrectionCode] = useState<BalanceCorrectionValue | null>(null);
    const [note, setNote] = useState('');
    const [commandId, setCommandId] = useState<string>(() => newQuoteCommandId('crm-invoice-balance'));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [openedFor, setOpenedFor] = useState<string | null>(null);

    // A new opening, or the same dialog opened for another check, starts afresh.
    const key = open ? `open:${corrects?.id ?? 'new'}` : null;
    if (key !== openedFor) {
        setOpenedFor(key);
        if (key) {
            setUnpaid(corrects?.unpaidMinor != null ? formatMinorAsDecimal(corrects.unpaidMinor, corrects.currency) : '');
            setDay(corrects?.sourceTimestamp ? corrects.sourceTimestamp.slice(0, 10) : localToday());
            setCorrectionCode(null);
            setNote('');
            setCommandId(newQuoteCommandId('crm-invoice-balance'));
            setError(null);
        }
    }

    const withdrawal = correctionCode === 'ENTERED_IN_ERROR';
    const correctionOptions: ComboboxOption[] = BALANCE_CORRECTION_VALUES.map((c) => ({ value: c, label: t(`crm.finance.balance.correction.${c}`) }));

    async function submit() {
        const built = balanceCheckBody({ unpaid, day, correctionCode, note }, corrects?.id ?? null, commandId);
        if (!built.ok) {
            setError(t(`crm.finance.balance.need.${built.missing}`));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await crmSend<BalanceResultWire>(
            apiUrl(`/crm/finance/intents/${intent.id}/balance/checks`),
            'POST',
            built.body,
            t('crm.finance.balance.failed'),
        );
        setSaving(false);
        if (!result.ok) {
            setError(result.message);
            return;
        }
        onDone();
    }

    const title = corrects ? t('crm.finance.balance.correctTitle') : t('crm.finance.balance.recordTitle');
    const description = corrects ? t('crm.finance.balance.correctDescription') : t('crm.finance.balance.recordDescription');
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
                    <p className="text-sm text-content-muted" id="crm-finance-balance-amount">
                        {t('crm.finance.balance.invoiceAmount', { amount: formatQuoteMinor(intent.grossMinor, intent.currency, locale) })}
                    </p>
                    {corrects && (
                        <>
                            <p className="text-sm text-content-default" id="crm-finance-balance-corrects">
                                {corrects.unpaidMinor !== null && corrects.sourceTimestamp
                                    ? t('crm.finance.balance.correcting', {
                                          unpaid: formatQuoteMinor(corrects.unpaidMinor, corrects.currency, locale),
                                          date: formatDate(corrects.sourceTimestamp),
                                      })
                                    : t('crm.finance.balance.correctingWithdrawal')}
                            </p>
                            <FormField label={t('crm.finance.balance.correctionLabel')} required>
                                <Combobox
                                    hideSearch
                                    id="crm-finance-balance-correction"
                                    options={correctionOptions}
                                    selected={correctionOptions.find((o) => o.value === correctionCode) ?? null}
                                    setSelected={(o) => setCorrectionCode((o?.value as BalanceCorrectionValue | undefined) ?? null)}
                                    matchTriggerWidth
                                    buttonProps={{ className: 'w-full' }}
                                    caret
                                />
                            </FormField>
                        </>
                    )}
                    {!withdrawal && (
                        <>
                            <FormField label={t('crm.finance.balance.unpaid', { currency: intent.currency })} required description={t('crm.finance.balance.unpaidHint')}>
                                <Input
                                    id="crm-finance-balance-unpaid"
                                    inputMode="decimal"
                                    value={unpaid}
                                    onChange={(e) => setUnpaid(e.target.value)}
                                    maxLength={40}
                                />
                            </FormField>
                            <FormField label={t('crm.finance.balance.asOf')} required description={t('crm.finance.balance.asOfHint')}>
                                <DatePicker
                                    id="crm-finance-balance-date"
                                    className="w-full"
                                    align="start"
                                    value={parseYMD(day)}
                                    onChange={(next) => setDay(toYMD(next) ?? '')}
                                    disabledDays={{ after: new Date() }}
                                />
                            </FormField>
                        </>
                    )}
                    <FormField label={t('crm.finance.field.note')} required={correctionCode === 'OTHER'}>
                        <Textarea id="crm-finance-balance-note" value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={REFERENCE_NOTE_MAX} />
                    </FormField>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="crm-finance-balance-error">
                            {error}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('crm.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="crm-finance-balance-confirm">
                        {corrects ? t('crm.finance.balance.correctConfirm') : t('crm.finance.balance.recordConfirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
