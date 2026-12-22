/**
 * CRM's stock adapter (Inflect Business P10.2): the read-only contract and the
 * synthetic provider. This file proves:
 *
 *   • the adapter has exactly four READ methods: nothing reserves, moves,
 *     adjusts or values stock, and no answer carries a cost;
 *   • quantities are exact decimal text (ten deliveries of 0.1 are one);
 *   • the synthetic provider answers items, availability and its movement
 *     feed as documented, answers a failure rather than an empty list, and
 *     expires a cursor that points before the feed's front;
 *   • the provider list and the one provider not built yet are the database enum.
 */
import { readFileSync } from 'fs';
import path from 'path';
import { CrmStockProvider } from '@prisma/client';
import { CRM_STOCK_PROVIDERS, CRM_STOCK_PROVIDER_NOT_BUILT, STOCK_ADAPTER_METHODS, STOCK_FAILURES, type StockAdapter } from '@/lib/crm/stock/contract';
import { formatStockQuantity, parseStockQuantity } from '@/lib/crm/stock/quantity';
import {
    readSyntheticStockCursor,
    syntheticStockAdapter,
    type SyntheticStockBalance,
    type SyntheticStockMovement,
    type SyntheticStockSource,
} from '@/lib/crm/stock/synthetic';
import { stockAdapterFor } from '@/lib/crm/stock/resolve';
import { CRM_STOCK_PROVIDER_VALUES } from '@/app-layer/schemas/crm/stock.schemas';
import { codeOf } from '../../helpers/source-blocks';

const NOW = new Date('2026-12-18T12:00:00Z');

function source(balances: SyntheticStockBalance[], movements: SyntheticStockMovement[] = []): SyntheticStockSource & { asked: unknown[] } {
    const asked: unknown[] = [];
    return {
        asked,
        async balances(input) {
            asked.push(input);
            let rows = [...balances].sort((a, b) => a.externalItemId.localeCompare(b.externalItemId) || a.warehouseCode.localeCompare(b.warehouseCode));
            if (input.itemIds) rows = rows.filter((r) => input.itemIds!.includes(r.externalItemId));
            if (input.search) rows = rows.filter((r) => r.externalItemId.includes(input.search!) || (r.itemLabel ?? '').includes(input.search!));
            if (input.afterItemId) rows = rows.filter((r) => r.externalItemId > input.afterItemId!);
            return rows.slice(0, input.take);
        },
        async movements(afterSeq, take) {
            const sorted = [...movements].sort((a, b) => a.seq - b.seq);
            return { movements: sorted.filter((m) => m.seq > afterSeq).slice(0, take), firstSeq: sorted[0]?.seq ?? null };
        },
    };
}

function balance(over: Partial<SyntheticStockBalance> = {}): SyntheticStockBalance {
    return {
        externalItemId: 'ITEM-1',
        itemLabel: 'Widget',
        unitCode: 'pcs',
        warehouseCode: 'SOF',
        lotCode: null,
        onHand: '10',
        reserved: '2',
        sourceTime: new Date('2026-12-18T11:55:00Z'),
        ...over,
    };
}

function feed(seq: number, over: Partial<SyntheticStockMovement> = {}): SyntheticStockMovement {
    return {
        seq,
        sourceId: `MOV-${seq}`,
        movementKind: 'DELIVERY',
        orderReference: 'SO-0001',
        deliveryReference: `DN-${seq}`,
        occurredAt: new Date('2026-12-18T10:00:00Z'),
        lines: [{ externalItemId: 'ITEM-1', unitCode: 'pcs', quantity: '1', warehouseCode: 'SOF' }],
        ...over,
    };
}

