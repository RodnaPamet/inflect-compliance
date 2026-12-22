'use client';

/**
 * Withdraw a return that was not sent (Inflect Business P17). Once the filing
 * was handed off somebody may have uploaded it, so the only reason taken then
 * is the statement that nothing was sent.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { TAX_WITHDRAW_REASONS } from '@/lib/erp/tax-ui';
import { ChoiceField } from '../../fields';
import { TaxFormModal } from '../../TaxFormModal';
import { useTaxSend } from '../../use-tax-send';
import type { PackageTarget } from './PackageStepModal';

export function WithdrawModal({
    target,
    maybeSubmitted,
    onClose,
    onStale,
    onDone,
}: {
    target: PackageTarget;
    maybeSubmitted: boolean;
    onClose: () => void;
    onStale: () => void;
    onDone: () => void;
}) {
    const t = useTranslations('modules');
    const { saving, error, setError, send } = useTaxSend(onStale);
    const [code, setCode] = useState('');
    const reasons = TAX_WITHDRAW_REASONS.filter((r) => !maybeSubmitted || r === 'NOT_SUBMITTED');

    async function submit() {
        if (!code) {
            setError(t('erp.tax.need.reason'));
            return;
        }
        if (await send(`/erp/tax/packages/${target.id}/withdraw`, { expectedVersion: target.version, code })) onDone();
    }

    return (
        <TaxFormModal
            id="erp-tax-package-withdraw-form"
            title={t('erp.taxPackage.withdraw.title')}
            description={t('erp.taxPackage.withdraw.description')}
            confirmLabel={t('erp.taxPackage.withdraw.confirm')}
            destructive
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            {maybeSubmitted && <InlineNotice variant="warning">{t('erp.taxPackage.withdraw.maybeSubmitted')}</InlineNotice>}
            <ChoiceField
                id="erp-tax-package-withdraw-reason"
                label={t('erp.tax.classify.reason')}
                options={reasons.map((r) => ({ value: r, label: t(`erp.taxPackage.withdraw.reason.${r}`) }))}
                value={code}
                onChange={setCode}
            />
        </TaxFormModal>
    );
}
