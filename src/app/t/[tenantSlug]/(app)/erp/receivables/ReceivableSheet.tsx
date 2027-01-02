'use client';

/**
 * One overdue document (Inflect Business P31): what is owed, whether the
 * customer disputes it, how the interest was worked out and every reminder
 * about it. It is always as of today.
 */
import { useState } from 'react';
import { formatDate } from '@inflect/ui/lib/format-date';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { receivablePath, REMINDER_STATUS_VARIANT, type ReceivableDetailWire } from '@/lib/erp/collection-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { Facts, RecordSheet, SheetSection } from '../_shared/RecordSheet';
import { useClosePeople } from '../close/use-people';
import { InterestBreakdown } from './InterestBreakdown';
import { RaiseDisputeModal } from './RaiseDisputeModal';
import { RecordRateModal } from './RecordRateModal';
import { ResolveDisputeModal } from './ResolveDisputeModal';
import { StatementModal } from './StatementModal';
import { useReceivableWords } from './use-receivable-words';

interface Props {
    openItemId: string;
    today: string;
    userId: string;
    canRecordRate: boolean;
    /** An archived book is read, never changed. */
    archived: boolean;
    onClose: () => void;
    onChanged: () => void;
}

export function ReceivableSheet({ openItemId, today, userId, canRecordRate, archived, onClose, onChanged }: Props) {
    const { t, amount } = useReceivableWords();
    const nameOf = useClosePeople(userId);
    const { data: item, error, mutate } = useTenantSWR<ReceivableDetailWire>(receivablePath(openItemId));
    const [open, setOpen] = useState<'raise' | 'resolve' | 'statement' | null>(null);
    const [rateFor, setRateFor] = useState<string | null>(null);
    const changed = () => {
        setOpen(null);
        setRateFor(null);
        void mutate();
        onChanged();
    };
    const mayDispute = Boolean(item?.can.dispute) && !archived;

    return (
        <>
            <RecordSheet
                id="erp-receivable-sheet"
                title={item ? (item.documentRef ?? t('erp.receivables.withoutReference')) : t('erp.receivables.col.document')}
                description={item?.customer?.name}
                failed={Boolean(error)}
                ready={Boolean(item)}
                onClose={onClose}
            >
                {item && (
                    <>
                        <Facts
                            id="erp-receivable-facts"
                            rows={[
                                [t('erp.receivables.fact.entryDay'), formatDate(item.entryDay)],
                                [t('erp.receivables.fact.dueDay'), item.dueDay === null ? null : formatDate(item.dueDay)],
                                [t('erp.receivables.fact.late'), t('erp.receivables.daysLate', { count: item.daysLate })],
                                [t('erp.receivables.fact.amount'), amount(item.amount, item.currency)],
                                ...(item.original ? [[t('erp.receivables.fact.original'), amount(item.original.amount, item.original.currency)] as const] : []),
                                [t('erp.receivables.fact.owed'), <strong key="owed">{amount(item.owed, item.currency)}</strong>],
                            ]}
                        />
                        {item.customer && (
                            <Button variant="secondary" size="sm" id="erp-receivable-statement" onClick={() => setOpen('statement')}>
                                {t('erp.receivables.statement.title')}
                            </Button>
                        )}
                        <SheetSection
                            id="erp-receivable-dispute"
                            title={t('erp.receivables.dispute.title')}
                            actions={
                                mayDispute ? (
                                    <Button variant="secondary" size="sm" id={item.dispute ? 'erp-receivable-resolve' : 'erp-receivable-raise'} onClick={() => setOpen(item.dispute ? 'resolve' : 'raise')}>
                                        {t(item.dispute ? 'erp.receivables.dispute.resolve' : 'erp.receivables.dispute.raise')}
                                    </Button>
                                ) : undefined
                            }
                        >
                            {item.dispute ? (
                                <InlineNotice variant="warning" id="erp-receivable-disputed">
                                    {t('erp.receivables.dispute.open', {
                                        amount: amount(item.dispute.amount, item.currency),
                                        reason: t(`erp.receivables.dispute.code.${item.dispute.code}`),
                                        day: formatDate(item.dispute.raisedAt),
                                    })}
                                </InlineNotice>
                            ) : (
                                <p className="text-sm text-content-muted">{t('erp.receivables.dispute.none')}</p>
                            )}
                        </SheetSection>
                        <InterestBreakdown item={item} onRecordRate={canRecordRate ? setRateFor : null} />
                        <SheetSection id="erp-receivable-reminders" title={t('erp.receivables.reminders.title')} hint={t('erp.receivables.reminders.hint')}>
                            {item.reminders.length === 0 ? (
                                <p className="text-sm text-content-muted">{t('erp.receivables.reminders.none')}</p>
                            ) : (
                                <ul className="space-y-tight">
                                    {item.reminders.map((r) => (
                                        <ShadedRow as="li" key={r.id} className="space-y-tight text-sm">
                                            <p className="flex flex-wrap items-center justify-between gap-compact">
                                                <span className="font-medium text-content-emphasis">{t(`erp.receivables.stage.${r.stage}`)}</span>
                                                <StatusBadge variant={REMINDER_STATUS_VARIANT[r.status] ?? 'neutral'}>{t(`erp.receivables.reminderStatus.${r.status}`)}</StatusBadge>
                                            </p>
                                            <p className="text-content-muted">
                                                {t('erp.receivables.reminders.line', { day: formatDate(r.at), amount: amount(r.amount, r.currency) })}
                                                {r.interest !== null && ` ${t('erp.receivables.reminders.charges', { interest: amount(r.interest, 'EUR'), cost: amount(r.cost ?? '0', 'EUR') })}`}
                                            </p>
                                            <p className="text-content-muted">
                                                {r.reviewedByUserId === null ? t('erp.receivables.reminders.notRead') : t('erp.receivables.reminders.readBy', { person: nameOf(r.reviewedByUserId, 'by') })}
                                                {r.withdrawnReason && ` ${t(`erp.receivables.withdrawn.${r.withdrawnReason}`)}`}
                                            </p>
                                        </ShadedRow>
                                    ))}
                                </ul>
                            )}
                        </SheetSection>
                    </>
                )}
            </RecordSheet>
            {item && open === 'raise' && <RaiseDisputeModal item={item} onClose={() => setOpen(null)} onDone={changed} />}
            {item?.dispute && open === 'resolve' && <ResolveDisputeModal dispute={item.dispute} onClose={() => setOpen(null)} onStale={() => void mutate()} onDone={changed} />}
            {item?.customer && open === 'statement' && <StatementModal bookId={item.bookId} customer={item.customer} today={today} onClose={() => setOpen(null)} />}
            {rateFor && <RecordRateModal fromDay={rateFor} onClose={() => setRateFor(null)} onDone={changed} />}
        </>
    );
}
