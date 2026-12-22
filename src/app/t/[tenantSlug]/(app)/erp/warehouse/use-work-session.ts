'use client';

/**
 * The list one piece of warehouse work builds before it is sent (Inflect
 * Business P25.2c). A scanned code is read in this order: a lot or a unit
 * the document names, a bin of this warehouse (which becomes the bin of the
 * scans after it), an item's barcode, an item's code, and last the serial
 * number or the lot the thing scanned just before still lacks. Every scan
 * answers in words, so a clerk who is not looking at the list knows what it
 * did.
 */
import { useCallback, useRef, useState } from 'react';
import { apiGet } from '@/lib/api-client';
import {
    awaitedCode, heldByCode, isReceipt, lineByCode, lineForItem, withScan, withSerial, workUnitsOf,
    type HeldStock, type WorkEntry, type WorkLine, type WorkMode, type WorkScan, type WorkUnit,
} from '@/lib/erp/warehouse-work-ui';
import { stockCodeOf } from '@/lib/erp/stock';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import type { BinRow, ItemDetail } from '../_shared/stock-types';
import { useErpT } from '../_shared/use-erp-ui';
import { findCode } from './find-code';

export interface WorkNote {
    tone: 'ok' | 'problem';
    text: string;
}

interface Parts {
    item: ItemDetail['item'];
    units: WorkUnit[];
}

export interface WorkSession {
    entries: readonly WorkEntry[];
    binId: string;
    setBinId: (binId: string) => void;
    note: WorkNote | null;
    scan: (code: string) => Promise<boolean>;
    /** Put a line of the document on the list, its amount left to type. */
    addLine: (line: WorkLine) => Promise<void>;
    /** Put stock the order holds on the list, whole. */
    addHeld: (held: HeldStock) => Promise<void>;
    change: (key: string, patch: Partial<WorkEntry>) => void;
    addSerial: (key: string, code: string) => boolean;
    /** The same item again, from or into another place. */
    another: (key: string) => void;
    remove: (key: string) => void;
}

