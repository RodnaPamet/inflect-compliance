'use client';

/**
 * One item of a valuation, beside it (Infleqt Audit 7c): what it is carried at, how each
 * figure was worked out one step at a time, what to look at too, and what the auditor
 * decides of the difference.
 */
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Sheet } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { TextLink } from '@/components/ui/text-link';
import { Heading } from '@/components/ui/typography';
import type { ResultRow, ResultsPageView, RunDecisionView, RunView } from '@/app-layer/usecases/audit-inventory-runs';
import { withoutSign } from '@/lib/audit-inventory/result-groups';
import type { ValuationOutcome } from '@/lib/audit-inventory/valuation';
import { purchaseSteps, sellingSteps } from '@/lib/audit-inventory/valuation-steps';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';

import { countHref } from '../../counts/_components/count-ui';
import { inventoryHref } from '../../_components/inventory-ui';
import { itemsOfPath, useValuationWords } from '../_components/valuation-ui';
import { DecisionForm } from './DecisionForm';
import { Working } from './Working';
import type { RunAt } from './use-run';

export interface OpenItem {
    outcome: ValuationOutcome;
    rank: number;
}

function Decided({ decision, currency, left }: { decision: RunDecisionView; currency: string | null; /** What of the difference stays an error, for the decision that counts. */ left?: string | null }) {
    const { t, tCount, tData, moment, amount } = useValuationWords();
    const { about, explained, code, note, by, at } = decision;
    return (
        <div className="space-y-1 text-sm">
            <p className="text-content-emphasis">
                {t(`decision.${code}`)}
                {code !== 'ERROR' && `: ${tCount(about === explained ? 'results.explainedAll' : 'results.explainedPart', { quantity: amount(explained, currency), all: amount(about, currency) })}`}
            </p>
            {left && <p className="text-content-emphasis">{tCount('results.leftAsError', { said: amount(left, currency) })}</p>}
            <p className="whitespace-pre-line text-content-default wrap-anywhere">{note}</p>
            <p className="text-xs text-content-muted">{tCount('results.decidedBy', { name: by.name ?? tData('someone'), at: moment(at), difference: amount(about, currency) })}</p>
        </div>
    );
}

/** Quantity by unit cost in the client's own rows against their amount: every number it was worked out from. */
function OwnRows({ row, currency }: { row: ResultRow; currency: string | null }) {
    const { t, number, amount, cents, money, pieces } = useValuationWords();
    if (row.rowsCompared === null || row.rowsMultiplied === null || row.rowsAmount === null || row.multiplied === null) return null;
    const apart = row.rowsApart !== null && row.rowsApart !== withoutSign(row.multiplied) ? row.rowsApart : null;
    const facts = [
        { label: t('item.ownRowsLabel'), value: number(row.rowsCompared) },
        row.rowsUnitCost !== null && row.rowsQuantity !== null
            ? { label: t('item.ownMultiplied'), value: `${pieces(row.rowsQuantity, row.unit)} × ${money(row.rowsUnitCost, null)} = ${money(row.rowsMultiplied, currency)}` }
            : { label: t('item.ownMultipliedSum'), value: money(row.rowsMultiplied, currency) },
        { label: t('item.ownAmount'), value: money(row.rowsAmount, currency) },
        { label: t('item.ownDifference'), value: money(row.multiplied, currency) },
    ];
    return (
        <section className="space-y-tight" aria-labelledby="valuation-item-own-heading" id="valuation-item-own">
            <Heading level={3} id="valuation-item-own-heading">
                {t('item.own')}
            </Heading>
            <p className="text-sm text-content-default">{t('item.ownText')}</p>
            <dl className="grid grid-cols-1 gap-default text-sm wrap-anywhere sm:grid-cols-2">
                {facts.map(({ label, value }) => (
                    <div key={label} className="min-w-0">
                        <dt className="text-xs text-content-muted">{label}</dt>
                        <dd className="tabular-nums text-content-default">{value}</dd>
                    </div>
                ))}
            </dl>
            {apart && <p className="text-sm text-content-default" id="valuation-item-apart">{t('item.ownEven', { amount: cents(row.multiplied, currency), apart: amount(apart, currency) })}</p>}
        </section>
    );
}

