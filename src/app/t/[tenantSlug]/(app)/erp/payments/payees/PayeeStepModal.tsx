'use client';

/**
 * Verify, reject or retire a payee (Inflect Business P21). A verifier says
 * how the account was checked and where the evidence is kept, and is told
 * that a call goes to a number already on file. The warnings on the account
 * are repeated here, where the decision is taken.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { billAccountOf, groupedIban, type PayeeWire } from '@/lib/erp/payment-master-ui';
import { ERP_PAYEE_REJECT_CODES, ERP_PAYEE_RETIRE_CODES, ERP_PAYEE_VERIFY_METHODS } from '@/lib/erp/payments';
import { StepModal } from './StepModal';

export type PayeeStep = 'verify' | 'reject' | 'retire';

export function PayeeStepModal({
    step,
    payee,
    onClose,
    onDone,
    onStale,
}: {
    step: PayeeStep;
    payee: PayeeWire;
    onClose: () => void;
    onDone: (payee: PayeeWire) => void;
    onStale: () => void;
}) {
    const t = useTranslations('modules');
    const [code, setCode] = useState('');
    const [evidence, setEvidence] = useState('');

    const options =
        step === 'verify'
            ? ERP_PAYEE_VERIFY_METHODS.map((c) => ({ value: c as string, label: t(`erp.paymentMaster.payees.method.${c}`) }))
            : step === 'reject'
              ? ERP_PAYEE_REJECT_CODES.map((c) => ({ value: c as string, label: t(`erp.paymentMaster.payees.rejectCode.${c}`) }))
              : ERP_PAYEE_RETIRE_CODES.map((c) => ({ value: c as string, label: t(`erp.paymentMaster.payees.retireCode.${c}`) }));

    function body(): Record<string, string> | string {
        if (!code) return t(step === 'verify' ? 'erp.paymentMaster.payees.need.method' : 'erp.paymentMaster.needReason');
        if (step === 'retire') return { retireCode: code };
        if (step === 'reject') return { decision: 'REJECT', rejectCode: code };
        const reference = evidence.trim();
        return reference ? { decision: 'VERIFY', verifyMethod: code, verifyEvidenceRef: reference } : t('erp.paymentMaster.payees.need.evidence');
    }

    return (
        <StepModal<{ payee: PayeeWire }>
            id="erp-payee-step"
            title={t(`erp.paymentMaster.payees.step.${step}`)}
            description={t(`erp.paymentMaster.payees.stepDesc.${step}`)}
            path={`/erp/payees/${payee.id}/${step === 'retire' ? 'retire' : 'decision'}`}
            version={payee.version}
            body={body}
            fields={`${code}|${evidence}`}
            onClose={onClose}
            onDone={(answer) => onDone(answer.payee)}
            onStale={onStale}
        >
            {step === 'verify' && (
                <>
                    {payee.iban && (
                        <p className="break-words text-sm text-content-default">
                            {payee.legalName} · <span className="tabular-nums">{groupedIban(payee.iban)}</span>
                        </p>
                    )}
                    {billAccountOf(payee) === 'DIFFERENT' && (
                        <InlineNotice variant="warning" id="erp-payee-step-bill-different">
                            {t('erp.paymentMaster.payees.billDifferent')}
                        </InlineNotice>
                    )}
                    <InlineNotice variant="info" id="erp-payee-call-back">
                        {t('erp.paymentMaster.payees.callBack')}
                    </InlineNotice>
                </>
            )}
            <FormField label={t(step === 'verify' ? 'erp.paymentMaster.payees.methodLabel' : 'erp.paymentMaster.reason')} required>
                <Combobox
                    hideSearch
                    id="erp-payee-step-code"
                    options={options}
                    selected={options.find((o) => o.value === code) ?? null}
                    setSelected={(o) => setCode(o?.value ?? '')}
                    placeholder={t(step === 'verify' ? 'erp.paymentMaster.payees.methodPlaceholder' : 'erp.paymentMaster.reasonPlaceholder')}
                    matchTriggerWidth
                    buttonProps={{ className: 'w-full' }}
                    caret
                />
            </FormField>
            {step === 'verify' && (
                <FormField label={t('erp.paymentMaster.payees.evidence')} description={t('erp.paymentMaster.payees.evidenceDesc')} required>
                    <Input id="erp-payee-step-evidence" value={evidence} maxLength={200} onChange={(e) => setEvidence(e.target.value)} />
                </FormField>
            )}
            {step === 'retire' && code === 'ACCOUNT_CHANGED' && (
                <InlineNotice variant="info" id="erp-payee-new-account">
                    {t('erp.paymentMaster.payees.changedAccount')}
                </InlineNotice>
            )}
        </StepModal>
    );
}