describe('the stock adapter contract', () => {
    it('reads and does nothing else: four methods, none that reserves, moves, adjusts or values stock', () => {
        expect([...STOCK_ADAPTER_METHODS].sort()).toEqual(['listItems', 'listMovements', 'readAvailability', 'readItem']);
        const adapter = syntheticStockAdapter(source([]), () => NOW);
        expect(Object.keys(adapter).sort()).toEqual([...STOCK_ADAPTER_METHODS].sort());
        const writing = Object.keys(adapter).filter((name) => /reserve|post|write|adjust|move(?!ments)|cost|valu|book|decrement|transfer/i.test(name));
        expect(writing).toEqual([]);
    });

    it('declares no cost or value in any answer', () => {
        const contract = codeOf(readFileSync(path.join(__dirname, '../../../src/lib/crm/stock/contract.ts'), 'utf8'));
        expect(contract).not.toMatch(/\b(cost|price|valuation|unitValue|amount)\b/i);
    });

    it('the providers, with the one not built yet, are the database enum', () => {
        const providers = Object.values(CrmStockProvider).sort();
        expect([...CRM_STOCK_PROVIDERS, CRM_STOCK_PROVIDER_NOT_BUILT].sort()).toEqual(providers);
        expect([...CRM_STOCK_PROVIDER_VALUES]).toEqual([...CRM_STOCK_PROVIDERS]);
    });

    it('reads a connection to the provider that is not built yet as unavailable, never as empty', async () => {
        const adapter = stockAdapterFor({ provider: CRM_STOCK_PROVIDER_NOT_BUILT }, source([balance()]));
        const failed = { ok: false, failure: 'UNAVAILABLE' };
        await expect(adapter.listItems({ take: 10 })).resolves.toEqual(failed);
        await expect(adapter.readItem('ITEM-1')).resolves.toEqual(failed);
        await expect(adapter.readAvailability(['ITEM-1'])).resolves.toEqual(failed);
        await expect(adapter.listMovements(null, 10)).resolves.toEqual(failed);
        expect(Object.keys(adapter).sort()).toEqual([...STOCK_ADAPTER_METHODS].sort());
    });

    it('gives the synthetic provider for a synthetic connection', async () => {
        const adapter: StockAdapter = stockAdapterFor({ provider: 'SYNTHETIC' }, source([balance()]));
        await expect(adapter.readItem('ITEM-1')).resolves.toEqual({
            ok: true,
            value: { externalItemId: 'ITEM-1', itemLabel: 'Widget', unitCode: 'pcs' },
        });
    });

    it('names its failures in a closed list, and none of them is "nothing there"', () => {
        expect([...STOCK_FAILURES].sort()).toEqual(['CURSOR_EXPIRED', 'NOT_FOUND', 'TIMEOUT', 'UNAVAILABLE', 'UNEXPECTED_SHAPE']);
    });
});

describe('stock quantities', () => {
    it('reads decimal text exactly, and refuses what is not a quantity', () => {
        expect(parseStockQuantity('4')).toBe(BigInt(4000000));
        expect(parseStockQuantity('0.000001')).toBe(BigInt(1));
        expect(parseStockQuantity(' 2.5 ')).toBe(BigInt(2500000));
        for (const bad of ['-1', '1.0000001', '', 'abc', '1e3', '1,5', '1234567890123', null, 4, undefined]) {
            expect(parseStockQuantity(bad)).toBeNull();
        }
    });

    it('sums ten tenths to one and writes no trailing zeros', () => {
        let total = BigInt(0);
        for (let i = 0; i < 10; i += 1) total += parseStockQuantity('0.1')!;
        expect(formatStockQuantity(total)).toBe('1');
        expect(formatStockQuantity(BigInt(1500000))).toBe('1.5');
        expect(formatStockQuantity(-BigInt(500000))).toBe('-0.5');
        expect(formatStockQuantity(BigInt(0))).toBe('0');
    });
});

