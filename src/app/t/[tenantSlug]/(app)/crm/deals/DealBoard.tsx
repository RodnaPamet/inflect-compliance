'use client';

/**
 * The deal board (Inflect Business P04.3): one column per stage, each headed
 * by the report's count and per-currency sum for the filters on screen, and
 * the deals the list read beneath it. A card moves by pointer (drag it onto
 * a column) or by keyboard (its Move menu lists every other live stage);
 * both send the same one move command.
 *
 * The column totals are the server's, read again once a move is recorded,
 * so they always add up to the totals above the board.
 */
import { Heading } from '@/components/ui/typography';
import { useState, type DragEvent } from 'react';
import { useLocale } from 'next-intl';
import { ArrowRightLeft } from 'lucide-react';
import { cn } from '@inflect/ui/lib/cn';
import { Button } from '@/components/ui/button';
import { Popover } from '@/components/ui/popover';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { TextButton } from '@/components/ui/text-link';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useCrmT } from '../_shared/use-crm-ui';
import { MoneyTotals } from './PipelineTotals';
import { dealsByStage, formatDealAmount, STAGE_KIND_VARIANT, totalsWithZeros, type CrmBoardColumn, type CrmDealRow, type CrmStageRow } from './deal-ui';

const DRAG_TYPE = 'application/x-inflect-crm-deal';

export interface DealBoardProps {
    columns: readonly CrmBoardColumn[];
    /** The currencies on screen: each column shows a total in every one, zero where it holds none. */
    currencies: readonly string[];
    deals: readonly CrmDealRow[];
    /** More deals than the board shows: a column then says how many of its deals are on screen. */
    partial: boolean;
    /** The pipeline's live stages, every possible destination of a move. */
    destinations: readonly CrmStageRow[];
    pendingIds: ReadonlySet<string>;
    selectedId: string | null;
    ownerName: (userId: string | null) => string | null;
    onOpen: (dealId: string) => void;
    onMove: (deal: CrmDealRow, to: CrmStageRow) => void;
}

export function DealBoard({ columns, currencies, deals, partial, destinations, pendingIds, selectedId, ownerName, onOpen, onMove }: DealBoardProps) {
    const t = useCrmT();
    const [dragging, setDragging] = useState<CrmDealRow | null>(null);
    const [dropTarget, setDropTarget] = useState<string | null>(null);
    const byStage = dealsByStage(deals);
    const live = new Map(destinations.map((s) => [s.id, s]));

    function drop(stageId: string, event: DragEvent<HTMLElement>) {
        event.preventDefault();
        setDropTarget(null);
        const deal = dragging;
        setDragging(null);
        const to = live.get(stageId);
        if (deal && to && deal.stageId !== to.id) onMove(deal, to);
    }

    return (
        <div className="grid grid-cols-1 gap-default md:flex md:min-h-full md:items-start" id="crm-deals-board" data-testid="crm-deals-board">
            {columns.map((column) => {
                const cards = byStage.get(column.stageId) ?? [];
                const droppable = Boolean(dragging && live.has(column.stageId) && dragging.stageId !== column.stageId);
                return (
                    <section
                        key={column.stageId}
                        aria-labelledby={`crm-deals-column-${column.stageId}-title`}
                        data-testid={`crm-deals-column-${column.stageId}`}
                        className={cn(
                            'flex flex-col gap-compact rounded-lg bg-bg-muted p-3 md:w-72 md:shrink-0',
                            droppable && 'ring-1 ring-border-subtle',
                            droppable && dropTarget === column.stageId && 'ring-2 ring-[var(--accent-default)]',
                        )}
                        onDragOver={(e) => {
                            if (!droppable) return;
                            e.preventDefault();
                            e.dataTransfer.dropEffect = 'move';
                            setDropTarget(column.stageId);
                        }}
                        onDragLeave={() => setDropTarget((cur) => (cur === column.stageId ? null : cur))}
                        onDrop={(e) => drop(column.stageId, e)}
                    >
                        <header className="space-y-tight">
                            <div className="flex items-center justify-between gap-compact">
                                <Heading level={3} id={`crm-deals-column-${column.stageId}-title`}>
                                    {column.name}
                                </Heading>
                                <StatusBadge variant={STAGE_KIND_VARIANT[column.kind]} size="sm">
                                    {t(`crm.deals.kind.${column.kind}`)}
                                </StatusBadge>
                            </div>
                            <div className="text-xs" id={`crm-deals-column-${column.stageId}-total`}>
                                <MoneyTotals
                                    totals={totalsWithZeros(column.totals, currencies)}
                                    empty={t('crm.deals.column.empty')}
                                    idPrefix={`crm-deals-column-${column.stageId}-total`}
                                />
                            </div>
                            {partial && cards.length < column.count && (
                                <p className="text-xs text-content-muted">{t('crm.deals.column.partial', { shown: cards.length, count: column.count })}</p>
                            )}
                        </header>
                        <ul className="flex flex-col gap-compact" aria-label={t('crm.deals.column.cards', { stage: column.name })}>
                            {cards.map((deal) => (
                                <DealCard
                                    key={deal.id}
                                    deal={deal}
                                    destinations={destinations}
                                    pending={pendingIds.has(deal.id)}
                                    selected={deal.id === selectedId}
                                    ownerName={ownerName}
                                    onOpen={onOpen}
                                    onMove={onMove}
                                    onDragStart={(e) => {
                                        e.dataTransfer.effectAllowed = 'move';
                                        e.dataTransfer.setData(DRAG_TYPE, deal.id);
                                        setDragging(deal);
                                    }}
                                    onDragEnd={() => {
                                        setDragging(null);
                                        setDropTarget(null);
                                    }}
                                />
                            ))}
                        </ul>
                    </section>
                );
            })}
        </div>
    );
}

