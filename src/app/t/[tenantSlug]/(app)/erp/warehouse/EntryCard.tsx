'use client';

/**
 * One thing on the list (Inflect Business P25.2c): how much, in which unit,
 * and the lot, the expiry day, the serial numbers or the bin its item's own
 * rule asks for. What it still lacks is said here, in place, once sending
 * was tried; an expired lot is said as soon as it is typed.
 */
import { useEffect, useId, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { ShadedRow } from '@/components/ui/shaded-row';
import { formatDate } from '@inflect/ui/lib/format-date';
import { erpPath } from '@/lib/erp/inventory-ui';
import { compareQuantities, formatQuantity } from '@/lib/erp/quantity';
import {
    countedOf, entryBase, entryMissing, entryTracking, entryUnit, isReceipt, lotStanding,
    type WorkEntry, type WorkLine, type WorkMode,
} from '@/lib/erp/warehouse-work-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { SelectField } from '../_shared/SelectField';
import type { BalanceRow, BinRow, ErpPage } from '../_shared/stock-types';
import { useErpT } from '../_shared/use-erp-ui';
import { ScanField } from './ScanField';
import type { WorkSession } from './use-work-session';

/** What this warehouse holds of the lot being picked, in words. */
function LotLine({ warehouseId, entry, id }: { warehouseId: string; entry: WorkEntry; id: string }) {
    const t = useErpT();
    const read = useTenantSWR<ErpPage<BalanceRow>>(erpPath('/erp/inventory/balances', { warehouseId, itemId: entry.item.id, limit: 100 }));
    const unit = entry.item.unit.unitCode;
    const standing = read.data ? lotStanding(read.data.items, entry.lotCode) : null;
    if (!standing) return null;
    if (standing.kind === 'expired') return <InlineNotice variant="error" id={id}>{t('erp.warehouseWork.lot.expired', { lot: entry.lotCode.trim(), day: formatDate(standing.day) })}</InlineNotice>;
    // More lots than one read holds: absent from it proves nothing.
    if (standing.kind === 'absent') return read.data?.nextCursor ? null : <InlineNotice variant="warning" id={id}>{t('erp.warehouseWork.lot.absent', { lot: entry.lotCode.trim() })}</InlineNotice>;
    return (
        <p className="text-sm text-content-muted" id={id}>
            {standing.day
                ? t('erp.warehouseWork.lot.freeUntil', { quantity: standing.quantity, unit, day: formatDate(standing.day) })
                : t('erp.warehouseWork.lot.free', { quantity: standing.quantity, unit })}
        </p>
    );
}

export function EntryCard({ id, entry, mode, line, session, warehouseId, bins, locked, tried }: {
    id: string;
    entry: WorkEntry;
    mode: WorkMode;
    /** The document's line it counts towards. */
    line: WorkLine | null;
    session: WorkSession;
    warehouseId: string;
    bins: readonly BinRow[];
    locked: boolean;
    /** Sending was tried, so what is missing is named. */
    tried: boolean;
}) {
    const t = useErpT();
    const amount = useRef<HTMLInputElement>(null);
    const headingId = useId();
    const blank = entry.quantity === '' && entryTracking(entry) !== 'SERIAL';
    // A line that was tapped waits for its amount; a scan leaves the scanner's field its focus.
    useEffect(() => {
        if (blank) amount.current?.focus();
        // eslint-disable-next-line react-hooks/exhaustive-deps -- on arrival only, never while typing
    }, []);

    const tracking = entryTracking(entry);
    const unit = entryUnit(entry);
    const baseCode = entry.item.unit.unitCode;
    const base = entryBase(entry);
    const missing = tried ? entryMissing(entry, mode) : null;
    const over = line !== null && compareQuantities(countedOf(session.entries, line.id), line.open) > 0;
    const receipt = isReceipt(mode);
    const change = (patch: Partial<WorkEntry>) => session.change(entry.key, patch);
    const binOptions = [
        ...(receipt ? [] : [{ value: '', label: t('erp.warehouseWork.anyBin') }]),
        ...bins.filter((b) => b.active).map((b) => ({ value: b.id, label: b.binUse === 'QUARANTINE' ? t('erp.inventory.binQuarantine', { bin: b.binCode }) : b.binCode })),
    ];

    return (
        <ShadedRow as="li" padding="none" className="space-y-compact p-default" data-testid="erp-work-entry" aria-labelledby={headingId}>
            <div className="flex items-start justify-between gap-compact">
                <p className="min-w-0 break-words" id={headingId}>
                    <span className="font-mono text-content-emphasis">{entry.item.sku}</span>
                    <span className="block text-sm text-content-muted">{entry.item.itemLabel}</span>
                    {entry.fixed && tracking === 'LOT' && <span className="block text-sm text-content-default">{t('erp.inventory.lotNamed', { lot: entry.lotCode })}</span>}
                </p>
                <Button variant="ghost" size="sm" className="shrink-0" disabled={locked} onClick={() => session.remove(entry.key)} aria-label={t('erp.warehouseWork.removeNamed', { item: entry.item.sku })} id={`${id}-remove`}>
                    {t('erp.warehouseWork.remove')}
                </Button>
            </div>

            {tracking === 'SERIAL' ? (
                <div className="space-y-compact">
                    {!entry.fixed && (
                        <ScanField
                            id={`${id}-serial`}
                            label={t('erp.warehouseWork.serialField')}
                            button={t('erp.warehouseWork.serialAdd')}
                            onScan={(code) => session.addSerial(entry.key, code)}
                            disabled={locked}
                        />
                    )}
                    {entry.serials.length > 0 && (
                        <ul className="flex flex-wrap gap-tight" aria-label={t('erp.warehouseWork.serials')} id={`${id}-serials`}>
                            {entry.serials.map((code) => (
                                <li key={code}>
                                    {entry.fixed ? (
                                        <span className="font-mono text-sm text-content-default">{code}</span>
                                    ) : (
                                        <Button variant="secondary" size="sm" className="font-mono" disabled={locked} aria-label={t('erp.warehouseWork.removeNamed', { item: code })} onClick={() => change({ serials: entry.serials.filter((s) => s !== code) })}>
                                            {code} ×
                                        </Button>
                                    )}
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            ) : (
                <div className="grid grid-cols-1 gap-compact sm:grid-cols-2">
                    <FormField label={entry.units.length > 1 ? t('erp.inventory.quantity') : t('erp.inventory.quantityIn', { unit: unit.unitCode })} required>
                        <Input ref={amount} id={`${id}-quantity`} inputMode="decimal" autoComplete="off" value={entry.quantity} disabled={locked} maxLength={24} onChange={(e) => change({ quantity: e.target.value })} />
                    </FormField>
                    {entry.units.length > 1 && (
                        <SelectField id={`${id}-unit`} label={t('erp.inventory.unit')} options={entry.units.map((u) => ({ value: u.unitId, label: u.unitCode }))} value={entry.unitId} onChange={(unitId) => unitId && change({ unitId })} disabled={locked} required />
                    )}
                    {tracking === 'LOT' && !entry.fixed && (
                        <FormField label={t('erp.inventory.lot')} required>
                            <Input id={`${id}-lot`} value={entry.lotCode} disabled={locked} maxLength={64} autoComplete="off" autoCapitalize="characters" onChange={(e) => change({ lotCode: e.target.value })} />
                        </FormField>
                    )}
                    {mode === 'ORDER_RECEIPT' && tracking === 'LOT' && entry.item.stockRule.expiryTracked && (
                        <FormField label={t('erp.inventory.expiry')} required>
                            <DatePicker id={`${id}-expiry`} className="w-full" align="start" disabled={locked} value={parseYMD(entry.expiryDay)} onChange={(next) => change({ expiryDay: toYMD(next) ?? '' })} />
                        </FormField>
                    )}
                </div>
            )}

            <SelectField
                id={`${id}-bin`}
                label={receipt ? t('erp.warehouseWork.binInto') : t('erp.warehouseWork.binFrom')}
                options={binOptions}
                value={entry.binId}
                onChange={(binId) => change({ binId })}
                required={receipt}
                search
                disabled={locked}
            />

            {base !== null && unit.unitId !== entry.item.unit.id && tracking !== 'SERIAL' && (
                <p className="text-sm text-content-muted" id={`${id}-base`}>{t('erp.warehouseWork.inBase', { quantity: formatQuantity(base), unit: baseCode })}</p>
            )}
            {!receipt && tracking === 'LOT' && entry.lotCode.trim() !== '' && <LotLine warehouseId={warehouseId} entry={entry} id={`${id}-lot-standing`} />}
            {over && line && (
                <InlineNotice variant="warning" id={`${id}-over`}>{t('erp.warehouseWork.over', { quantity: line.open, unit: baseCode })}</InlineNotice>
            )}
            {missing && <p className="text-sm text-content-error" role="alert" id={`${id}-missing`}>{t(`erp.warehouseWork.missing.${missing}`)}</p>}
            {!entry.fixed && tracking !== 'SERIAL' && !locked && (
                <Button variant="ghost" size="sm" onClick={() => session.another(entry.key)} id={`${id}-another`}>
                    {tracking === 'LOT' ? t('erp.warehouseWork.anotherLot') : t('erp.warehouseWork.anotherBin')}
                </Button>
            )}
        </ShadedRow>
    );
}
