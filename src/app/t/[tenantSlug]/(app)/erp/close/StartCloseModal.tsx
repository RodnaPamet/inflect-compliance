'use client';

/**
 * Start the close of a month (Inflect Business P18): the month and the person
 * who gets its tasks. A month may start while an earlier one is open, but it
 * locks only after that one, which is said here.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { UserCombobox } from '@/components/ui/user-combobox';
import { closeBase, type CloseMonth, type CloseRunWire } from '@/lib/erp/close/close-ui';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { CloseFormModal } from './CloseFormModal';
import { ChoiceField } from './fields';
import { useCloseSend } from './use-close-send';

export function StartCloseModal({
    bookId,
    months,
    nextCode,
    initial,
    userId,
    onClose,
    onDone,
}: {
    bookId: string;
    /** The months a close can start for. */
    months: readonly CloseMonth[];
    /** The month whose turn it is. */
    nextCode: string | null;
    initial: string;
    userId: string | null;
    onClose: () => void;
    onDone: (runId: string) => void;
}) {
    const t = useTranslations('modules');
    const { tenantSlug } = useTenantContext();
    const [commandId] = useState(() => newErpCommandId('close-start'));
    const [periodCode, setPeriodCode] = useState(initial);
    const [assignee, setAssignee] = useState(userId);
    const { saving, error, send } = useCloseSend(onClose);

    async function submit() {
        const run = await send<CloseRunWire>(`${closeBase(bookId)}/runs`, { periodCode, ...(assignee ? { assigneeUserId: assignee } : {}), commandId });
        if (run) onDone(run.id);
    }

    return (
        <CloseFormModal
            id="erp-close-start"
            title={t('erp.close.start.title')}
            description={t('erp.close.start.description')}
            confirmLabel={t('erp.close.start.confirm')}
            disabled={!periodCode}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            <ChoiceField
                id="erp-close-start-month"
                label={t('erp.close.months.colMonth')}
                options={months.map((m) => ({ value: m.period.periodCode, label: m.period.periodCode }))}
                value={periodCode}
                onChange={setPeriodCode}
            />
            <FormField label={t('erp.close.start.assignee')} description={t('erp.close.start.assigneeHint')}>
                <UserCombobox
                    tenantSlug={tenantSlug}
                    seatsOf="ERP"
                    id="erp-close-start-assignee"
                    selectedId={assignee}
                    onChange={(id: string | null) => setAssignee(id)}
                    forceDropdown
                    matchTriggerWidth
                />
            </FormField>
            {nextCode && periodCode > nextCode && (
                <InlineNotice variant="warning" id="erp-close-start-earlier">
                    {t('erp.close.start.earlierOpen', { month: nextCode })}
                </InlineNotice>
            )}
        </CloseFormModal>
    );
}