function DealCard({
    deal,
    destinations,
    pending,
    selected,
    ownerName,
    onOpen,
    onMove,
    onDragStart,
    onDragEnd,
}: {
    deal: CrmDealRow;
    destinations: readonly CrmStageRow[];
    pending: boolean;
    selected: boolean;
    ownerName: (userId: string | null) => string | null;
    onOpen: (dealId: string) => void;
    onMove: (deal: CrmDealRow, to: CrmStageRow) => void;
    onDragStart: (e: DragEvent<HTMLLIElement>) => void;
    onDragEnd: () => void;
}) {
    const t = useCrmT();
    const locale = useLocale();
    const [menuOpen, setMenuOpen] = useState(false);
    const movable = deal.canWork && !pending;
    const others = destinations.filter((s) => s.id !== deal.stageId);
    return (
        <ShadedRow
            as="li"
            selected={selected}
            draggable={movable}
            onDragStart={movable ? onDragStart : undefined}
            onDragEnd={onDragEnd}
            data-testid={`crm-deal-card-${deal.id}`}
            data-stage={deal.stageId}
            aria-busy={pending || undefined}
            className={cn('space-y-tight text-sm', movable && 'cursor-grab active:cursor-grabbing', pending && 'opacity-70')}
        >
            <TextButton className="text-left font-medium" onClick={() => onOpen(deal.id)} id={`crm-deal-open-${deal.id}`}>
                {deal.title}
            </TextButton>
            <p className="break-words text-content-muted">{deal.accountName}</p>
            <p className="font-semibold tabular-nums text-content-emphasis">{formatDealAmount(deal.amount, deal.currency, locale)}</p>
            <dl className="grid grid-cols-[auto_1fr] gap-x-2 text-xs text-content-muted">
                <dt>{t('crm.deals.field.owner')}</dt>
                <dd className="break-words">{ownerName(deal.ownerUserId) ?? t('crm.common.noOwner')}</dd>
                <dt>{t('crm.deals.field.expectedClose')}</dt>
                <dd>{deal.expectedCloseDate ? formatDate(deal.expectedCloseDate) : t('crm.deals.noDate')}</dd>
                {deal.lostReason && (
                    <>
                        <dt>{t('crm.deals.field.lostReason')}</dt>
                        <dd>{t(`crm.deals.lostReason.${deal.lostReason}`)}</dd>
                    </>
                )}
            </dl>
            {pending && <p className="text-xs text-content-muted">{t('crm.deals.move.pending')}</p>}
            {deal.canWork && others.length > 0 && (
                <Popover
                    openPopover={menuOpen}
                    setOpenPopover={setMenuOpen}
                    align="start"
                    contentLabel={t('crm.deals.move.menuLabel', { title: deal.title })}
                    content={
                        <Popover.Menu data-testid={`crm-deal-move-menu-${deal.id}`}>
                            {others.map((stage) => (
                                <Popover.Item
                                    key={stage.id}
                                    id={`crm-deal-move-${deal.id}-${stage.id}`}
                                    onClick={() => {
                                        setMenuOpen(false);
                                        onMove(deal, stage);
                                    }}
                                >
                                    {stage.name}
                                </Popover.Item>
                            ))}
                        </Popover.Menu>
                    }
                >
                    <Button
                        variant="secondary"
                        size="sm"
                        icon={<ArrowRightLeft />}
                        disabled={pending}
                        aria-label={t('crm.deals.move.menuLabel', { title: deal.title })}
                        id={`crm-deal-move-${deal.id}`}
                    >
                        {t('crm.deals.move.action')}
                    </Button>
                </Popover>
            )}
        </ShadedRow>
    );
}