/** What it can be sold for, or why that is not known. */
function Selling({ row, run }: { row: ResultRow; run: RunView }) {
    const { t, day, money, pieces } = useValuationWords();
    const { parameters: { selling }, sources, list } = run;
    if (selling === null) return null;
    const file = sources.find(({ role }) => role === 'PRICE' || role === 'SALES')?.currency;
    const steps = row.sellingWhyNot === null && file && list.currency ? sellingSteps(row, selling, { file, list: list.currency }) : null;
    const priced = (price: string | null) => (price === null ? '—' : money(price, file ?? null));
    const usesLater = selling.from === 'PRICE_LIST' && selling.later.used;
    return (
        <section className="space-y-tight" aria-labelledby="valuation-item-selling-heading" id="valuation-item-selling">
            <Heading level={3} id="valuation-item-selling-heading">
                {t('item.selling')}
            </Heading>
            {row.sellingWhyNot !== null && <p className="text-sm text-content-default">{t('item.notTested', { why: t(`why.${row.sellingWhyNot}`) })}</p>}
            {row.quantitySold !== null && row.priceLow !== null && row.priceHigh !== null && (
                <p className="text-sm text-content-default">{t('item.soldFacts', { sold: pieces(row.quantitySold, row.unit), low: priced(row.priceLow), high: priced(row.priceHigh) })}</p>
            )}
            {row.quantityReturned !== null && row.quantityReturned !== '0' && <p className="text-sm text-content-default">{t('item.soldReturned', { returned: pieces(row.quantityReturned, row.unit) })}</p>}
            {row.quantityCancelled !== null && row.quantityCancelled !== '0' && <p className="text-sm text-content-default">{t('item.soldCancelled', { cancelled: pieces(row.quantityCancelled, row.unit) })}</p>}
            {row.priceCorrections !== null && row.priceCorrections !== '0' && (
                <p className="text-sm text-content-default" id="valuation-item-corrections">
                    {t('item.priceCorrections', { amount: priced(row.priceCorrections) })}
                </p>
            )}
            {row.priceOn !== null && <p className="text-sm text-content-muted">{t('item.priceOn', { day: day(row.priceOn) })}</p>}
            {row.laterPrice !== null && row.laterPriceOn !== null && (
                <p className="text-sm text-content-default" id="valuation-item-later">
                    {row.priceInFile === null ? t('item.laterOnly', { day: day(row.laterPriceOn) }) : usesLater ? t('item.laterUsed', { day: day(row.laterPriceOn), before: priced(row.priceInFile) }) : t('item.laterMarked', { day: day(row.laterPriceOn), price: priced(row.laterPriceInFile) })}
                </p>
            )}
            {steps && <Working id="valuation-steps-selling" side="selling" steps={steps} unit={row.unit} />}
        </section>
    );
}

function Purchase({ row, run }: { row: ResultRow; run: RunView }) {
    const { t, day } = useValuationWords();
    const { parameters: { purchases }, sources, list } = run;
    if (purchases === null) return null;
    const file = sources.find(({ role }) => role === 'PURCHASES')?.currency;
    const steps = row.purchaseWhyNot === null && file && list.currency ? purchaseSteps(row, purchases.vatRate, { file, list: list.currency }) : null;
    return (
        <section className="space-y-tight" aria-labelledby="valuation-item-purchase-heading" id="valuation-item-purchase">
            <Heading level={3} id="valuation-item-purchase-heading">
                {t('item.purchase')}
            </Heading>
            {row.purchaseWhyNot !== null && <p className="text-sm text-content-default">{t('item.notCompared', { why: t(`why.${row.purchaseWhyNot}`) })}</p>}
            {row.purchaseOn !== null && <p className="text-sm text-content-muted">{t('item.boughtOn', { day: day(row.purchaseOn) })}</p>}
            {steps && <Working id="valuation-steps-purchase" side="purchase" steps={steps} unit={row.unit} />}
        </section>
    );
}

