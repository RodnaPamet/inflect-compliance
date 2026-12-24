'use client';

/** One policy (Inflect Business P26): what it says, who prepared and decided it, and the decision while it waits for one. */
import { useState } from 'react';
import { formatDate } from '@inflect/ui/lib/format-date';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { StatusBadge } from '@/components/ui/status-badge';
import { COST_CLOSED_CODES, COST_DECISION_STATUSES, costDecisionVariant, costPolicyPath, knownCode, POLICY_ACCOUNTS, type CostPolicyRow, type StockValueViewer } from '@/lib/erp/costing/value-ui';
import { Facts, RecordSheet } from '../_shared/RecordSheet';
import { useErpT } from '../_shared/use-erp-ui';
import { ApproveModal } from './ApproveModal';
import { RejectModal } from './RejectModal';
import { useValuePeople } from './use-value-lists';

export function PolicySheet({ policy: p, goods, viewer, canReject, onClose, onChanged }: {
    policy: CostPolicyRow;
    /** The goods it is for, by name. */
    goods: string;
    viewer: StockValueViewer;
    canReject: boolean;
    onClose: () => void;
    onChanged: () => void;
}) {
    const t = useErpT();
    const toast = useToast();
    const nameOf = useValuePeople(viewer.userId);
    const [deciding, setDeciding] = useState<'approve' | 'reject' | null>(null);
    const waits = p.policyStatus === 'PREPARED';
    const own = p.preparedByUserId === viewer.userId;
    const mayApprove = p.can.decide && (!own || viewer.onePersonAllowed);
    const name = t('erp.stockValue.setup.policy.name', { number: p.revision });
    const again = () => {
        setDeciding(null);
        onChanged();
    };
    const decision = {
        path: costPolicyPath(p.id),
        record: p,
        onClose: () => setDeciding(null),
        onStale: () => {
            toast.error(t('erp.stockValue.stale'));
            again();
        },
        onDone: () => {
            toast.success(t(deciding === 'approve' ? 'erp.stockValue.setup.policy.approved' : 'erp.stockValue.setup.policy.rejected', { number: p.revision }));
            again();
        },
    };
    return (
        <>
            <RecordSheet id="erp-cost-policy-sheet" title={name} description={goods} failed={false} ready onClose={onClose}>
                <Facts
                    id="erp-cost-policy-facts"
                    rows={[
                        [t('erp.stockValue.col.status'), <StatusBadge key="s" variant={costDecisionVariant(p.policyStatus)}>{t(`erp.stockValue.decision.${knownCode(COST_DECISION_STATUSES, p.policyStatus)}`)}</StatusBadge>],
                        [t('erp.stockValue.setup.policy.from'), formatDate(p.effectiveFrom)],
                        [t('erp.stockValue.col.method'), t(`erp.stockValue.method.${p.costMethod}`)],
                        ...POLICY_ACCOUNTS.map((k) => [t(`erp.stockValue.account.${k}`), p[k]] as const),
                        [t('erp.stockValue.changes.preparedBy'), `${nameOf(p.preparedByUserId)} · ${formatDate(p.createdAt)}`],
                        ...(p.decidedAt ? ([[t('erp.stockValue.changes.decidedBy'), `${nameOf(p.decidedByUserId)} · ${formatDate(p.decidedAt)}`]] as const) : []),
                        ...(p.closedCode ? ([[t('erp.stockValue.rejecting.why'), t(`erp.stockValue.closed.${knownCode(COST_CLOSED_CODES, p.closedCode)}`)]] as const) : []),
                    ]}
                />
                {p.approvedAlone && <p className="text-sm text-content-muted">{t('erp.stockValue.approvedAlone')}</p>}
                {p.can.decide && !mayApprove && <p className="text-sm text-content-muted" id="erp-cost-policy-own">{t('erp.stockValue.otherApproves')}</p>}
                {waits && (mayApprove || canReject) && (
                    <div className="flex flex-wrap items-center gap-compact">
                        {mayApprove && <Button variant="primary" onClick={() => setDeciding('approve')} id="erp-cost-policy-approve">{t('erp.stockValue.approve')}</Button>}
                        {canReject && <Button variant="destructive" onClick={() => setDeciding('reject')} id="erp-cost-policy-reject">{t('erp.stockValue.reject')}</Button>}
                    </div>
                )}
            </RecordSheet>
            {deciding === 'approve' && (
                <ApproveModal id="erp-cost-policy-approving" title={t('erp.stockValue.setup.policy.approveTitle', { number: p.revision })} description={t('erp.stockValue.setup.policy.approveDescription')} {...decision}>
                    <p className="text-sm text-content-default">{t('erp.stockValue.setup.policy.approveWhat', { goods, method: t(`erp.stockValue.method.${p.costMethod}`), day: formatDate(p.effectiveFrom) })}</p>
                    {own && <p className="text-sm text-content-muted">{t('erp.stockValue.approveAlone')}</p>}
                </ApproveModal>
            )}
            {deciding === 'reject' && <RejectModal id="erp-cost-policy-rejecting" what="policy" title={t('erp.stockValue.setup.policy.rejectTitle', { number: p.revision })} {...decision} />}
        </>
    );
}
