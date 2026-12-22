'use client';

/**
 * One reorder suggestion beside the list (Inflect Business P25.3d1): the
 * figures it was made from next to what the stock says now, so the person
 * sees why it was made and whether it still holds. An order is offered only
 * while the item is still low; ordering reads the stock once more.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useLocale } from 'next-intl';
import { ShoppingCart, X } from 'lucide-react';
import { useToast } from '@/components/ui/hooks';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import type { getErpReorderProposal } from '@/app-layer/usecases/erp/reorder-proposals';
import type { Wire } from '@/lib/erp/ledger-ui';
import { quantityText, REORDER_PROPOSAL_STATUS_VARIANT } from '@/lib/erp/purchasing-ui';
import { ERP_REORDER_DISMISS_CODES } from '@/lib/erp/reorder';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { codeOptions } from '../_shared/Picker';
import { ReasonModal } from '../_shared/ReasonModal';
import { useMemberName, usePurchasingT } from '../_shared/use-purchasing-ui';
import { OrderProposalModal } from './OrderProposalModal';

type ProposalWire = Wire<Awaited<ReturnType<typeof getErpReorderProposal>>>;

export function ReorderProposalSheet({
    proposalId,
    mayDecide,
    onClose,
    onChanged,
}: {
    proposalId: string;
    /** Whether the reader may buy. */
    mayDecide: boolean;
    onClose: () => void;
    onChanged: () => void;
}) {
    const t = usePurchasingT();
    const locale = useLocale();
    const toast = useToast();
    const tenantHref = useTenantHref();
    const memberName = useMemberName(t('common.unknownMember'));
    const { data: proposal, error, mutate } = useTenantSWR<ProposalWire>(`/erp/purchasing/reorder-proposals/${proposalId}`);
    const [dialog, setDialog] = useState<'order' | 'dismiss' | null>(null);
    const close = () => setDialog(null);
    const reread = () => void mutate();
    const done = (what: 'order' | 'dismiss') => () => {
        close();
        reread();
        onChanged();
        toast.success(t(`proposals.done.${what}`));
    };

    const title = proposal ? t('proposals.sheetTitle', { proposal: proposal.proposalLabel }) : t('proposals.loading');
    const open = proposal?.status === 'OPEN';
    const current = proposal?.current ?? null;
    const figure = (quantity: string) => t('common.quantity', { quantity: quantityText(quantity, locale), unit: proposal?.item.unit.unitCode ?? '' });
    const figures = proposal
        ? ([
              ['available', proposal.availableQuantity, current?.available],
              ['inbound', proposal.inboundQuantity, current?.inbound],
              ['reorderPoint', proposal.reorderPoint, current?.reorderPoint],
              ['suggestedBase', proposal.suggestedQuantity, current?.suggestedQuantity],
          ] as const)
        : [];

    return (
        <Sheet open onOpenChange={(next: boolean) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={proposal?.item.itemLabel} />
            <Sheet.Body>
                <div className="space-y-section" id="erp-reorder-sheet" data-testid="erp-reorder-sheet">
                    {error && !proposal && (
                        <InlineNotice variant="error" id="erp-reorder-sheet-error">
                            {t('proposals.loadFailed')}
                        </InlineNotice>
                    )}
                    {!proposal && !error && <p className="text-sm text-content-muted">{t('proposals.loading')}</p>}
                    {proposal && (
                        <>
                            <div className="flex flex-wrap items-center gap-compact">
                                <StatusBadge variant={REORDER_PROPOSAL_STATUS_VARIANT[proposal.status]} id="erp-reorder-sheet-status">
                                    {t(`proposalStatus.${proposal.status}`)}
                                </StatusBadge>
                                {open && mayDecide && current?.needed && (
                                    <Button variant="secondary" size="sm" icon={<ShoppingCart />} onClick={() => setDialog('order')} id="erp-reorder-order">
                                        {t('proposalOrder.action')}
                                    </Button>
                                )}
                                {open && mayDecide && (
                                    <Button variant="secondary" size="sm" icon={<X />} onClick={() => setDialog('dismiss')} id="erp-reorder-dismiss">
                                        {t('dismiss.action')}
                                    </Button>
                                )}
                                {proposal.purchaseOrderId && (
                                    <Link
                                        href={tenantHref(`/erp/purchasing?order=${proposal.purchaseOrderId}`)}
                                        className="text-sm font-medium text-content-info hover:underline"
                                        id="erp-reorder-open-order"
                                    >
                                        {t('proposals.openOrder')}
                                    </Link>
                                )}
                            </div>
                            {open && !current && (
                                <InlineNotice variant="warning" id="erp-reorder-no-current">
                                    {t('proposals.notComparable')}
                                </InlineNotice>
                            )}
                            {open && current && !current.needed && (
                                <InlineNotice variant="info" id="erp-reorder-need-gone">
                                    {t('proposals.needGone')}
                                </InlineNotice>
                            )}

                            <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm md:grid-cols-[auto_1fr]">
                                <dt className="text-content-muted">{t('field.item')}</dt>
                                <dd>
                                    {proposal.item.sku} · {proposal.item.itemLabel}
                                </dd>
                                <dt className="text-content-muted">{t('field.warehouse')}</dt>
                                <dd>{proposal.warehouse.warehouseLabel}</dd>
                                <dt className="text-content-muted">{t('field.supplier')}</dt>
                                <dd>{proposal.supplier.legalName}</dd>
                                <dt className="text-content-muted">{t('proposals.suggested')}</dt>
                                <dd className="font-semibold tabular-nums" id="erp-reorder-suggested">
                                    {t('common.quantity', { quantity: quantityText(proposal.orderQuantityText, locale), unit: proposal.orderUnitCode })}
                                </dd>
                                <dt className="text-content-muted">{t('proposals.askedBy')}</dt>
                                <dd>{t('order.byAt', { who: memberName(proposal.requestedByUserId), when: formatDateTime(proposal.figuresAt) })}</dd>
                                {proposal.decidedAt && (
                                    <>
                                        <dt className="text-content-muted">{t(proposal.status === 'ORDERED' ? 'proposals.orderedBy' : 'proposals.dismissedBy')}</dt>
                                        <dd>
                                            {t('order.byAt', { who: memberName(proposal.decidedByUserId), when: formatDateTime(proposal.decidedAt) })}
                                            {proposal.dismissCode ? ` · ${t(`dismissCode.${proposal.dismissCode}`)}` : ''}
                                        </dd>
                                    </>
                                )}
                            </dl>

                            <section aria-labelledby="erp-reorder-figures-title" className="space-y-default">
                                <Heading level={3} id="erp-reorder-figures-title">
                                    {t('proposals.why')}
                                </Heading>
                                <dl className="space-y-compact text-sm" id="erp-reorder-figures">
                                    {figures.map(([key, then, now]) => (
                                        <div key={key} className="grid grid-cols-2 gap-x-4 gap-y-1 border-b border-border-subtle pb-2 md:grid-cols-3">
                                            <dt className="col-span-2 text-content-muted md:col-span-1">{t(`proposals.figure.${key}`)}</dt>
                                            <dd className="tabular-nums text-content-default">
                                                <span className="block text-xs text-content-muted">{t('proposals.then')}</span>
                                                {figure(then)}
                                            </dd>
                                            {current && (
                                                <dd className="tabular-nums text-content-default" data-testid={`erp-reorder-now-${key}`}>
                                                    <span className="block text-xs text-content-muted">{t('proposals.now')}</span>
                                                    {now ? figure(now) : t('proposals.nothingNow')}
                                                </dd>
                                            )}
                                        </div>
                                    ))}
                                </dl>
                            </section>

                            <OrderProposalModal proposal={proposal} open={dialog === 'order'} onClose={close} onDone={done('order')} onStale={reread} />
                            <ReasonModal
                                act={{
                                    id: 'erp-reorder-dismiss',
                                    title: t('dismiss.title', { proposal: proposal.proposalLabel }),
                                    description: t('dismiss.description'),
                                    reasonLabel: t('field.reason'),
                                    options: codeOptions(ERP_REORDER_DISMISS_CODES, (v) => t(`dismissCode.${v}`)),
                                    confirmLabel: t('dismiss.confirm'),
                                    destructive: false,
                                    path: `/erp/purchasing/reorder-proposals/${proposal.id}/dismiss`,
                                    body: (dismissCode) => ({ expectedVersion: proposal.version, dismissCode }),
                                }}
                                open={dialog === 'dismiss'}
                                onClose={close}
                                onDone={done('dismiss')}
                                onStale={reread}
                            />
                        </>
                    )}
                </div>
            </Sheet.Body>
        </Sheet>
    );
}
