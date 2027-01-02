'use client';

/** The yearly count of what the company has and owes (Inflect Business P35.3): who stated it, what each area showed, and who confirmed it. */
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDate } from '@inflect/ui/lib/format-date';
import { statementStatusKey, statementStatusVariant } from '@/lib/erp/statements/statements-ui';
import { INVENTORY_STATUS_VARIANT, type InventoryWire } from '@/lib/erp/year-end/year-end-ui';
import { Fact } from '../financial-statements/fields';
import { StepSection } from './StepSection';
import type { YearEndPageProps } from './YearEndClient';

function InventoryRow({ row, money, open }: YearEndPageProps & { row: InventoryWire }) {
    const t = useTranslations('modules.erp.yearEnd');
    const counted = row.inventoryKind === 'COUNTED';
    return (
        <ShadedRow as="li" className="space-y-compact text-sm" data-testid={`erp-year-end-inventory-${row.revision}`}>
            <div className="flex flex-wrap items-center justify-between gap-compact">
                <span className="font-medium text-content-emphasis">{counted && row.countedOn ? t('inventory.countedOn', { day: formatDate(row.countedOn) }) : t('inventory.notOwed')}</span>
                <StatusBadge variant={statementStatusVariant(INVENTORY_STATUS_VARIANT, row.inventoryStatus)}>{t(`inventoryStatus.${statementStatusKey(INVENTORY_STATUS_VARIANT, row.inventoryStatus)}`)}</StatusBadge>
            </div>
            {row.approvedAlone && <p className="text-content-muted">{t('approvedAlone')}</p>}
            {row.areas && (
                <dl className="grid grid-cols-2 gap-compact md:grid-cols-4">
                    {row.areas.map((a) => (
                        <Fact key={a.area} label={t(`area.${a.area}`)} value={a.outcome === 'ADJUSTED' && a.adjustedMinor ? t('inventory.adjustedBy', { amount: money(a.adjustedMinor) }) : t(`outcome.${a.outcome}`)} />
                    ))}
                </dl>
            )}
            <dl className="grid grid-cols-2 gap-compact md:grid-cols-4">
                {row.netSalesMinor !== null && <Fact label={t('inventory.netSales')} value={money(row.netSalesMinor)} />}
                <Fact label={t('proof')} value={row.proofRef} />
            </dl>
            {(row.can.approve || row.can.decline) && (
                <div className="flex flex-wrap gap-compact">
                    {row.can.approve && (
                        <Button variant="secondary" size="sm" id="erp-year-end-inventory-approve" onClick={() => open({ kind: 'inventory-step', step: 'approve', row })}>
                            {t('inventory.approve.confirm')}
                        </Button>
                    )}
                    {row.can.decline && (
                        <Button variant="secondary" size="sm" id="erp-year-end-inventory-decline" onClick={() => open({ kind: 'inventory-step', step: 'decline', row })}>
                            {t('inventory.decline.confirm')}
                        </Button>
                    )}
                </div>
            )}
        </ShadedRow>
    );
}

export function InventorySection(page: YearEndPageProps) {
    const t = useTranslations('modules.erp.yearEnd');
    const { data, money, open } = page;
    const { items, can, truncated, netSalesMinor, exempt, exemptLimitMinor } = data.inventory;
    return (
        <StepSection
            step="INVENTORY"
            standings={page.standings}
            action={
                can.state && (
                    <Button variant="secondary" size="sm" icon={<Plus />} id="erp-year-end-inventory-add" onClick={() => open({ kind: 'inventory' })}>
                        {t('inventory.add')}
                    </Button>
                )
            }
        >
            <p className="text-sm text-content-muted" id="erp-year-end-inventory-limit">
                {netSalesMinor === null
                    ? t('inventory.limitUnknown', { limit: money(exemptLimitMinor) })
                    : t(exempt ? 'inventory.limitBelow' : 'inventory.limitAbove', { limit: money(exemptLimitMinor), sales: money(netSalesMinor) })}
            </p>
            {items.length === 0 ? (
                <InlineEmptyState title={t('inventory.noRecords')} description={t('inventory.noRecordsHint')} />
            ) : (
                <ul className="space-y-compact">
                    {items.map((row) => (
                        <InventoryRow key={row.id} {...page} row={row} />
                    ))}
                </ul>
            )}
            {truncated && <p className="text-sm text-content-muted">{t('newestOnly', { count: items.length })}</p>}
        </StepSection>
    );
}
