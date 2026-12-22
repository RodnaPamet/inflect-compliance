'use client';

/**
 * Prepare a month's pay run, or a correction of one already booked (Inflect
 * Business P23). Preparing calculates and stores the figures; it approves
 * nothing, pays nobody and files nothing. A run of that month that already
 * exists is named, with a way to it.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Textarea } from '@/components/ui/textarea';
import { formatMonthYear } from '@inflect/ui/lib/format-date';
import { DayField } from '../DayField';
import { HrDialog } from '../HrDialog';
import { useCommandId, useHrSend, useHrT } from '../use-hr-ui';
import { monthInText, PAYROLL_PATH, recentMonths } from './payroll-ui';

export function PreparePayRunModal({
    bookId,
    today,
    corrects,
    onClose,
    onReread,
    onPrepared,
}: {
    bookId: string;
    today: string;
    /** The month whose run is corrected; absent for a new month. */
    corrects?: string;
    onClose: () => void;
    onReread: () => void;
    onPrepared: (runId: string) => void;
}) {
    const t = useHrT();
    const send = useHrSend();
    const commandIdFor = useCommandId();
    const [period, setPeriod] = useState(corrects ?? today.slice(0, 7));
    const [paymentOn, setPaymentOn] = useState('');
    // Tax is due from the day it is withheld, which is the payment unless somebody says otherwise.
    const [withheldOn, setWithheldOn] = useState<string | null>(null);
    const [accrualOn, setAccrualOn] = useState('');
    const [note, setNote] = useState('');
    const months = recentMonths(today.slice(0, 7), 12).map((m) => ({ value: m, label: formatMonthYear(`${m}-01`) }));
    const withholdingOn = withheldOn ?? paymentOn;

    return (
        <HrDialog
            id="erp-payroll-prepare"
            title={corrects ? t('erp.payroll.prepare.correctionTitle', { month: monthInText(corrects) }) : t('erp.payroll.prepare.title')}
            description={t(corrects ? 'erp.payroll.prepare.correctionDesc' : 'erp.payroll.prepare.desc')}
            submitLabel={t('erp.payroll.prepare.submit')}
            version={null}
            send={() => {
                if (!paymentOn || !withholdingOn) return t('erp.payroll.prepare.datesMissing');
                if ([paymentOn, withholdingOn, accrualOn || paymentOn].some((day) => day.slice(0, 7) < period)) return t('erp.payroll.prepare.datesEarly');
                const draft = { bookId, periodCode: period, paymentOn, withholdingOn, ...(accrualOn ? { accrualOn } : {}), ...(note.trim() ? { note: note.trim() } : {}) };
                return send(`${PAYROLL_PATH}/${corrects ? 'corrections' : 'runs'}`, { ...draft, commandId: commandIdFor(draft) });
            }}
            onDone={(body) => onPrepared((body as { id: string }).id)}
            onReread={onReread}
            onClose={onClose}
            refusalExtra={(details) =>
                typeof details?.runId === 'string' ? (
                    <Button variant="secondary" size="sm" onClick={() => onPrepared(String(details.runId))} id="erp-payroll-prepare-existing">
                        {t('erp.payroll.prepare.openExisting')}
                    </Button>
                ) : null
            }
        >
            {!corrects && (
                <FormField label={t('erp.payroll.col.month')} required>
                    <Combobox
                        id="erp-payroll-prepare-month"
                        hideSearch
                        matchTriggerWidth
                        buttonProps={{ className: 'w-full' }}
                        options={months}
                        selected={months.find((m) => m.value === period) ?? null}
                        setSelected={(option) => option && setPeriod(option.value)}
                        caret
                    />
                </FormField>
            )}
            <DayField id="erp-payroll-prepare-payment" label={t('erp.payroll.col.paymentOn')} value={paymentOn} onChange={setPaymentOn} required description={t('erp.payroll.prepare.paymentHint')} />
            <DayField id="erp-payroll-prepare-withholding" label={t('erp.payroll.run.withholdingOn')} value={withholdingOn} onChange={setWithheldOn} required description={t('erp.payroll.prepare.withholdingHint')} />
            <DayField id="erp-payroll-prepare-accrual" label={t('erp.payroll.run.accrualOn')} value={accrualOn} onChange={setAccrualOn} description={t(corrects ? 'erp.payroll.prepare.accrualCorrectionHint' : 'erp.payroll.prepare.accrualHint')} />
            <FormField label={t('erp.payroll.run.note')} description={t('erp.payroll.prepare.noteHint')}>
                <Textarea id="erp-payroll-prepare-note" value={note} maxLength={2000} rows={2} onChange={(e) => setNote(e.target.value)} />
            </FormField>
        </HrDialog>
    );
}