function Item({ tenantSlug, row, at, onDecided, onTouched }: { tenantSlug: string; row: ResultRow; at: RunAt; onDecided: (row: ResultRow) => void; onTouched: (touched: boolean) => void }) {
    const words = useValuationWords();
    const { t, tCount, amount, money, pieces, day } = words;
    const { run } = at;
    const { list, audit } = run;
    const { currency } = list;
    const [touched, setTouched] = useState(false);
    const [deciding, setDeciding] = useState(false);
    const last = row.decisions.at(-1);
    const earlier = row.decisions.slice(0, -1).reverse();
    /** What was typed stays on the screen whatever a colleague does to the item. */
    const writing = touched || (row.canDecide && (deciding || last === undefined));
    const facts = [
        { label: t('item.quantity'), value: row.quantity === null ? '—' : pieces(row.quantity, row.unit) },
        { label: t('item.value'), value: row.value === null ? '—' : money(row.value, currency) },
        ...(row.valueEach === null ? [] : [{ label: t('item.each'), value: money(row.valueEach, currency) }]),
        ...(row.group === null ? [] : [{ label: t('item.group'), value: row.group }]),
    ];
    const about = row.outcome === 'DOES_NOT_MULTIPLY' ? (row.about?.startsWith('-') ? 'TOO_LOW' : 'TOO_HIGH') : row.outcome;
    return (
        <div className="space-y-section" id="valuation-item">
            <dl className="grid grid-cols-2 gap-default text-sm wrap-anywhere sm:grid-cols-4">
                {facts.map(({ label, value }) => (
                    <div key={label} className="min-w-0">
                        <dt className="text-xs text-content-muted">{label}</dt>
                        <dd className="tabular-nums text-content-default">{value}</dd>
                    </div>
                ))}
            </dl>
            {row.about !== null && (
                <p className="text-content-emphasis" id="valuation-item-said">
                    {t(`item.difference.${about}`, { amount: amount(row.about, currency) })}
                </p>
            )}
            {(row.outcome === 'DOES_NOT_MULTIPLY' || row.signs.includes('ROWS_EVEN_OUT')) && <OwnRows row={row} currency={currency} />}
            {list.rowsRemoved && (
                <p className="text-sm text-content-muted" id="valuation-item-rows-removed">
                    {t('item.rowsRemoved')}
                </p>
            )}
            {!list.deleted && !list.rowsRemoved && (
                <p className="text-sm">
                    <TextLink href={`${inventoryHref(tenantSlug, audit.id, list.datasetId)}&item=${encodeURIComponent(row.code)}`}>{t('item.toRow')}</TextLink>
                </p>
            )}
            <Selling row={row} run={run} />
            <Purchase row={row} run={run} />
            {(row.signs.length > 0 || row.damaged.length > 0) && (
                <section className="space-y-tight" aria-labelledby="valuation-item-signs-heading" id="valuation-item-signs">
                    <Heading level={3} id="valuation-item-signs-heading">
                        {t('item.signs')}
                    </Heading>
                    <ul className="list-disc space-y-1 pl-5 text-sm text-content-default">
                        {row.signs.filter((sign) => sign !== 'DAMAGED_AT_COUNT' || row.damaged.length === 0).map((sign) => (
                            <li key={sign}>{t(`sign.${sign}`)}</li>
                        ))}
                        {row.damaged.map(({ count, damaged, counted, unit }) => (
                            <li key={count.id}>
                                {t('item.damaged', { damaged: pieces(damaged, unit), counted: pieces(counted, unit), day: day(count.countedOn) })}{' '}
                                <TextLink href={countHref(tenantSlug, count.id, 'results')}>{tCount('name', { number: count.number, label: count.label })}</TextLink>
                            </li>
                        ))}
                    </ul>
                </section>
            )}
            {row.about !== null && (last !== undefined || writing) && (
                <section className="space-y-default" aria-labelledby="valuation-item-decide-heading">
                    <Heading level={3} id="valuation-item-decide-heading">
                        {t('item.decide')}
                    </Heading>
                    {last && (
                        <ShadedRow id="valuation-item-decision">
                            <Decided decision={last} currency={currency} left={last.code === 'ERROR' || row.left === null || withoutSign(row.left) === '0' ? null : row.left} />
                        </ShadedRow>
                    )}
                    {writing ? (
                        <DecisionForm
                            row={row}
                            at={at}
                            onTouched={(next) => {
                                setTouched(next);
                                onTouched(next);
                            }}
                            onDecided={(next) => {
                                setDeciding(false);
                                onDecided(next);
                            }}
                        />
                    ) : (
                        row.canDecide && (
                            <Button variant="secondary" size="sm" onClick={() => setDeciding(true)} id="valuation-decide-again">
                                {tCount('results.decideAgain')}
                            </Button>
                        )
                    )}
                    {earlier.length > 0 && (
                        <div className="space-y-tight" id="valuation-item-earlier">
                            <Heading level={3} className="text-sm">
                                {tCount('results.earlierDecisions')}
                            </Heading>
                            <ul className="space-y-tight">
                                {earlier.map((decision) => (
                                    <ShadedRow as="li" key={decision.ordinal}>
                                        <Decided decision={decision} currency={currency} />
                                    </ShadedRow>
                                ))}
                            </ul>
                        </div>
                    )}
                </section>
            )}
        </div>
    );
}

