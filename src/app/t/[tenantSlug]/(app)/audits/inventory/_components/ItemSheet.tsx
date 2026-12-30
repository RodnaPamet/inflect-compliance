'use client';

/**
 * One item of the stock list, beside the list (Infleqt Audit 7a): its figures, its
 * rows in the client's file with their places, what the audit's test counts and
 * valuations found of it, and what its other data says of the same code. Two files agree on an item only where its code is written
 * the same in both, so one that is not found is said to be not found by its code.
 */
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Sheet } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { TextLink } from '@/components/ui/text-link';
import { Heading } from '@/components/ui/typography';
import type { InventoryItemView } from '@/app-layer/usecases/audit-inventory';
import type { DatasetColumn } from '@/lib/audit-datasets/kinds';
import { REGISTER_ITEM_LINES, whyNoUnitCost } from '@/lib/audit-inventory/register';
import { wayOf, withoutSign } from '@/lib/audit-inventory/result-groups';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';

import { useDatasetCell } from '../../datasets/_components/dataset-cell';
import { datasetHref } from '../../datasets/_components/dataset-ui';
import { countHref, useCountWords } from '../counts/_components/count-ui';
import { ItemValuations } from '../valuation/_components/ItemValuations';
import { itemPath, useInventoryWords, type InventoryWords } from './inventory-ui';

type Item = InventoryItemView['item'];
type Elsewhere = InventoryItemView['elsewhere'][number];
type CountedLine = InventoryItemView['counts'][number]['lines'][number];

export function quantityText({ t, decimal }: Pick<InventoryWords, 't' | 'decimal'>, { quantity, unit, severalUnits }: Pick<Item, 'quantity' | 'unit' | 'severalUnits'>): string {
    if (severalUnits) return t('item.severalUnits');
    return quantity.value === null ? '—' : `${decimal(quantity.value)}${unit ? ` ${unit}` : ''}`;
}

/** The columns of a row that are already said of the item as a whole. */
const SAID_ABOVE: readonly DatasetColumn[] = ['itemCode', 'itemName', 'productGroup'];

