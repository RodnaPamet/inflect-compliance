'use client';

/** One shift beside the list (Inflect Business P22.3), with the acts the server offers on it. */
import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDate } from '@inflect/ui/lib/format-date';
import type { ShiftView } from '@/lib/erp/hr/wire';
import { SHIFT_STATUS_VARIANT, shiftTimes, shiftWorkedMinutes } from '../_time/time-ui';
import { useDurationText, useHrTimeT } from '../_time/use-hr-time';

export function ShiftSheet({
    shift,
    notice,
    busy,
    onApprove,
    onConfirm,
    onCorrect,
    onVoid,
    onClose,
}: {
    shift: ShiftView;
    notice: ReactNode;
    busy: boolean;
    onApprove: () => Promise<void>;
    /** The planned times were worked. */
    onConfirm: () => Promise<void>;
    /** Other times were worked: ask for them first. */
    onCorrect: () => void;
    /** Voids the shift as it was when the question was asked. */
    onVoid: (shift: ShiftView) => Promise<void>;
    onClose: () => void;
}) {
    const t = useHrTimeT();
    const duration = useDurationText();
    const [voiding, setVoiding] = useState<ShiftView | null>(null);
    const title = shift.employeeName ?? shift.employmentNumber;
    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="md" title={title}>
            <Sheet.Header title={title} description={shift.employmentNumber} />
            <Sheet.Body>
                <div className="space-y-section" data-testid="hr-shift-sheet">
                    {notice}
                    {(shift.can.approve || shift.can.confirm || shift.can.void) && (
                        <div className="flex flex-wrap gap-compact">
                            {shift.can.confirm && (
                                <Button variant="secondary" size="sm" disabled={busy} onClick={() => void onConfirm()} id="hr-shift-confirm">
                                    {t('erp.hrTime.shifts.confirm')}
                                </Button>
                            )}
                            {shift.can.confirm && (
                                <Button variant="secondary" size="sm" disabled={busy} onClick={onCorrect} id="hr-shift-correct">
                                    {t('erp.hrTime.shifts.correct')}
                                </Button>
                            )}
                            {shift.can.approve && (
                                <Button variant="secondary" size="sm" disabled={busy} onClick={() => void onApprove()} id="hr-shift-approve">
                                    {t('erp.hrTime.shifts.approve')}
                                </Button>
                            )}
                            {shift.can.void && (
                                <Button variant="secondary" size="sm" disabled={busy} onClick={() => setVoiding(shift)} id="hr-shift-void">
                                    {t('erp.hrTime.shifts.void')}
                                </Button>
                            )}
                        </div>
                    )}
                    <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm md:grid-cols-[auto_1fr]">
                        <dt className="text-content-muted">{t('erp.hrTime.field.when')}</dt>
                        <dd>
                            {formatDate(shift.workedOn)}, <span className="tabular-nums">{shiftTimes(shift)}</span>
                        </dd>
                        <dt className="text-content-muted">{t('erp.hrTime.field.shiftKind')}</dt>
                        <dd>{t(`erp.hrTime.shiftKind.${shift.shiftKind}`)}</dd>
                        <dt className="text-content-muted">{t('erp.hrTime.field.status')}</dt>
                        <dd>
                            <StatusBadge variant={SHIFT_STATUS_VARIANT[shift.shiftStatus]} size="sm">
                                {t(`erp.hrTime.shiftStatus.${shift.shiftStatus}`)}
                            </StatusBadge>
                        </dd>
                        <dt className="text-content-muted">{t('erp.hrTime.field.break')}</dt>
                        <dd>{duration(shift.breakMinutes)}</dd>
                        <dt className="text-content-muted">{t('erp.hrTime.field.worked')}</dt>
                        <dd>{duration(shiftWorkedMinutes(shift))}</dd>
                        <dt className="text-content-muted">{t('erp.hrTime.field.overtime')}</dt>
                        <dd>{shift.overtimeMinutes > 0 ? duration(shift.overtimeMinutes) : t('erp.hrTime.common.none')}</dd>
                    </dl>
                </div>
            </Sheet.Body>
            <ConfirmDialog
                showModal={voiding !== null}
                setShowModal={(next) => {
                    if (!next) setVoiding(null);
                }}
                tone="warning"
                title={t('erp.hrTime.shifts.voidTitle')}
                description={t('erp.hrTime.shifts.voidBody')}
                confirmLabel={t('erp.hrTime.shifts.void')}
                cancelLabel={t('erp.hrTime.common.cancel')}
                onConfirm={async () => {
                    if (voiding) await onVoid(voiding);
                }}
                onCancel={() => setVoiding(null)}
            />
        </Sheet>
    );
}
