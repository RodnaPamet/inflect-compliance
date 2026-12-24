'use client';

/**
 * One proposal of the year, a reporting profile or prior-year figures
 * (Inflect Business P18.3): its state, why it was closed, what it says, and
 * the two decisions an approver may take on it. Whether the person who
 * proposed it may approve it too is the book's own setting.
 */
import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useTenantContext } from '@/lib/tenant-context-provider';
import {
    STATEMENT_CLOSED_CODES,
    STATEMENT_PROPOSAL_VARIANT,
    STATEMENT_REJECT_CODES,
    statementCodeKey,
    statementStatusVariant,
    statementStatusKey,
} from '@/lib/erp/statements/statements-ui';
import { Section } from './fields';
import type { StatementStep } from './StepModal';

interface Proposal {
    id: string;
    revision: number;
    status: string;
    closedCode: string | null;
    version: number;
    createdAt: string;
    decidedAt: string | null;
    preparedByUserId: string;
    /** The person who proposed it approved it too. */
    approvedAlone: boolean;
    canDecide: boolean;
}

export function ProposalCard({
    kind,
    title,
    proposal,
    onePersonAllowed,
    decisionPath,
    onDecide,
    children,
}: {
    kind: 'profile' | 'prior';
    title: string;
    proposal: Proposal;
    onePersonAllowed: boolean;
    decisionPath: string;
    onDecide: (step: StatementStep) => void;
    children: ReactNode;
}) {
    const t = useTranslations('modules.erp.financialStatements');
    const { userId } = useTenantContext();
    const decide = (decision: 'APPROVE' | 'REJECT') => () =>
        onDecide({
            id: `erp-statements-${kind}-${decision.toLowerCase()}`,
            path: decisionPath,
            title: t(decision === 'APPROVE' ? `${kind}.approveTitle` : `${kind}.rejectTitle`),
            description: t(decision === 'APPROVE' ? `${kind}.approveDesc` : `${kind}.rejectDesc`),
            confirmLabel: t(decision === 'APPROVE' ? `${kind}.approve` : `${kind}.reject`),
            destructive: decision === 'REJECT',
            alone: decision === 'APPROVE' && proposal.preparedByUserId === userId,
            body: { expectedVersion: proposal.version, decision },
            reasons: decision === 'REJECT' ? STATEMENT_REJECT_CODES.map((value) => ({ value, label: t(`closed.${value}`) })) : undefined,
            done: t(decision === 'APPROVE' ? `${kind}.approved` : `${kind}.rejected`),
        });
    return (
        <Section
            id={`erp-statements-${kind}-${proposal.id}`}
            title={title}
            description={t('proposal.when', { revision: proposal.revision, day: formatDate(proposal.createdAt) })}
            action={
                proposal.canDecide ? (
                    <div className="flex flex-wrap gap-compact">
                        <Button variant="secondary" onClick={decide('REJECT')} id={`erp-statements-${kind}-reject-open`}>
                            {t('reject')}
                        </Button>
                        <Button variant="secondary" onClick={decide('APPROVE')} id={`erp-statements-${kind}-approve-open`}>
                            {t('approve')}
                        </Button>
                    </div>
                ) : undefined
            }
        >
            <p className="flex flex-wrap items-center gap-compact text-sm text-content-muted">
                <StatusBadge variant={statementStatusVariant(STATEMENT_PROPOSAL_VARIANT, proposal.status)}>{t(`proposalStatus.${statementStatusKey(STATEMENT_PROPOSAL_VARIANT, proposal.status)}`)}</StatusBadge>
                {proposal.closedCode && <span>{t(`closed.${statementCodeKey(STATEMENT_CLOSED_CODES, proposal.closedCode)}`)}</span>}
                {proposal.decidedAt && <span>{t('proposal.decided', { day: formatDate(proposal.decidedAt) })}</span>}
                {proposal.approvedAlone && <StatusBadge variant="warning">{t('approvedAlone')}</StatusBadge>}
                {proposal.status === 'PROPOSED' && !proposal.canDecide && <span>{t(onePersonAllowed ? 'proposal.waits' : 'proposal.needsAnother')}</span>}
            </p>
            {children}
        </Section>
    );
}
