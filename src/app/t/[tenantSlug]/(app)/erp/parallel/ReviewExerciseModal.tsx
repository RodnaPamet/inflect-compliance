'use client';

/** Say whether an exercise went as it was written down (Inflect Business P27.2). Said once, by somebody who did not record it unless the owner lets one person do both. */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { drillReviewPath, type DrillRow } from '@/lib/erp/cutover/parallel-ui';
import { CloseFormModal } from '../close/CloseFormModal';
import { ChoiceField } from '../close/fields';
import { ExerciseFacts } from './ExerciseSheet';
import { useParallelSend } from './use-parallel-send';

const DECISIONS = ['CONFIRMED', 'REFUSED'] as const;

export function ReviewExerciseModal({ drill, userId, onClose, onStale, onDone }: {
    drill: DrillRow;
    userId: string | null;
    onClose: () => void;
    onStale: () => void;
    onDone: (message: string) => void;
}) {
    const t = useTranslations('modules');
    const [decision, setDecision] = useState<(typeof DECISIONS)[number] | ''>('');
    const { saving, error, send } = useParallelSend(onStale);

    async function submit() {
        if (await send(drillReviewPath(drill.id), { decision, expectedVersion: drill.version })) onDone(t(`erp.parallel.review.done.${decision}`));
    }

    return (
        <CloseFormModal
            id="erp-exercise-review"
            title={t('erp.parallel.review.title', { name: t(`erp.parallel.exercise.${drill.drillKind}.name`) })}
            description={t('erp.parallel.review.description')}
            confirmLabel={t(decision === 'REFUSED' ? 'erp.parallel.review.refuse' : 'erp.parallel.review.confirm')}
            destructive={decision === 'REFUSED'}
            disabled={decision === ''}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            <p className="text-sm text-content-default">{t(`erp.parallel.review.said.${drill.drillOutcome}`)}</p>
            <ExerciseFacts drill={drill} />
            <ChoiceField
                id="erp-exercise-decision"
                label={t('erp.parallel.review.decision')}
                options={DECISIONS.map((d) => ({ value: d, label: t(`erp.parallel.review.option.${d}`) }))}
                value={decision}
                onChange={(next) => setDecision(DECISIONS.find((d) => d === next) ?? '')}
            />
            {drill.recordedByUserId === userId && <InlineNotice variant="warning">{t('erp.parallel.review.own')}</InlineNotice>}
        </CloseFormModal>
    );
}
