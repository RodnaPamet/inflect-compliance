'use client';

/**
 * Sign a difference between the return and the ledger (Inflect Business P17)
 * with one of the reasons its group allows. A difference nobody can place
 * needs written words. The amount signed is the one on screen.
 */
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { Textarea } from '@/components/ui/textarea';
import { taxMoney, type TaxPackageWire } from '@/lib/erp/tax-ui';
import { BRIDGE_SIGNOFF_CODES } from '@/lib/erp/vat/bridge';
import { ChoiceField } from '../../fields';
import { TaxFormModal } from '../../TaxFormModal';
import { useTaxSend } from '../../use-tax-send';
import type { PackageTarget } from './PackageStepModal';

export function SignoffModal({
    target,
    group,
    currency,
    onClose,
    onStale,
    onDone,
}: {
    target: PackageTarget;
    group: TaxPackageWire['bridge']['groups'][number];
    currency: string;
    onClose: () => void;
    onStale: () => void;
    onDone: () => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const { saving, error, setError, send } = useTaxSend(onStale);
    const codes = group.code === 'MATCHED' ? [] : BRIDGE_SIGNOFF_CODES[group.code];
    const [code, setCode] = useState(codes.length === 1 ? codes[0] : '');
    const [explanation, setExplanation] = useState('');
    const needsWords = group.code === 'UNEXPLAINED';

    async function submit() {
        const note = explanation.trim();
        if (!code) {
            setError(t('erp.tax.need.reason'));
            return;
        }
        if (needsWords && note.length < 10) {
            setError(t('erp.tax.need.explanation'));
            return;
        }
        const done = await send(`/erp/tax/packages/${target.id}/signoffs`, {
            expectedVersion: target.version,
            groupCode: group.code,
            differenceMinor: group.differenceMinor,
            signoffCode: code,
            ...(note ? { explanation: note } : {}),
        });
        if (done) onDone();
    }

    return (
        <TaxFormModal
            id="erp-tax-signoff"
            title={t('erp.taxPackage.sign.title', { group: t(`erp.taxPackage.group.${group.code}`) })}
            description={t('erp.taxPackage.sign.description', { amount: taxMoney(group.differenceMinor, currency, locale) })}
            confirmLabel={t('erp.taxPackage.sign.confirm')}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            <ChoiceField
                id="erp-tax-signoff-code"
                label={t('erp.tax.classify.reason')}
                options={codes.map((c) => ({ value: c, label: t(`erp.taxPackage.signoff.${c}`) }))}
                value={code}
                onChange={setCode}
            />
            <FormField
                label={t('erp.taxPackage.sign.explanation')}
                description={t(needsWords ? 'erp.taxPackage.sign.explanationNeeded' : 'erp.taxPackage.sign.explanationHint')}
                required={needsWords}
            >
                <Textarea id="erp-tax-signoff-note" value={explanation} onChange={(e) => setExplanation(e.target.value)} maxLength={500} rows={3} />
            </FormField>
        </TaxFormModal>
    );
}
