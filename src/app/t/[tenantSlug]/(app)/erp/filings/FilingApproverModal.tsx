'use client';

/**
 * Turn the second person on or off for a company's filings (Inflect Business
 * P19). The workspace's owner alone is offered it, and it says what the
 * change means before it is made.
 */
import { useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import type { FilingApproverWire } from '@/lib/erp/filing/filing-ui';
import { CloseFormModal } from '../close/CloseFormModal';
import { useFilingSend } from './use-filing-send';

export function FilingApproverModal({ setting, onClose, onStale, onDone }: { setting: FilingApproverWire; onClose: () => void; onStale: () => void; onDone: () => void }) {
    const t = useTranslations('modules');
    const { saving, error, send } = useFilingSend(onStale);
    const step = setting.secondApprover ? 'turnOff' : 'turnOn';

    async function submit() {
        const body = { bookId: setting.bookId, secondApprover: !setting.secondApprover, expectedRevision: setting.revision };
        if (await send('/erp/filings/approver-setting', body, 'PUT')) onDone();
    }

    return (
        <CloseFormModal
            id="erp-filings-approver-change"
            title={t(`erp.filings.approver.${step}.title`)}
            description={t(`erp.filings.approver.${step}.description`)}
            confirmLabel={t(`erp.filings.approver.${step}.confirm`)}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            {setting.secondApprover && <InlineNotice variant="warning">{t('erp.filings.approver.turnOff.marked')}</InlineNotice>}
        </CloseFormModal>
    );
}
