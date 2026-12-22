'use client';

/**
 * Take one payment off the payment list (Inflect Business P23). Only a payment
 * that was not made may be taken off: the month then owes the amount again, so
 * whoever withdraws it says so, with a reason from the closed list.
 */
import { useState } from 'react';
import { useLocale } from 'next-intl';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import type { SalaryInstruction } from '@/app-layer/usecases/erp/hr/payroll/instructions';
import { ledgerAmountText } from '@/lib/erp/ledger-ui';
import { Facts } from '../../Facts';
import { HrDialog } from '../../HrDialog';
import { useHrSend, useHrT } from '../../use-hr-ui';
import { WITHDRAWAL_CODES, payRunPath } from '../payroll-ui';
import { Acknowledge } from './Acknowledge';

export interface WithdrawModalProps {
    runId: string;
    currency: string;
    /** Null once the list was read again and it is no longer on it. */
    instruction: SalaryInstruction | null;
    onDone: (body: unknown) => void;
    onReread: () => void;
    onClose: () => void;
}

export function WithdrawModal({ runId, currency, instruction, ...dialog }: WithdrawModalProps) {
    const t = useHrT();
    const locale = useLocale();
    const send = useHrSend();
    // Kept from the opening, so the dialog can still say which payment it was about.
    const [opened] = useState(instruction);
    const [code, setCode] = useState<string | null>(null);
    const [notPaid, setNotPaid] = useState(false);
    const shown = instruction ?? opened;
    const options = WITHDRAWAL_CODES.map((value) => ({ value, label: t(`erp.payroll.withdraw.code.${value}`) }));
    if (!shown) return null;
    return (
        <HrDialog
            {...dialog}
            id="erp-payroll-withdraw"
            title={t('erp.payroll.withdraw.title')}
            description={t('erp.payroll.withdraw.desc')}
            submitLabel={t('erp.payroll.withdraw.submit')}
            destructive
            blocked={!instruction}
            version={shown.version}
            send={(expectedVersion) => {
                if (!code) return t('erp.payroll.withdraw.codeMissing');
                if (!notPaid) return t('erp.payroll.withdraw.notPaidMissing');
                return send(`${payRunPath(runId)}/instructions/${shown.id}/withdrawal`, { expectedVersion, withdrawalCode: code, confirmNotPaid: true });
            }}
        >
            <Facts
                items={[
                    { label: t('erp.payroll.withdraw.payee'), value: shown.payee },
                    { label: t('erp.payroll.withdraw.amount'), value: ledgerAmountText(shown.amount, currency, locale) },
                ]}
            />
            <Facts wide items={[{ label: t('erp.payroll.withdraw.account'), value: <span className="break-all">{shown.iban}</span> }]} />
            <FormField label={t('erp.payroll.withdraw.codeLabel')} required>
                <Combobox
                    id="erp-payroll-withdraw-code"
                    hideSearch
                    matchTriggerWidth
                    buttonProps={{ className: 'w-full' }}
                    options={options}
                    selected={options.find((o) => o.value === code) ?? null}
                    setSelected={(option) => setCode(option?.value ?? null)}
                    placeholder={t('erp.payroll.withdraw.codePlaceholder')}
                    caret
                />
            </FormField>
            <Acknowledge id="erp-payroll-withdraw-not-paid" checked={notPaid} onChange={setNotPaid} label={t('erp.payroll.withdraw.notPaid')} />
        </HrDialog>
    );
}
