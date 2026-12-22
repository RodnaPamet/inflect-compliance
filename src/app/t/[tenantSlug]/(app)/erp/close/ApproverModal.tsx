'use client';

/**
 * Turn the second person on or off for a book (Inflect Business P18): its
 * assets, month closes and yearly statements. The workspace's owner alone is
 * offered it, and it says what the change means before it is made.
 */
import { useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { closeApproverPath, type CloseApproverSettingWire } from '@/lib/erp/close/close-ui';
import { CloseFormModal } from './CloseFormModal';
import { useCloseSend } from './use-close-send';

export function ApproverModal({
    setting,
    onClose,
    onStale,
    onDone,
}: {
    setting: CloseApproverSettingWire;
    onClose: () => void;
    onStale: () => void;
    onDone: () => void;
}) {
    const t = useTranslations('modules');
    const { saving, error, send } = useCloseSend(onStale);
    const step = setting.secondApprover ? 'turnOff' : 'turnOn';

    async function submit() {
        const body = { secondApprover: !setting.secondApprover, expectedRevision: setting.revision };
        if (await send(closeApproverPath(setting.bookId), body, 'PUT')) onDone();
    }

    return (
        <CloseFormModal
            id="erp-close-approver-change"
            title={t(`erp.close.approver.${step}.title`)}
            description={t(`erp.close.approver.${step}.description`)}
            confirmLabel={t(`erp.close.approver.${step}.confirm`)}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            {setting.secondApprover && <InlineNotice variant="warning">{t('erp.close.approver.turnOff.marked')}</InlineNotice>}
        </CloseFormModal>
    );
}
