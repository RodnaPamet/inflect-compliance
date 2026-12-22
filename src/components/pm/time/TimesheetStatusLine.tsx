'use client';

/**
 * My time's status line for the week shown (Islestone module A20c;
 * Islestone's `components/time/TimesheetStatusLine.tsx`, sub-phase 3.4c, same
 * licensor; its owner decisions 256 and 268 to 270): not submitted, submitted,
 * approved, returned with the approver's explanation, or taken back, with
 * Submit or Take back as the server offers them (`viewer`). An empty week asks
 * before it is submitted. Nothing shows while approval is off and the week was
 * never submitted.
 */
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/ui/hooks';
import type { TimesheetWeekData } from '@/lib/pm/time/timesheets';
import { formatDate } from '@inflect/ui/lib/format-date';

import { useTimesheetWrites } from './use-timesheets';

export function TimesheetStatusLine({ week }: { week: TimesheetWeekData }) {
    const t = useTranslations('modules.pm.time.status');
    const writes = useTimesheetWrites();
    const toast = useToast();
    const [confirmEmpty, setConfirmEmpty] = useState(false);
    const [busy, setBusy] = useState(false);
    const sheet = week.timesheet;
    if (!week.approvalRequired && !sheet) return null;

    const run = async (write: () => Promise<string | null>) => {
        setBusy(true);
        const refused = await write();
        setBusy(false);
        if (refused) toast.error(refused);
    };
    const submit = () => run(() => writes.submit(week.weekStart));
    const by = sheet?.decidedByName ?? t('anApprover');
    const text =
        sheet?.status === 'SUBMITTED'
            ? t('submitted', { date: formatDate(sheet.submittedAt) })
            : sheet?.status === 'APPROVED'
              ? t('approved', { name: by, date: formatDate(sheet.decidedAt) })
              : sheet?.status === 'RETURNED'
                ? t('returned', { name: by })
                : sheet?.status === 'WITHDRAWN'
                  ? t('withdrawn')
                  : t('notSubmitted');

    return (
        <section aria-label={t('label')} className="space-y-tight rounded-md border border-border-subtle p-3" data-testid="pm-timesheet-status">
            <div className="flex flex-wrap items-center gap-default">
                <p className="text-sm font-medium text-content-emphasis">{text}</p>
                {week.viewer.submit && (
                    <Button id="pm-timesheet-submit" variant="secondary" size="sm" text={t('submit')} loading={busy} onClick={() => (week.sums.entries === 0 ? setConfirmEmpty(true) : void submit())} />
                )}
                {week.viewer.withdraw && sheet && (
                    <Button id="pm-timesheet-withdraw" variant="secondary" size="sm" text={t('withdraw')} loading={busy} onClick={() => void run(() => writes.withdraw(sheet))} />
                )}
            </div>
            {sheet?.status === 'RETURNED' && sheet.returnExplanation && <p className="whitespace-pre-wrap break-words text-sm text-content-default">{sheet.returnExplanation}</p>}
            {week.timerOn && week.approvalRequired && !week.frozen && <p className="text-xs text-content-muted">{t('timerOn')}</p>}
            {week.frozen && <p className="text-xs text-content-muted">{t('frozen')}</p>}
            <ConfirmDialog
                showModal={confirmEmpty}
                setShowModal={setConfirmEmpty}
                title={t('emptyTitle')}
                description={t('emptyBody')}
                confirmLabel={t('submit')}
                cancelLabel={t('cancel')}
                onConfirm={() => {
                    setConfirmEmpty(false);
                    void submit();
                }}
            />
        </section>
    );
}
