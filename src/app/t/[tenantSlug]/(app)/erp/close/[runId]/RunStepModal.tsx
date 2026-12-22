'use client';

/**
 * The steps of a close that need no form (Inflect Business P18): sign a line,
 * freeze the figures, lock the month, take back the entries that are due.
 * Each says what it does before it does it.
 */
import { useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { CloseFormModal } from '../CloseFormModal';
import { useCloseSend } from '../use-close-send';

export type RunStep =
    | { kind: 'sign'; itemCode: string; version: number }
    | { kind: 'freeze'; version: number }
    /** `own`: the reader froze these figures too. */
    | { kind: 'lock'; version: number; own: boolean }
    | { kind: 'reversals'; periodCode: string };

export function RunStepModal({
    step,
    base,
    runId,
    month,
    onClose,
    onStale,
    onDone,
}: {
    step: RunStep;
    /** The close API of the book. */
    base: string;
    runId: string;
    month: string;
    onClose: () => void;
    onStale: () => void;
    onDone: (message: string) => void;
}) {
    const t = useTranslations('modules');
    const { saving, error, send } = useCloseSend(onStale);
    const line = step.kind === 'sign' ? t(`erp.close.item.${step.itemCode}`) : '';

    async function submit() {
        if (step.kind === 'reversals') {
            const result = await send<{ awaiting: unknown[]; remaining: number }>(`${base}/reversals`, { periodCode: step.periodCode });
            if (result) onDone(t(result.awaiting.length > 0 ? 'erp.close.run.step.reversals.awaiting' : result.remaining > 0 ? 'erp.close.run.step.reversals.more' : 'erp.close.run.step.reversals.done'));
            return;
        }
        const run = `${base}/runs/${runId}`;
        const path = step.kind === 'sign' ? `${run}/items/${step.itemCode}/sign` : `${run}/${step.kind}`;
        if (await send(path, { expectedVersion: step.version })) onDone(t(`erp.close.run.step.${step.kind}.done`, { line, month }));
    }

    return (
        <CloseFormModal
            id="erp-close-step"
            title={t(`erp.close.run.step.${step.kind}.title`, { line, month })}
            description={t(`erp.close.run.step.${step.kind}.description`)}
            confirmLabel={t(`erp.close.run.step.${step.kind}.confirm`)}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            {step.kind === 'lock' && step.own && (
                <InlineNotice variant="warning" id="erp-close-step-alone">
                    {t('erp.close.approveAlone')}
                </InlineNotice>
            )}
        </CloseFormModal>
    );
}
