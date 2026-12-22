'use client';

/** Submit a return for approval, approve it, or give it back (Inflect Business P17). */
import { useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { TaxFormModal } from '../../TaxFormModal';
import { useTaxSend } from '../../use-tax-send';

export type PackageStep = 'submit' | 'approve' | 'return';
/** The package a dialog acts on, at the version on screen. */
export interface PackageTarget {
    id: string;
    version: number;
}

export function PackageStepModal({
    step,
    target,
    own,
    onClose,
    onStale,
    onDone,
}: {
    step: PackageStep;
    target: PackageTarget;
    /** The person approving also prepared, sent or signed part of it. */
    own: boolean;
    onClose: () => void;
    onStale: () => void;
    onDone: () => void;
}) {
    const t = useTranslations('modules');
    const { saving, error, send } = useTaxSend(onStale);

    async function submit() {
        const path = `/erp/tax/packages/${target.id}`;
        const done =
            step === 'submit'
                ? await send(`${path}/submit`, { expectedVersion: target.version })
                : await send(`${path}/decision`, { expectedVersion: target.version, outcome: step === 'approve' ? 'APPROVE' : 'RETURN' });
        if (done) onDone();
    }

    return (
        <TaxFormModal
            id="erp-tax-package-step"
            title={t(`erp.taxPackage.step.${step}.title`)}
            description={t(`erp.taxPackage.step.${step}.description`)}
            confirmLabel={t(`erp.taxPackage.step.${step}.confirm`)}
            destructive={step === 'return'}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            {step === 'approve' && own && <InlineNotice variant="warning">{t('erp.taxPackage.step.approve.own')}</InlineNotice>}
        </TaxFormModal>
    );
}
