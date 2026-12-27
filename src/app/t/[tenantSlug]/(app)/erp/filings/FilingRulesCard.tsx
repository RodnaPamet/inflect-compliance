'use client';

/**
 * The rules one filing is worked out by in a year (Inflect Business P19), and
 * what an accountant said about them. Until the newest opinion approves these
 * exact rules, no packet of the year is sent forward.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusBadge } from '@/components/ui/status-badge';
import type { ErpPacketService } from '@/lib/erp/filing/contract';
import { filingRulesPath, type FilingRulesWire } from '@/lib/erp/filing/filing-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { formatDate } from '@inflect/ui/lib/format-date';
import { FilingRulesModal } from './FilingRulesModal';
import { SetupSection } from './SetupSection';
import { filingReadReason, useFilingRefusal } from './use-filing-send';

export function FilingRulesCard({ bookId, service, year, archived }: { bookId: string; service: ErpPacketService; year: string; archived: boolean }) {
    const t = useTranslations('modules');
    const toast = useToast();
    const refusal = useFilingRefusal();
    const read = useTenantSWR<FilingRulesWire>(filingRulesPath(bookId, service, year));
    const [reviewing, setReviewing] = useState(false);
    const rules = read.data ?? null;
    const reason = filingReadReason(read.error);
    const none = reason === 'ERP_FILING_NO_RULES' || reason === 'ERP_TAX_NO_RULES';
    const close = (ok: boolean, message: string) => {
        setReviewing(false);
        if (ok) toast.success(message);
        else toast.error(message);
        void read.mutate();
    };
    return (
        <SetupSection
            id={`erp-filings-rules-${service}`}
            title={t('erp.filings.rules.name', { service: t(`erp.filings.service.${service}`), year })}
            description={t(`erp.filings.rules.what.${service}`)}
            action={
                rules?.can.review && !archived ? (
                    <Button variant="secondary" onClick={() => setReviewing(true)} id={`erp-filings-rules-review-${service}`}>
                        {t('erp.filings.rules.review')}
                    </Button>
                ) : undefined
            }
        >
            {!read.error && !rules && <Skeleton className="h-12 w-full" />}
            {read.error && !rules && <InlineNotice variant={none ? 'info' : 'error'}>{none ? t('erp.filings.rules.noneForYear', { year }) : reason ? refusal(reason) : t('erp.filings.loadFailed')}</InlineNotice>}
            {rules && (
                <>
                    {!rules.approved && <InlineNotice variant="warning">{t('erp.filings.rules.notApproved')}</InlineNotice>}
                    <p className="text-sm text-content-default">{t('erp.filings.rules.version', { version: rules.version })}</p>
                    {rules.reviews.length === 0 ? (
                        <InlineEmptyState title={t('erp.filings.rules.noReviews')} />
                    ) : (
                        <ul className="space-y-compact text-sm">
                            {rules.reviews.map((review) => (
                                <li key={review.id} className="flex flex-wrap items-center gap-compact">
                                    <StatusBadge variant={review.reviewOutcome === 'APPROVED' ? 'success' : 'error'}>{t(`erp.tax.reviewOutcome.${review.reviewOutcome}`)}</StatusBadge>
                                    <span className="text-content-default">{review.opinionRef}</span>
                                    <span className="text-content-muted">{formatDate(review.createdAt)}</span>
                                    {review.rulesetHash !== rules.hash && <span className="text-content-muted">{t('erp.filings.rules.otherRules')}</span>}
                                </li>
                            ))}
                        </ul>
                    )}
                </>
            )}
            {reviewing && rules && (
                <FilingRulesModal
                    rules={rules}
                    onClose={() => setReviewing(false)}
                    onDone={() => close(true, t('erp.filings.rules.saved'))}
                    onChanged={() => close(false, t('erp.filings.refusal.ERP_TAX_RULES_CHANGED'))}
                />
            )}
        </SetupSection>
    );
}
