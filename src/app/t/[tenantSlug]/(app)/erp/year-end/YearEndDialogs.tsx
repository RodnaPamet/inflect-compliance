'use client';

/** Which dialog of the year-end page is open (Inflect Business P35). One at a time, each blank when it opens. */
import { useTranslations } from 'next-intl';
import {
    ACTIVITY_KEEP_REASONS,
    ACTIVITY_RETURN_REASONS,
    activityReportPath,
    yearEndRoot,
    type ActivityHeadWire,
    type InventoryWire,
} from '@/lib/erp/year-end/year-end-ui';
import { ActivityFiguresModal } from './ActivityFiguresModal';
import { ActivityNumberModal } from './ActivityNumberModal';
import { ActivitySheet } from './ActivitySheet';
import { InventoryModal } from './InventoryModal';
import { OwnerDecisionModal } from './OwnerDecisionModal';
import { StepModal, type YearEndStepForm } from './StepModal';
import type { YearEndPageProps } from './YearEndClient';

export type YearEndDialog =
    | { kind: 'inventory' }
    | { kind: 'inventory-step'; step: 'approve' | 'decline'; row: InventoryWire }
    | { kind: 'activity-figures' }
    /** The number of a worksheet, or of a report filed without one. */
    | { kind: 'activity-number'; row: ActivityHeadWire | null }
    | { kind: 'activity-read'; row: ActivityHeadWire }
    | { kind: 'activity-step'; step: ActivityStep; row: ActivityHeadWire }
    | { kind: 'decision' };
export type ActivityStep = 'submit' | 'approve' | 'return' | 'withdraw' | 'withdrawNumber' | 'keep';

export interface DialogProps extends YearEndPageProps {
    onClose: () => void;
    onDone: (message: string) => void;
    onStale: () => void;
    onReread: () => void;
}

export function YearEndDialogs({ dialog, ...props }: DialogProps & { dialog: YearEndDialog }) {
    const t = useTranslations('modules.erp.yearEnd');
    const { bookId } = props;
    switch (dialog.kind) {
        case 'inventory':
            return <InventoryModal {...props} />;
        case 'activity-figures':
            return <ActivityFiguresModal {...props} />;
        case 'activity-number':
            return <ActivityNumberModal {...props} row={dialog.row} />;
        case 'activity-read':
            return <ActivitySheet {...props} row={dialog.row} />;
        case 'decision':
            return <OwnerDecisionModal {...props} />;
        case 'inventory-step': {
            const { step, row } = dialog;
            const form: YearEndStepForm = {
                path: `${yearEndRoot(bookId)}/inventories/${row.id}/decision`,
                body: { expectedVersion: row.version, decision: step === 'approve' ? 'APPROVE' : 'DECLINE' },
                words: `inventory.${step}`,
            };
            return <StepModal {...props} form={form} />;
        }
        case 'activity-step': {
            const { step, row } = dialog;
            const path = activityReportPath(bookId, row.id);
            const at = { expectedVersion: row.version };
            const forms: Record<ActivityStep, YearEndStepForm> = {
                submit: { path: `${path}/submit`, body: at, words: 'activity.submit' },
                approve: { path: `${path}/decision`, body: { ...at, decision: 'APPROVE' }, words: 'activity.approve' },
                return: {
                    path: `${path}/decision`, body: { ...at, decision: 'RETURN' }, words: 'activity.return',
                    reasons: ACTIVITY_RETURN_REASONS.map((c) => ({ value: c, label: t(`closed.${c}`) })),
                },
                withdraw: { path: `${path}/withdraw`, body: { ...at, code: 'PREPARED_IN_ERROR' }, words: 'activity.withdraw', destructive: true },
                withdrawNumber: { path: `${path}/withdraw`, body: { ...at, code: 'RECORDED_IN_ERROR' }, words: 'activity.withdrawNumber', destructive: true },
                keep: { path: `${path}/keep`, body: at, words: 'activity.keep', reasons: ACTIVITY_KEEP_REASONS.map((c) => ({ value: c, label: t(`keep.${c}`) })) },
            };
            return <StepModal {...props} form={forms[step]} />;
        }
    }
}
