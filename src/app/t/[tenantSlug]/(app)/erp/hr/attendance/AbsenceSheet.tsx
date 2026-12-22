'use client';

/**
 * One absence beside the list (Inflect Business P22.3). The medical panel is
 * mounted only for a reader the server lets read it; for anybody else nothing
 * is asked for and nothing says there is something to ask for.
 */
import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import type { AbsenceView, HrAccess } from '@/lib/erp/hr/wire';
import { daysText } from '../_time/TimeBits';
import { ABSENCE_STATUS_VARIANT, awayReasonKey } from '../_time/time-ui';
import { useHrTimeT } from '../_time/use-hr-time';
import { LeavePanel } from './LeavePanel';
import { MedicalPanel } from './MedicalPanel';

export type AbsenceAct = 'approve' | 'reject' | 'cancel';
const TONE = { approve: 'info', reject: 'danger', cancel: 'warning' } as const;

export function AbsenceSheet({
    absence,
    access,
    notice,
    onAct,
    onMedicalSaved,
    onClose,
}: {
    absence: AbsenceView;
    access: HrAccess;
    notice: ReactNode;
    onAct: (kind: AbsenceAct) => Promise<void>;
    onMedicalSaved: () => void;
    onClose: () => void;
}) {
    const t = useHrTimeT();
    const [asking, setAsking] = useState<AbsenceAct | null>(null);
    const [lastAsked, setLastAsked] = useState<AbsenceAct>('approve');
    const title = absence.employeeName ?? absence.employmentNumber;
    const acts: AbsenceAct[] = [...(absence.can.decide ? (['approve', 'reject'] as const) : []), ...(absence.can.cancel ? (['cancel'] as const) : [])];
    // The dialog keeps its words while it closes.
    const act = asking ?? lastAsked;
    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="md" title={title}>
            <Sheet.Header title={title} description={absence.employmentNumber} />
            <Sheet.Body>
                <div className="space-y-section" data-testid="hr-absence-sheet">
                    {notice}
                    {acts.length > 0 && (
                        <div className="flex flex-wrap gap-compact">
                            {acts.map((kind) => (
                                <Button
                                    key={kind}
                                    variant="secondary"
                                    size="sm"
                                    onClick={() => {
                                        setAsking(kind);
                                        setLastAsked(kind);
                                    }}
                                    id={`hr-absence-${kind}`}
                                >
                                    {t(`erp.hrTime.absences.act.${kind}`)}
                                </Button>
                            ))}
                        </div>
                    )}
                    <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm md:grid-cols-[auto_1fr]">
                        <dt className="text-content-muted">{t('erp.hrTime.field.dates')}</dt>
                        <dd>{daysText(absence.startsOn, absence.endsOn)}</dd>
                        <dt className="text-content-muted">{t('erp.hrTime.field.workingDays')}</dt>
                        <dd className="tabular-nums">{absence.workingDays}</dd>
                        <dt className="text-content-muted">{t('erp.hrTime.field.reason')}</dt>
                        <dd data-testid="hr-absence-reason">{t(awayReasonKey(absence.absenceKind))}</dd>
                        <dt className="text-content-muted">{t('erp.hrTime.field.status')}</dt>
                        <dd>
                            <StatusBadge variant={ABSENCE_STATUS_VARIANT[absence.absenceStatus]} size="sm">
                                {t(`erp.hrTime.absenceStatus.${absence.absenceStatus}`)}
                            </StatusBadge>
                        </dd>
                    </dl>
                    {access.medical && absence.can.readMedical && <MedicalPanel absenceId={absence.id} mayEdit={access.manage} onSaved={onMedicalSaved} />}
                    <LeavePanel employmentId={absence.employmentId} mayRecordOpening={access.manage} />
                </div>
            </Sheet.Body>
            <ConfirmDialog
                showModal={asking !== null}
                setShowModal={(next) => {
                    if (!next) setAsking(null);
                }}
                tone={TONE[act]}
                title={t(`erp.hrTime.absences.ask.${act}`)}
                description={t(`erp.hrTime.absences.askHint.${act}`, { person: title, days: daysText(absence.startsOn, absence.endsOn) })}
                confirmLabel={t(`erp.hrTime.absences.confirm.${act}`)}
                cancelLabel={t('erp.hrTime.common.goBack')}
                onConfirm={() => onAct(act)}
                onCancel={() => setAsking(null)}
            />
        </Sheet>
    );
}