describe('the synthetic stock provider', () => {
    it('lists its items a page at a time, from its balances, and searches them', async () => {
        const rows = [
            balance({ externalItemId: 'A-1', itemLabel: 'Apple' }),
            balance({ externalItemId: 'A-1', warehouseCode: 'VAR', itemLabel: 'Apple' }),
            balance({ externalItemId: 'B-2', itemLabel: 'Bolt' }),
            balance({ externalItemId: 'C-3', itemLabel: 'Cable', unitCode: 'm' }),
        ];
        const adapter = syntheticStockAdapter(source(rows), () => NOW);
        const first = await adapter.listItems({ take: 2 });
        expect(first).toEqual({
            ok: true,
            value: {
                items: [
                    { externalItemId: 'A-1', itemLabel: 'Apple', unitCode: 'pcs' },
                    { externalItemId: 'B-2', itemLabel: 'Bolt', unitCode: 'pcs' },
                ],
                nextCursor: 'syn-item.B-2',
            },
        });
        const second = await adapter.listItems({ cursor: 'syn-item.B-2', take: 2 });
        expect(second).toEqual({ ok: true, value: { items: [{ externalItemId: 'C-3', itemLabel: 'Cable', unitCode: 'm' }], nextCursor: null } });
        const searched = await adapter.listItems({ search: 'Bolt', take: 10 });
        expect(searched.ok && searched.value.items.map((i) => i.externalItemId)).toEqual(['B-2']);
        expect(await adapter.listItems({ cursor: 'not a cursor', take: 2 })).toEqual({ ok: false, failure: 'UNEXPECTED_SHAPE' });
    });

    it('answers NOT_FOUND for an item it does not keep, and the fixture failures by item id', async () => {
        const adapter = syntheticStockAdapter(source([balance()]), () => NOW);
        expect(await adapter.readItem('NOPE')).toEqual({ ok: false, failure: 'NOT_FOUND' });
        expect(await adapter.readItem('unavailable-1')).toEqual({ ok: false, failure: 'UNAVAILABLE' });
        expect(await adapter.readItem('timeout-1')).toEqual({ ok: false, failure: 'TIMEOUT' });
        expect(await adapter.readAvailability(['ITEM-1', 'timeout-9'])).toEqual({ ok: false, failure: 'TIMEOUT' });
    });

    it('answers each item’s balances with their times, and an item held nowhere as zero at the answer’s time', async () => {
        const rows = [balance(), balance({ warehouseCode: 'VAR', onHand: '3', reserved: '0', lotCode: 'L-7' })];
        const adapter = syntheticStockAdapter(source(rows), () => NOW);
        const answer = await adapter.readAvailability(['ITEM-1', 'EMPTY-1', 'ITEM-1']);
        expect(answer.ok).toBe(true);
        if (!answer.ok) return;
        expect(answer.value).toHaveLength(2);
        expect(answer.value[0].externalItemId).toBe('ITEM-1');
        expect(answer.value[0].balances.map((b) => [b.warehouseCode, b.lotCode, b.onHand, b.reserved])).toEqual([
            ['SOF', null, '10', '2'],
            ['VAR', 'L-7', '3', '0'],
        ]);
        expect(answer.value[1]).toEqual({ externalItemId: 'EMPTY-1', answeredAt: NOW, balances: [] });
        expect(await adapter.readAvailability([])).toEqual({ ok: true, value: [] });
    });

    it('refuses an answer it cannot read rather than guess a figure', async () => {
        const adapter = syntheticStockAdapter(source([balance({ onHand: 'many' })]), () => NOW);
        expect(await adapter.readAvailability(['ITEM-1'])).toEqual({ ok: false, failure: 'UNEXPECTED_SHAPE' });
        const tooMany = Array.from({ length: 101 }, (_, i) => `I-${i}`);
        expect(await syntheticStockAdapter(source([]), () => NOW).readAvailability(tooMany)).toEqual({ ok: false, failure: 'UNEXPECTED_SHAPE' });
    });

    it('reads its feed in order from a cursor, and says when more waits', async () => {
        const adapter = syntheticStockAdapter(source([], [feed(1), feed(2), feed(3)]), () => NOW);
        const first = await adapter.listMovements(null, 2);
        expect(first.ok && first.value.movements.map((m) => m.sourceId)).toEqual(['MOV-1', 'MOV-2']);
        expect(first.ok && [first.value.nextCursor, first.value.more]).toEqual(['syn-stock.2', true]);
        const rest = await adapter.listMovements('syn-stock.2', 2);
        expect(rest.ok && rest.value.movements.map((m) => m.sourceId)).toEqual(['MOV-3']);
        expect(rest.ok && [rest.value.nextCursor, rest.value.more]).toEqual(['syn-stock.3', false]);
        const none = await adapter.listMovements('syn-stock.3', 2);
        expect(none).toEqual({ ok: true, value: { movements: [], nextCursor: 'syn-stock.3', more: false } });
        expect(readSyntheticStockCursor('syn-stock.12')).toBe(12);
        expect(readSyntheticStockCursor('syn-stock.012')).toBeNull();
        expect(await adapter.listMovements('elsewhere.1', 2)).toEqual({ ok: false, failure: 'UNEXPECTED_SHAPE' });
    });

    it('answers an outage in its feed, and expires a cursor that points before its front', async () => {
        const outage = syntheticStockAdapter(source([], [feed(1), feed(2, { movementKind: 'TIMEOUT' }), feed(3)]), () => NOW);
        expect(await outage.listMovements(null, 5)).toEqual({ ok: false, failure: 'TIMEOUT' });
        const trimmed = syntheticStockAdapter(source([], [feed(5), feed(6)]), () => NOW);
        expect(await trimmed.listMovements('syn-stock.2', 5)).toEqual({ ok: false, failure: 'CURSOR_EXPIRED' });
        const fromStart = await trimmed.listMovements(null, 5);
        expect(fromStart.ok && fromStart.value.movements.map((m) => m.sourceId)).toEqual(['MOV-5', 'MOV-6']);
    });
});
