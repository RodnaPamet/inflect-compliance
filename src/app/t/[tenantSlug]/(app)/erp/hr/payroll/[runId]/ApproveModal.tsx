'use client';

/**
 * Approve a pay run (Inflect Business P23). The approver sees what it comes to,
 * who is left out and why, when the totals would give one person's pay away,
 * and that they are on the run themselves. What needs acknowledging is a tick
 * of its own; the approval names the figures on screen by their hash.
 */
import { useState } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Label } from '@/components/ui/label';
import { HrDialog } from '../../HrDialog';
import { useHrSend } from '../../use-hr-ui';
import { payRunPath } from '../payroll-ui';
import { TotalsRows } from '../PayslipBody';
import { usePayrollWords } from '../use-payroll';
import { LeftOutList } from './LeftOutList';
import type { RunStepProps } from './RunStepModals';

export function ApproveModal({ run, ...dialog }: RunStepProps) {
    const { t } = usePayrollWords();
    const send = useHrSend();
    const [isolated, setIsolated] = useState(false);
    const [smallGroup, setSmallGroup] = useState(false);
    const { acknowledgeIsolated, acknowledgeSmallGroup } = run.needs;
    return (
        <HrDialog
            {...dialog}
            id="erp-payroll-approve"
            title={t('erp.payroll.approve.title')}
            description={t('erp.payroll.approve.desc')}
            submitLabel={t('erp.payroll.approve.submit')}
            blocked={!run.can.approve}
            version={run.version}
            send={(expectedVersion) => {
                if (acknowledgeIsolated && !isolated) return t('erp.payroll.approve.isolatedMissing');
                if (acknowledgeSmallGroup && !smallGroup) return t('erp.payroll.approve.smallGroupMissing');
                return send(`${payRunPath(run.id)}/approve`, {
                    expectedVersion,
                    resultsHash: run.resultsHash,
                    ...(acknowledgeIsolated ? { acknowledgeIsolated: true } : {}),
                    ...(acknowledgeSmallGroup ? { acknowledgeSmallGroup: true } : {}),
                });
            }}
        >
            <p className="text-sm text-content-muted">{t('erp.payroll.approve.people', { count: run.peopleCount - run.isolatedCount })}</p>
            <TotalsRows totals={run.totals} signed={run.runKind === 'DELTA'} id="erp-payroll-approve-totals" />
            {run.approverIsPaid && (
                <InlineNotice variant="info" id="erp-payroll-approve-paid" title={t('erp.payroll.approve.youArePaidTitle')}>
                    {t('erp.payroll.approve.youArePaid')}
                </InlineNotice>
            )}
            <LeftOutList run={run} id="erp-payroll-approve-left-out" />
            {acknowledgeIsolated && (
                <Acknowledge id="erp-payroll-ack-isolated" checked={isolated} onChange={setIsolated} label={t('erp.payroll.approve.ackIsolated')} />
            )}
            {acknowledgeSmallGroup && (
                <>
                    <InlineNotice variant="warning" id="erp-payroll-approve-small-group" title={t('erp.payroll.approve.smallGroupTitle')}>
                        {t('erp.payroll.approve.smallGroup')}
                    </InlineNotice>
                    <Acknowledge id="erp-payroll-ack-small-group" checked={smallGroup} onChange={setSmallGroup} label={t('erp.payroll.approve.ackSmallGroup')} />
                </>
            )}
        </HrDialog>
    );
}

function Acknowledge({ id, checked, onChange, label }: { id: string; checked: boolean; onChange: (on: boolean) => void; label: string }) {
    return (
        <span className="flex items-start gap-tight">
            <Checkbox id={id} checked={checked} onCheckedChange={(on) => onChange(on === true)} />
            <Label htmlFor={id} className="leading-normal">
                {label}
            </Label>
        </span>
    );
}
