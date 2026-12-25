'use client';

/**
 * Turn the second person on or off for a book's returns (Inflect Business
 * P17). The workspace's owner alone is offered it, and it says what the
 * change means before it is made.
 */
import { useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import type { TaxApproverSettingWire } from '@/lib/erp/tax-ui';
import { TaxFormModal } from './TaxFormModal';
import { useTaxSend } from './use-tax-send';

export function ApproverModal({
    setting,
    onClose,
    onStale,
    onDone,
}: {
    setting: TaxApproverSettingWire;
    onClose: () => void;
    onStale: () => void;
    onDone: () => void;
}) {
    const t = useTranslations('modules');
    const { saving, error, send } = useTaxSend(onStale);
    const step = setting.secondApprover ? 'turnOff' : 'turnOn';

    async function submit() {
        const body = { bookId: setting.bookId, secondApprover: !setting.secondApprover, expectedRevision: setting.revision };
        if (await send('/erp/tax/approver-setting', body, 'PUT')) onDone();
    }

    return (
        <TaxFormModal
            id="erp-tax-approver-change"
            title={t(`erp.tax.approver.${step}.title`)}
            description={t(`erp.tax.approver.${step}.description`)}
            confirmLabel={t(`erp.tax.approver.${step}.confirm`)}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            {setting.secondApprover && <InlineNotice variant="warning">{t('erp.tax.approver.turnOff.marked')}</InlineNotice>}
        </TaxFormModal>
    );
}
