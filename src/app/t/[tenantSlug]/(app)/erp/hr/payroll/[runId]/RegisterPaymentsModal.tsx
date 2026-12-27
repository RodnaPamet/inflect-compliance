'use client';

/** Registers salaries as amounts to pay: the ready ones, each left ticked or not, and a possible duplicate only when somebody confirms it. */
import { useState } from 'react';
import { useLocale } from 'next-intl';
import type { SalaryPaymentRow, SalaryPaymentView } from '@/app-layer/usecases/erp/hr/payroll/instruction-payments';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ledgerAmountText } from '@/lib/erp/ledger-ui';
import { registrationOf, salaryPaymentsPath } from '@/lib/erp/payroll/salary-payments-ui';
import { HrDialog } from '../../HrDialog';
import { useCommandId, useHrSend, useHrT } from '../../use-hr-ui';
import { Acknowledge } from './Acknowledge';

interface Props {
    runId: string;
    items: readonly SalaryPaymentView[];
    currency: string;
    onClose: () => void;
    onReread: () => void;
    onDone: (rows: readonly SalaryPaymentRow[]) => void;
}

export function RegisterPaymentsModal({ runId, items: listed, currency, onClose, onReread, onDone }: Props) {
    const t = useHrT();
    const locale = useLocale();
    const send = useHrSend();
    const commandFor = useCommandId();
    // Held as listed when the dialog opened: a re-read behind it could turn a ticked salary into a
    // possible duplicate, already ticked. Sent as it was shown, the server leaves that one out.
    const [items] = useState(listed);
    const ready = items.filter((i) => i.state === 'READY');
    const twice = items.filter((i) => i.code === 'POSSIBLE_DUPLICATE');
    const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(ready.map((i) => i.instructionKey)));
    const toggle = (key: string, on: boolean) => {
        const next = new Set(chosen);
        if (on) next.add(key);
        else next.delete(key);
        setChosen(next);
    };
    const line = (i: SalaryPaymentView, key: string) => (
        <Acknowledge
            key={i.instructionKey}
            id={`salary-register-${i.employmentId}`}
            checked={chosen.has(i.instructionKey)}
            onChange={(on) => toggle(i.instructionKey, on)}
            label={t(key, { name: i.payee, amount: ledgerAmountText(i.amount, currency, locale), count: i.duplicates.length })}
        />
    );
    return (
        <HrDialog
            id="salary-register"
            title={t('erp.salaryPayments.register.title')}
            description={t('erp.salaryPayments.register.description')}
            submitLabel={t('erp.salaryPayments.register.submit')}
            blocked={ready.length === 0 && twice.length === 0}
            version={null}
            send={() => {
                const body = registrationOf(items, chosen);
                if (body.instructionKeys.length === 0) return t('erp.salaryPayments.register.needOne');
                return send(salaryPaymentsPath(runId), { ...body, commandId: commandFor(body) });
            }}
            onDone={(body) => onDone((body as { items: readonly SalaryPaymentRow[] }).items)}
            onReread={onReread}
            onClose={onClose}
        >
            {ready.length > 0 && <div className="space-y-compact">{ready.map((i) => line(i, 'erp.salaryPayments.register.line'))}</div>}
            {twice.length > 0 && (
                <>
                    <InlineNotice variant="warning" id="salary-register-twice" title={t('erp.salaryPayments.register.twiceTitle')}>
                        {t('erp.salaryPayments.register.twice')}
                    </InlineNotice>
                    <div className="space-y-compact">{twice.map((i) => line(i, 'erp.salaryPayments.register.twiceLine'))}</div>
                </>
            )}
        </HrDialog>
    );
}