export function ItemSheet({ tenantSlug, open, listed, at, onDecided, onClose }: { tenantSlug: string; open: OpenItem; /** The row, when the list beside it has it already. */ listed: ResultRow | undefined; at: RunAt; onDecided: (row: ResultRow) => void; onClose: () => void }) {
    const { t, tCount } = useValuationWords();
    const [touched, setTouched] = useState(false);
    const [leaving, setLeaving] = useState(false);
    // The page of the results that begins with this item, for one opened from a link or from a page not read yet.
    const own = useTenantSWR<ResultsPageView>(listed ? null : itemsOfPath(at.run.id, open.outcome, 'ALL', String(open.rank - 1)), { keepPreviousData: false });
    const row = listed ?? own.data?.rows.find(({ rank }) => rank === open.rank);
    const gone = !row && (own.error !== undefined || own.data !== undefined);
    const name = row ? (row.name ?? row.code) : t(`outcome.${open.outcome}`);
    // A colleague's decision was found: the page is read again, and so is this one.
    const around = {
        ...at,
        readAgain: () => {
            at.readAgain();
            if (!listed) void own.mutate();
        },
    };
    return (
        <Sheet open onOpenChange={(next) => !next && (touched ? setLeaving(true) : onClose())} size="lg" title={name}>
            <Sheet.Header title={name} description={row?.name ? row.code : undefined} />
            <Sheet.Body tabIndex={0} role="region" aria-label={name}>
                {!row && !gone && <Skeleton className="h-48" />}
                {gone && (
                    <InlineNotice variant="error" id="valuation-item-gone">
                        {t('item.gone')}
                    </InlineNotice>
                )}
                {row && (
                    <Item
                        tenantSlug={tenantSlug}
                        row={row}
                        at={around}
                        onTouched={setTouched}
                        onDecided={(next) => {
                            void own.mutate((page) => page && { ...page, rows: page.rows.map((one) => (one.rank === next.rank ? next : one)) }, { revalidate: false });
                            onDecided(next);
                        }}
                    />
                )}
                <ConfirmDialog
                    showModal={leaving}
                    setShowModal={setLeaving}
                    tone="danger"
                    title={tCount('results.leaveTitle')}
                    description={tCount('results.leaveText')}
                    confirmLabel={t('item.leaveConfirm')}
                    cancelLabel={tCount('results.leaveCancel')}
                    onConfirm={async () => onClose()}
                />
            </Sheet.Body>
        </Sheet>
    );
}
