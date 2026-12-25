'use client';

/**
 * Make the files of a return from the month's decisions (Inflect Business
 * P17). A VAT return may say how much of the tax is set off and how a refund
 * is asked for. The server reads every document again; what is still open
 * becomes a finding on the return, never a guess. One command id per opening.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import {
    isTaxAmount,
    TAX_REFUND_ROUTES,
    taxAmountInput,
    type TaxServiceValue,
    type TaxSourcesWire,
} from '@/lib/erp/tax-ui';
import { ChoiceField } from './fields';
import type { TaxScope } from './TaxClient';
import { TaxFormModal } from './TaxFormModal';
import { useTaxSend } from './use-tax-send';

export function GenerateModal({
    scope,
    services,
    counts,
    onClose,
    onDone,
}: {
    scope: TaxScope;
    /** The services with no return under way for the month; at least one. */
    services: readonly TaxServiceValue[];
    counts: TaxSourcesWire['counts'] | null;
    onClose: () => void;
    onDone: (packageId: string) => void;
}) {
    const t = useTranslations('modules');
    const { saving, error, setError, send } = useTaxSend(onClose);
    const [commandId] = useState(() => newErpCommandId('erp-tax-package'));
    const [service, setService] = useState<TaxServiceValue>(services[0] ?? 'VAT_RETURN');
    const [offset, setOffset] = useState('');
    const [refundRoute, setRefundRoute] = useState('80');
    const vat = service === 'VAT_RETURN';
    const open = counts ? counts.unresolved + counts.held + counts.blocked : 0;

    async function submit() {
        const typed = offset.trim();
        if (vat && typed && (!isTaxAmount(typed) || taxAmountInput(typed).startsWith('-'))) {
            setError(t('erp.tax.need.offset'));
            return;
        }
        const done = await send<{ id: string }>('/erp/tax/packages', {
            bookId: scope.bookId,
            periodCode: scope.periodCode,
            service,
            commandId,
            ...(vat ? { settlement: { refundRoute, ...(typed ? { offset: taxAmountInput(typed) } : {}) } } : {}),
        });
        if (done) onDone(done.id);
    }

    return (
        <TaxFormModal
            id="erp-tax-generate"
            title={t('erp.tax.generate.title', { period: scope.periodCode })}
            description={t('erp.tax.generate.description')}
            confirmLabel={t('erp.tax.generate.confirm')}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            {open > 0 && (
                <InlineNotice variant="warning" id="erp-tax-generate-open">
                    {t('erp.tax.generate.open', { count: open })}
                </InlineNotice>
            )}
            <ChoiceField
                id="erp-tax-generate-service"
                label={t('erp.tax.generate.service')}
                description={t(`erp.tax.generate.serviceHint.${service}`)}
                options={services.map((s) => ({ value: s, label: t(`erp.tax.service.${s}`) }))}
                value={service}
                onChange={(v) => setService(v === 'VIES_RETURN' ? 'VIES_RETURN' : 'VAT_RETURN')}
            />
            {vat && (
                <div className="grid grid-cols-1 gap-compact md:grid-cols-2">
                    <FormField label={t('erp.tax.generate.offset')} description={t('erp.tax.generate.offsetHint')}>
                        <Input id="erp-tax-generate-offset" inputMode="decimal" value={offset} onChange={(e) => setOffset(e.target.value)} maxLength={20} autoComplete="off" />
                    </FormField>
                    <ChoiceField
                        id="erp-tax-generate-refund"
                        label={t('erp.tax.generate.refund')}
                        description={t('erp.tax.generate.refundHint')}
                        options={TAX_REFUND_ROUTES.map((r) => ({ value: r, label: t(`erp.taxPackage.box.${r}`) }))}
                        value={refundRoute}
                        onChange={setRefundRoute}
                    />
                </div>
            )}
        </TaxFormModal>
    );
}