export function useWorkSession({ mode, lines, held = [], bins, onDirty }: {
    mode: WorkMode;
    /** Null where the work follows no document. */
    lines: readonly WorkLine[] | null;
    held?: readonly HeldStock[];
    bins: readonly BinRow[];
    onDirty: (dirty: boolean) => void;
}): WorkSession {
    const t = useErpT();
    const apiUrl = useTenantApiUrl();
    const [entries, setEntries] = useState<readonly WorkEntry[]>([]);
    const [binId, setBin] = useState('');
    const [note, setNote] = useState<WorkNote | null>(null);
    // Scans finish after the render that started them, so each reads the list and the bin as they are by then.
    const now = useRef<{ entries: readonly WorkEntry[]; binId: string; made: number }>({ entries: [], binId: '', made: 0 });
    const parts = useRef(new Map<string, Promise<Parts>>());

    const commit = useCallback((next: readonly WorkEntry[]) => {
        now.current.entries = next;
        setEntries(next);
        onDirty(next.length > 0);
    }, [onDirty]);
    const setBinId = useCallback((next: string) => {
        now.current.binId = next;
        setBin(next);
    }, []);
    const nextKey = () => {
        now.current.made += 1;
        return `entry-${now.current.made}`;
    };

    const partsOf = useCallback((itemId: string): Promise<Parts> => {
        const known = parts.current.get(itemId);
        if (known) return known;
        const read = apiGet<ItemDetail>(apiUrl(`/erp/inventory/items/${itemId}`)).then((d) => ({ item: d.item, units: workUnitsOf(d) }));
        parts.current.set(itemId, read);
        // A failed read is asked again next time.
        read.catch(() => parts.current.delete(itemId));
        return read;
    }, [apiUrl]);

    const problem = (text: string): false => {
        setNote({ tone: 'problem', text });
        return false;
    };
    const said = (text: string): true => {
        setNote({ tone: 'ok', text });
        return true;
    };

    async function put(itemId: string, scan: Omit<WorkScan, 'item' | 'units' | 'unitId'> & { unitId?: string }): Promise<boolean> {
        let known: Parts;
        try {
            known = await partsOf(itemId);
        } catch {
            return problem(t('erp.warehouseWork.readFailed'));
        }
        const { item, units } = known;
        const unitId = scan.unitId ?? item.unit.id;
        const next = withScan(now.current.entries, { ...scan, item, units, unitId }, nextKey());
        commit(next);
        const entry = next[0];
        if (item.stockRule.tracking === 'SERIAL' && !scan.serialCode && !scan.line?.serialCode) return said(t('erp.warehouseWork.said.serials', { item: item.sku }));
        if (scan.quantity === '') return said(t('erp.warehouseWork.said.type', { item: item.sku }));
        const unit = units.find((u) => u.unitId === entry.unitId) ?? units[0];
        return said(t('erp.warehouseWork.said.counted', { item: item.sku, quantity: item.stockRule.tracking === 'SERIAL' ? String(entry.serials.length) : entry.quantity, unit: unit.unitCode }));
    }

    const putHeld = (h: HeldStock, quantity: string) => put(h.itemId, {
        line: lines?.find((l) => l.id === h.lineId) ?? null, binId: h.binId, quantity, lotCode: h.lotCode, serialCode: h.serialCode,
    });

    function change(key: string, patch: Partial<WorkEntry>) {
        commit(now.current.entries.map((e) => (e.key === key ? { ...e, ...patch } : e)));
    }

    function addSerial(key: string, code: string): boolean {
        const entry = now.current.entries.find((e) => e.key === key);
        if (!entry) return false;
        const next = withSerial(entry, now.current.entries, code);
        if (!next.ok) return problem(t(`erp.warehouseWork.problem.serial.${next.why}`, { code }));
        commit(now.current.entries.map((e) => (e.key === key ? next.entry : e)));
        return said(t('erp.warehouseWork.said.serial', { code: next.entry.serials[next.entry.serials.length - 1], item: entry.item.sku }));
    }

    async function scan(code: string): Promise<boolean> {
        const line = lineByCode(lines ?? [], code);
        if (line) return put(line.itemId, { line, binId: now.current.binId, quantity: '1' });
        const mine = heldByCode(held, code);
        if (mine) return putHeld(mine, '1');
        const bin = bins.find((b) => b.active && b.binCode.toUpperCase() === code.toUpperCase());
        if (bin) {
            setBinId(bin.id);
            return said(t(isReceipt(mode) ? 'erp.warehouseWork.said.binInto' : 'erp.warehouseWork.said.binFrom', { bin: bin.binCode }));
        }
        const found = await findCode(apiUrl, code);
        if (!found.ok && found.why === 'unknown') {
            const awaited = awaitedCode(now.current.entries, lines);
            if (awaited?.what === 'serial') return addSerial(awaited.entry.key, code);
            const lotCode = awaited && stockCodeOf(code);
            if (awaited && lotCode) {
                change(awaited.entry.key, { lotCode });
                return said(t('erp.warehouseWork.said.lot', { code: lotCode, item: awaited.entry.item.sku }));
            }
        }
        if (!found.ok) return problem(t(`erp.warehouseWork.problem.${found.why}`, { code }));
        const { item, unitId } = found;
        if (lines === null) return put(item.id, { line: null, binId: now.current.binId, quantity: '1', unitId });
        const open = lines.filter((l) => l.itemId === item.id);
        if (open.length === 0) return problem(t('erp.warehouseWork.problem.notAsked', { item: item.sku }));
        // The document names lots or units, and the item's own code does not say which one this is.
        if (open.length > 1 && open.some((l) => l.lotCode || l.serialCode)) {
            return problem(t(open.some((l) => l.serialCode) ? 'erp.warehouseWork.problem.whichSerial' : 'erp.warehouseWork.problem.whichLot', { item: item.sku }));
        }
        return put(item.id, { line: lineForItem(lines, now.current.entries, item.id), binId: now.current.binId, quantity: '1', unitId });
    }

    return {
        entries, binId, setBinId, note, scan,
        addLine: async (line) => {
            await put(line.itemId, { line, binId: now.current.binId, quantity: '' });
        },
        addHeld: async (h) => {
            // Tapped twice it is still the same stock, not twice as much.
            const listed = now.current.entries.some((e) => e.lineId === h.lineId && e.binId === h.binId && (e.lotCode || null) === h.lotCode);
            await putHeld(h, listed ? '' : h.open);
        },
        change,
        addSerial,
        another: (key) => {
            const at = now.current.entries.findIndex((e) => e.key === key);
            const entry = now.current.entries[at];
            if (!entry) return;
            const next = { ...entry, key: nextKey(), quantity: '', lotCode: '', expiryDay: '', serials: [], binId: now.current.binId };
            commit([next, ...now.current.entries]);
        },
        remove: (key) => commit(now.current.entries.filter((e) => e.key !== key)),
    };
}
