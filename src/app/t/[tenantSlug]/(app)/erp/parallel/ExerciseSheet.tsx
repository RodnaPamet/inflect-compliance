'use client';

/** Every try of one exercise (Inflect Business P27.2), newest first: how it went, what was measured, and what the second person said. */
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import type { ErpDrillKind } from '@/lib/erp/cutover/drills';
import { DRILL_OUTCOME_VARIANT, DRILL_REVIEW_VARIANT, drillMeasureKey, drillReviewState, type DrillRow } from '@/lib/erp/cutover/parallel-ui';
import { Facts, RecordSheet } from '../_shared/RecordSheet';
import type { ClosePersonName } from '../close/use-people';

/** The measures and their numbers in the order the exercise asks for them. */
export function ExerciseFacts({ drill, nameOf }: { drill: DrillRow; nameOf?: ClosePersonName }) {
    const t = useTranslations('modules');
    return (
        <Facts
            rows={[
                [t('erp.parallel.record.started'), formatDateTime(drill.startedAt)],
                [t('erp.parallel.record.finished'), formatDateTime(drill.finishedAt)],
                ...Object.entries(drill.measures).map(([code, n]) => [t(`erp.parallel.measure.${drillMeasureKey(code)}`), String(n)] as const),
                [t('erp.parallel.document.label'), drill.evidenceReference],
                ...(nameOf
                    ? ([
                          [t('erp.parallel.record.by'), nameOf(drill.recordedByUserId)],
                          ...(drill.reviewedAt ? [[t('erp.parallel.record.reviewedBy'), `${nameOf(drill.reviewedByUserId)}, ${formatDateTime(drill.reviewedAt)}`] as const] : []),
                      ] as const)
                    : []),
            ]}
        />
    );
}

export function ExerciseSheet({ kind, name, tries, archived, nameOf, onReview, onClose }: {
    kind: ErpDrillKind;
    name: string;
    tries: readonly DrillRow[];
    archived: boolean;
    nameOf: ClosePersonName;
    onReview: (drill: DrillRow) => void;
    onClose: () => void;
}) {
    const t = useTranslations('modules');
    return (
        <RecordSheet id="erp-exercise-sheet" title={name} description={t(`erp.parallel.exercise.${kind}.about`)} failed={false} ready onClose={onClose}>
            {tries.length === 0 ? (
                <p className="text-sm text-content-muted">{t('erp.parallel.exercises.neverDone')}</p>
            ) : (
                <ul className="space-y-default">
                    {tries.map((drill) => {
                        const review = drillReviewState(drill);
                        return (
                            <li key={drill.id}>
                                <Card density="compact" className="space-y-default" data-testid={`erp-exercise-${drill.id}`}>
                                    <div className="flex flex-wrap items-center gap-tight">
                                        <StatusBadge variant={DRILL_OUTCOME_VARIANT[drill.drillOutcome]}>{t(`erp.parallel.outcome.${drill.drillOutcome}`)}</StatusBadge>
                                        <StatusBadge variant={DRILL_REVIEW_VARIANT[review]}>{t(`erp.parallel.reviewState.${review}`)}</StatusBadge>
                                        {drill.approvedAlone && <StatusBadge variant="neutral">{t('erp.parallel.onePerson')}</StatusBadge>}
                                    </div>
                                    <ExerciseFacts drill={drill} nameOf={nameOf} />
                                    {drill.needsAnother && <p className="text-sm text-content-muted">{t('erp.parallel.exercises.needsAnother')}</p>}
                                    {drill.canReview && !archived && (
                                        <Button variant="secondary" size="sm" onClick={() => onReview(drill)}>
                                            {t('erp.parallel.exercises.review')}
                                        </Button>
                                    )}
                                </Card>
                            </li>
                        );
                    })}
                </ul>
            )}
        </RecordSheet>
    );
}
