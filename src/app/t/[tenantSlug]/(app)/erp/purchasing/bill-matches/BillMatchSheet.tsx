'use client';

/**
 * One bill compared with its order (Inflect Business P25.3d1): each line's
 * quantity ordered, received, billed before and billed now, what the bill
 * asks for it and what the order said, with every difference named and the
 * tolerances it was judged by.
 *
 * A held bill says that it cannot be posted, and why. Accepting it is another
 * person's decision than who compared it; both acts are offered as the
 * server decides them and name the version on screen.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useLocale } from 'next-intl';
import { Check, RefreshCw, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import type { ErpBillMatchDeskView } from '@/app-layer/usecases/erp/purchasing-screens';
import type { Wire } from '@/lib/erp/ledger-ui';
import {
    BILL_MATCH_ACCEPT_CODE_VALUES,
    BILL_MATCH_DISPUTE_CODE_VALUES,
    BILL_MATCH_STATE_VARIANT,
    matchHoldsBill,
    percentText,
    purchaseMoneyText,
    quantityText,
} from '@/lib/erp/purchasing-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { codeOptions } from '../_shared/Picker';
import { ReasonModal, type ReasonAct } from '../_shared/ReasonModal';
import { useMemberName, usePurchasingT } from '../_shared/use-purchasing-ui';

type MatchWire = Wire<ErpBillMatchDeskView>;
type Decision = 'accept' | 'dispute';

export function BillMatchSheet({
    matchId,
    onClose,
    onChanged,
    onRematch,
}: {
    matchId: string;
    onClose: () => void;
    onChanged: () => void;
    /** Compare the same bill with the same order again. */
    onRematch: (start: { billId: string; purchaseOrderId: string }) => void;
}) {
    const t = usePurchasingT();
    const toast = useToast();
    const { data: match, error, mutate } = useTenantSWR<MatchWire>(`/erp/purchasing/bill-matches/${matchId}`);
    const [dialog, setDialog] = useState<Decision | null>(null);

    const title = match ? (match.billNumber ?? t('matches.unnamedBill')) : t('matches.loading');
    const act = (id: Decision, m: MatchWire): ReasonAct => ({
        id: `erp-bill-match-${id}`,
        title: t(`${id}.title`, { bill: m.billNumber ?? t('matches.unnamedBill') }),
        description: t(`${id}.description`),
        reasonLabel: t('field.reason'),
        options:
            id === 'accept'
                ? codeOptions(BILL_MATCH_ACCEPT_CODE_VALUES, (v) => t(`acceptCode.${v}`))
                : codeOptions(BILL_MATCH_DISPUTE_CODE_VALUES, (v) => t(`disputeCode.${v}`)),
        confirmLabel: t(`${id}.confirm`),
        destructive: false,
        path: `/erp/purchasing/bill-matches/${m.id}/decision`,
        body: (reviewCode) => ({ decision: id === 'accept' ? 'ACCEPT' : 'DISPUTE', expectedVersion: m.version, reviewCode }),
    });

    return (
        <Sheet open onOpenChange={(next: boolean) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={match?.supplier?.legalName} />
            <Sheet.Body>
                <div className="space-y-section" id="erp-bill-match-sheet" data-testid="erp-bill-match-sheet">
                    {error && !match && (
                        <InlineNotice variant="error" id="erp-bill-match-error">
                            {t('matches.loadFailed')}
                        </InlineNotice>
                    )}
                    {!match && !error && <p className="text-sm text-content-muted">{t('matches.loading')}</p>}
                    {match && (
                        <>
                            <div className="flex flex-wrap items-center gap-compact">
                                <StatusBadge variant={BILL_MATCH_STATE_VARIANT[match.state]} id="erp-bill-match-state">
                                    {t(`matchState.${match.state}`)}
                                </StatusBadge>
                                {match.can.accept && (
                                    <Button variant="secondary" size="sm" icon={<Check />} onClick={() => setDialog('accept')} id="erp-bill-match-accept">
                                        {t('accept.action')}
                                    </Button>
                                )}
                                {match.can.dispute && (
                                    <Button variant="secondary" size="sm" icon={<X />} onClick={() => setDialog('dispute')} id="erp-bill-match-dispute">
                                        {t('dispute.action')}
                                    </Button>
                                )}
                                {match.can.rematch && (
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        icon={<RefreshCw />}
                                        onClick={() => onRematch({ billId: match.billId, purchaseOrderId: match.purchaseOrderId })}
                                        id="erp-bill-match-again"
                                    >
                                        {t('matches.again')}
                                    </Button>
                                )}
                            </div>
                            <MatchStanding match={match} />
                            <MatchFacts match={match} />
                            <MatchLines match={match} />
                            {(['accept', 'dispute'] as const).map((id) => (
                                <ReasonModal
                                    key={id}
                                    act={act(id, match)}
                                    open={dialog === id}
                                    onClose={() => setDialog(null)}
                                    onDone={() => {
                                        setDialog(null);
                                        void mutate();
                                        onChanged();
                                        toast.success(t(`matches.done.${id}`));
                                    }}
                                    onStale={() => void mutate()}
                                />
                            ))}
                        </>
                    )}
                </div>
            </Sheet.Body>
        </Sheet>
    );
}

/** Whether the bill can be posted, in one sentence, and what has to happen first when it cannot. */
function MatchStanding({ match }: { match: MatchWire }) {
    const t = usePurchasingT();
    if (!match.live) {
        return (
            <InlineNotice variant="info" id="erp-bill-match-replaced">
                {t('matches.replaced')}
            </InlineNotice>
        );
    }
    if (match.posted) {
        return (
            <InlineNotice variant="info" id="erp-bill-match-posted">
                {t('matches.posted')}
            </InlineNotice>
        );
    }
    if (!matchHoldsBill(match)) return null;
    const why = match.outdated ? (match.state === 'ACCEPTED' ? 'heldOutdatedAccepted' : 'heldOutdated') : match.state === 'DISPUTED' ? 'heldDisputed' : 'heldBlocked';
    return (
        <InlineNotice variant="error" title={t('matches.held')} id="erp-bill-match-held">
            {t(`matches.${why}`)}
        </InlineNotice>
    );
}

function MatchFacts({ match }: { match: MatchWire }) {
    const t = usePurchasingT();
    const locale = useLocale();
    const tenantHref = useTenantHref();
    const memberName = useMemberName(t('common.unknownMember'));
    const money = (minor: number | null) => (minor === null ? null : purchaseMoneyText(minor, match.currency, locale));
    const reviewCodes = match.state === 'DISPUTED' ? 'disputeCode' : 'acceptCode';
    const facts: Array<[key: string, label: string, value: string | null]> = [
        ['due', t('matches.due'), match.dueDay && formatDate(match.dueDay)],
        ['differences', t('matches.differences'), match.flags.length > 0 ? match.flags.map((f) => t(`flag.${f}`)).join(', ') : t('matches.agrees')],
        ['net', t('matches.billNet'), money(match.billNetMinor)],
        ['matched', t('matches.matchedNet'), money(match.matchedNetMinor)],
        ['prices', t('matches.prices'), match.pricesShown ? null : t('common.pricesNotShown')],
        [
            'tolerances',
            t('tolerances.judgedBy'),
            t('tolerances.values', {
                quantity: percentText(match.quantityToleranceBp, locale),
                price: percentText(match.priceToleranceBp, locale),
                amount: purchaseMoneyText(match.amountToleranceMinor, match.currency, locale),
            }),
        ],
        ['compared', t('matches.compared'), t('order.byAt', { who: memberName(match.proposedByUserId), when: formatDateTime(match.createdAt) })],
        [
            'reviewed',
            t('matches.reviewed'),
            match.reviewedAt && match.reviewCode
                ? t('order.byAtBecause', {
                      who: memberName(match.reviewedByUserId),
                      when: formatDateTime(match.reviewedAt),
                      reason: t(`${reviewCodes}.${match.reviewCode}`),
                  })
                : null,
        ],
    ];
    return (
        <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm md:grid-cols-[auto_1fr]" id="erp-bill-match-facts">
            <div className="contents">
                <dt className="text-content-muted">{t('field.order')}</dt>
                <dd>
                    <Link href={tenantHref(`/erp/purchasing?order=${match.purchaseOrderId}`)} className="text-content-info hover:underline">
                        {match.orderLabel ?? '—'}
                    </Link>
                </dd>
            </div>
            {facts.map(([key, label, value]) =>
                value ? (
                    <div key={key} className="contents">
                        <dt className="text-content-muted">{label}</dt>
                        <dd data-testid={`erp-bill-match-fact-${key}`}>{value}</dd>
                    </div>
                ) : null,
            )}
        </dl>
    );
}

/** Ordered, received and billed side by side, in the item's own unit; what differs is named on the line. */
function MatchLines({ match }: { match: MatchWire }) {
    const t = usePurchasingT();
    const locale = useLocale();
    const money = (minor: number | null) => (minor === null ? null : purchaseMoneyText(minor, match.currency, locale));
    return (
        <section aria-labelledby="erp-bill-match-lines-title" className="space-y-default">
            <Heading level={3} id="erp-bill-match-lines-title">
                {t('field.lines')}
            </Heading>
            <ol className="space-y-compact" id="erp-bill-match-lines">
                {match.lines.map((l) => {
                    const unit = l.item?.unit.unitCode ?? '';
                    const figures: Array<[key: string, value: string | null, wrong: boolean]> = [
                        ['ordered', t('common.quantity', { quantity: quantityText(l.orderedQuantity, locale), unit }), false],
                        ['received', t('common.quantity', { quantity: quantityText(l.receivedQuantity, locale), unit }), false],
                        ['billedBefore', t('common.quantity', { quantity: quantityText(l.alreadyBilledQuantity, locale), unit }), false],
                        ['billed', t('common.quantity', { quantity: quantityText(l.billedQuantity, locale), unit }), l.flags.includes('QUANTITY')],
                        ['expectedNet', money(l.expectedNetMinor), false],
                        ['billedNet', money(l.billedNetMinor), l.flags.includes('PRICE')],
                    ];
                    return (
                        <ShadedRow as="li" key={l.id} className="space-y-tight text-sm" data-testid="erp-bill-match-line">
                            <div className="flex flex-wrap items-baseline justify-between gap-compact">
                                <span className="min-w-0 break-words text-content-default">
                                    {l.item?.itemLabel ?? '—'}
                                    <span className="block text-xs text-content-muted">
                                        {t('matches.lineBilled', { quantity: quantityText(l.billedQuantityText, locale), unit: l.unitCode })}
                                    </span>
                                </span>
                                {l.flags.length > 0 && (
                                    <StatusBadge variant="error" size="sm">
                                        {l.flags.map((f) => t(`flag.${f}`)).join(', ')}
                                    </StatusBadge>
                                )}
                            </div>
                            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs md:grid-cols-3">
                                {figures.map(([key, value, wrong]) => value !== null && (
                                    <div key={key}>
                                        <dt className="text-content-muted">{t(`matches.figure.${key}`)}</dt>
                                        <dd
                                            className={wrong ? 'font-medium tabular-nums text-content-error' : 'tabular-nums text-content-default'}
                                            data-testid={`erp-bill-match-line-${key}`}
                                        >
                                            {value}
                                        </dd>
                                    </div>
                                ))}
                            </dl>
                        </ShadedRow>
                    );
                })}
            </ol>
        </section>
    );
}
