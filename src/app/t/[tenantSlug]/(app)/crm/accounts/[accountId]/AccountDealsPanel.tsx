'use client';

/**
 * An account's deals on its profile (Inflect Business P04.3): each deal the
 * caller may see, with its stage, amount and expected close, opening on the
 * pipeline board with the deal beside it. A seller adds a deal here for this
 * account; the board then holds it like any other.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useLocale } from 'next-intl';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useCrmHref, useCrmT } from '../../_shared/use-crm-ui';
import { DealFormModal } from '../../deals/DealFormModal';
import { formatDealAmount, STAGE_KIND_VARIANT, type CrmDealRow } from '../../deals/deal-ui';

export function AccountDealsPanel({
    account,
    deals,
    truncated,
    mayCreate,
    mayAssign,
    onChanged,
}: {
    account: { id: string; name: string };
    deals: CrmDealRow[];
    truncated: boolean;
    mayCreate: boolean;
    mayAssign: boolean;
    onChanged: () => void;
}) {
    const t = useCrmT();
    const href = useCrmHref();
    const locale = useLocale();
    const [creating, setCreating] = useState(false);
    const dealHref = (d: { id: string; pipelineId: string }) =>
        href(`crm/deals?pipeline=${encodeURIComponent(d.pipelineId)}&deal=${encodeURIComponent(d.id)}`);

    return (
        <div className="space-y-default" data-testid="crm-account-deals">
            {mayCreate && (
                <div className="flex justify-end">
                    <Button variant="secondary" icon={<Plus />} onClick={() => setCreating(true)} id="crm-account-deal-new">
                        {t('crm.deals.newDeal')}
                    </Button>
                </div>
            )}
            {deals.length === 0 ? (
                <EmptyState title={t('crm.accounts.dealsTitle')} description={t('crm.accounts.dealsDesc')} />
            ) : (
                <ul className="space-y-compact" id="crm-account-deal-list">
                    {deals.map((deal) => (
                        <ShadedRow as="li" key={deal.id} className="flex flex-wrap items-center justify-between gap-compact text-sm">
                            <span className="flex min-w-0 flex-col">
                                <Link href={dealHref(deal)} className="font-medium text-content-default hover:underline" id={`crm-account-deal-${deal.id}`}>
                                    {deal.title}
                                </Link>
                                <span className="text-xs text-content-muted">
                                    {deal.expectedCloseDate
                                        ? t('crm.deals.closesOn', { date: formatDate(deal.expectedCloseDate) })
                                        : t('crm.deals.noDate')}
                                </span>
                            </span>
                            <span className="flex flex-wrap items-center gap-compact">
                                <StatusBadge variant={STAGE_KIND_VARIANT[deal.stageKind]}>{deal.stageName}</StatusBadge>
                                <span className="font-semibold tabular-nums">{formatDealAmount(deal.amount, deal.currency, locale)}</span>
                            </span>
                        </ShadedRow>
                    ))}
                </ul>
            )}
            {truncated && <p className="text-xs text-content-muted">{t('crm.accounts.dealsTruncated')}</p>}
            <DealFormModal
                account={account}
                mayAssign={mayAssign}
                open={creating}
                onClose={() => setCreating(false)}
                onDone={() => {
                    setCreating(false);
                    onChanged();
                }}
            />
        </div>
    );
}