export function ItemSheet({ tenantSlug, datasetId, code, onClose }: { tenantSlug: string; datasetId: string; code: string; onClose: () => void }) {
    const words = useInventoryWords();
    const tCount = useCountWords();
    const { t, tData, money, number, day, field, kind } = words;
    const cellText = useDatasetCell();
    const { data, error } = useTenantSWR<InventoryItemView>(itemPath(datasetId, code), { revalidateOnFocus: false });
    const item = data?.item;
    const noCost = item ? whyNoUnitCost(item) : null;

    /** What this data says of the item, in the terms of its kind. */
    const said = (of: Elsewhere): { label: string; value: string }[] => {
        const price = of.latestUnitValue === null ? null : money(of.latestUnitValue, of.currency) + (of.latestUnitValueOn ? `, ${day(of.latestUnitValueOn)}` : '');
        const vat = of.vatBasis === 'INCLUDED' ? ` (${t('item.withVat')})` : '';
        const facts: [string, string | null][] = [
            [t('item.lastIn'), of.datasetKind === 'STOCK_MOVEMENTS' || of.datasetKind === 'PURCHASE_COSTS' ? of.lastInOn && day(of.lastInOn) : null],
            [of.datasetKind === 'SALES_LINES' ? t('item.lastSale') : t('item.lastOut'), of.lastOutOn && day(of.lastOutOn)],
            [of.datasetKind === 'SALES_LINES' || of.datasetKind === 'PRICE_LIST' ? t('item.lastPrice') : t('item.lastCost'), price && price + vat],
        ];
        return facts.flatMap(([label, value]) => (value === null ? [] : [{ label, value }]));
    };

    /** What a test count found of the item in one place. */
    const counted = ({ state, counted: found, unit, bookQuantity, why, difference, differenceValue, decision, error }: CountedLine, currency: string | null): string => {
        if (state !== 'COUNTED') return tCount.t(`lineState.${state}`);
        const said = t('item.counted', { counted: tCount.pieces(found!, unit) }) + (bookQuantity === null ? '' : `, ${t('item.ofBook', { book: tCount.pieces(bookQuantity, unit) })}`);
        if (difference === null) return `${said}. ${tCount.t(`results.notCompared.${why ?? 'NO_LIST'}`)}`;
        const way = wayOf(difference);
        const decided = decision === null ? '' : `; ${t('item.countExplained', { decision: tCount.t(`results.decision.${decision}`) })}${error === null || error === '0' ? '' : `, ${t('item.countLeft', { quantity: tCount.pieces(withoutSign(error), unit) })}`}`;
        return `${said}; ${tCount.t(`results.way.${way}`)}${way === 'NONE' ? '' : `: ${tCount.pieces(withoutSign(difference), unit)}${differenceValue === null ? '' : `, ${tCount.cents(withoutSign(differenceValue), currency)}`}`}${decided}`;
    };

    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={item?.name ?? code}>
            <Sheet.Header title={item?.name ?? code} description={item?.name ? code : undefined} />
            {/* It holds nothing to focus, and is longer than a phone: the arrow keys scroll it. */}
            <Sheet.Body tabIndex={0} role="region" aria-label={item?.name ?? code}>
                <div className="space-y-section" id="inventory-item" data-testid="inventory-item">
                    {error && !data ? (
                        <InlineNotice variant="error" id="inventory-item-error">
                            {(error as { status?: number }).status === 404 ? t('item.notFound') : tData('loadFailed')}
                        </InlineNotice>
                    ) : !data || !item ? (
                        <Skeleton className="h-48" />
                    ) : (
                        <>
                            <dl className="grid grid-cols-2 gap-default text-sm wrap-anywhere sm:grid-cols-3">
                                {[
                                    { label: field('quantity'), value: quantityText(words, item), note: item.severalUnits ? t('item.severalUnitsHint') : null },
                                    { label: t('item.value'), value: item.value.value === null ? t('item.noValue') : money(item.value.value, data.currency), note: item.value.value !== null && !item.value.whole ? t('item.valueNotWhole') : null },
                                    { label: t('item.unitCost'), value: item.unitCost === null ? '—' : money(item.unitCost, data.currency), note: noCost ? t(`item.noUnitCost.${noCost}`) : t('item.unitCostHint') },
                                    { label: field('productGroup'), value: item.group ?? '—', note: item.severalGroups ? t('item.severalGroups') : null },
                                    { label: t('item.lines'), value: number(item.lines), note: item.severalNames ? t('item.severalNames') : null },
                                    ...(item.lastMovementOn ? [{ label: field('lastMovementOn'), value: day(item.lastMovementOn.day), note: item.lastMovementOn.whole ? null : t('item.lastMovementNotWhole') }] : []),
                                ].map(({ label, value, note }) => (
                                    <div key={label} className="min-w-0">
                                        <dt className="text-xs text-content-muted">{label}</dt>
                                        <dd className="tabular-nums text-content-default">
                                            {value}
                                            {note && <span className="block text-xs text-content-muted">{note}</span>}
                                        </dd>
                                    </div>
                                ))}
                            </dl>

                            <section className="space-y-tight" aria-labelledby="inventory-item-rows-heading">
                                <Heading level={3} id="inventory-item-rows-heading">
                                    {t('item.rows')}
                                </Heading>
                                {data.rows.removed ? (
                                    <p className="text-sm text-content-muted">{t('item.rowsRemoved')}</p>
                                ) : (
                                    <ul className="space-y-tight" id="inventory-item-rows">
                                        {data.rows.lines.map(({ lineNo, values }) => (
                                            <ShadedRow as="li" key={lineNo} className="text-sm">
                                                <span className="text-xs text-content-muted">{t('item.row', { row: number(lineNo) })}</span>
                                                <dl className="mt-1 flex flex-wrap gap-x-4 gap-y-1 wrap-anywhere">
                                                    {data.rows.columns.map((column, i) =>
                                                        SAID_ABOVE.includes(column) ? null : (
                                                            <div key={column} className="min-w-0">
                                                                <dt className="inline text-content-muted">{field(column)}: </dt>
                                                                <dd className="inline tabular-nums text-content-default">{cellText(column, values[i] ?? null) || '—'}</dd>
                                                            </div>
                                                        ),
                                                    )}
                                                </dl>
                                            </ShadedRow>
                                        ))}
                                    </ul>
                                )}
                                {data.rows.more && <p className="text-sm text-content-muted">{t('item.moreRows', { shown: number(REGISTER_ITEM_LINES), all: number(item.lines) })}</p>}
                            </section>

                            {data.counts.length > 0 && (
                                <section className="space-y-tight" aria-labelledby="inventory-item-counts-heading">
                                    <Heading level={3} id="inventory-item-counts-heading">
                                        {t('testCounts')}
                                    </Heading>
                                    <ul className="space-y-tight" id="inventory-item-counts">
                                        {data.counts.map((count) => (
                                            <ShadedRow as="li" key={count.id} className="space-y-1 text-sm wrap-anywhere">
                                                <p>
                                                    <TextLink href={countHref(tenantSlug, count.id, 'results')}>{`${number(count.number)}. ${count.label}`}</TextLink>
                                                    {count.setAside && <span className="text-content-muted">, {t('item.countSetAside')}</span>}
                                                </p>
                                                {count.lines.map((line, i) => (
                                                    <p key={i} className="text-content-default">
                                                        {line.place && <span className="text-content-muted">{line.place}: </span>}
                                                        {counted(line, count.currency)}
                                                    </p>
                                                ))}
                                            </ShadedRow>
                                        ))}
                                    </ul>
                                </section>
                            )}

                            <ItemValuations tenantSlug={tenantSlug} valuations={data.valuations} />

                            <section className="space-y-tight" aria-labelledby="inventory-item-elsewhere-heading">
                                <Heading level={3} id="inventory-item-elsewhere-heading">
                                    {t('item.elsewhere')}
                                </Heading>
                                {data.elsewhere.length === 0 ? (
                                    <p className="text-sm text-content-muted">{t('item.elsewhereNone')}</p>
                                ) : (
                                    <ul className="space-y-tight" id="inventory-item-elsewhere">
                                        {data.elsewhere.map((of) => (
                                            <ShadedRow as="li" key={of.datasetId} className="space-y-1 text-sm wrap-anywhere">
                                                <p>
                                                    <TextLink href={datasetHref(tenantSlug, of.datasetId)}>{of.label}</TextLink>
                                                    <span className="text-content-muted">
                                                        {' '}
                                                        {kind(of.datasetKind)}, {of.periodStart ? `${day(of.periodStart)} – ${day(of.periodEnd)}` : day(of.periodEnd)}
                                                    </span>
                                                </p>
                                                <dl className="flex flex-wrap gap-x-4 gap-y-1">
                                                    {said(of).map(({ label, value }) => (
                                                        <div key={label}>
                                                            <dt className="inline text-content-muted">{label}: </dt>
                                                            <dd className="inline tabular-nums text-content-default">{value}</dd>
                                                        </div>
                                                    ))}
                                                </dl>
                                                {said(of).length === 0 && <p className="text-content-muted">{t('item.elsewhereNothing')}</p>}
                                            </ShadedRow>
                                        ))}
                                    </ul>
                                )}
                            </section>
                        </>
                    )}
                </div>
            </Sheet.Body>
        </Sheet>
    );
}
