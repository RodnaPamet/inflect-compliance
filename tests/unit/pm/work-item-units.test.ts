/**
 * The PM module's work-item helpers that need no database (Islestone module
 * A2b): item text from a request, the date-only rules, the two write queues
 * and the graph lock's refusal outside its turn.
 */
import { itemTextFromInput, itemTextFromStored, NO_MENTIONS, EVERY_TOKEN, tokenAllowance } from '@/app-layer/usecases/pm/item-text';
import { assertStartNotAfterDue, dateOnly, parseDateOnly } from '@/app-layer/usecases/pm/work-item-shared';
import { inProjectSequenceQueue, queuedProjectCount } from '@/app-layer/usecases/pm/project-sequence-queue';
import { holdsWorkItemGraphTurn, inWorkItemGraphQueue, WORK_ITEM_GRAPH_WRITES_PER_WORKSPACE } from '@/app-layer/usecases/pm/work-item-graph-queue';
import { lockWorkItemGraph, workItemGraphLockKey } from '@/app-layer/usecases/pm/work-item-graph-lock';

const reasonOf = (fn: () => unknown) => {
    try {
        fn();
        return 'written';
    } catch (e) {
        return (e as { details?: { reason?: string } }).details?.reason ?? (e as Error).message;
    }
};

describe('item text', () => {
    it('a plain string is converted by its lines, never as Markdown, and nothing is no text', () => {
        const text = itemTextFromInput('**not bold**\nnext', { field: 'description' })!;
        expect(text.document).toEqual({
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: '**not bold**' }, { type: 'hardBreak' }, { type: 'text', text: 'next' }] }],
        });
        expect(text.plainText).toBe('**not bold**\nnext');
        expect(itemTextFromInput(null, { field: 'description' })).toBeNull();
        expect(itemTextFromInput('   ', { field: 'description' })).toBeNull();
    });

    it("a person's token becomes a mention only when the write allows tokens", () => {
        const id = 'cmuser0000000000000000001';
        expect(itemTextFromInput(`hi <@${id}>`, { field: 'comment', mentions: NO_MENTIONS })!.mentionIds).toEqual([]);
        expect(itemTextFromInput(`hi <@${id}>`, { field: 'comment', mentions: EVERY_TOKEN })!.mentionIds).toEqual([id]);
        expect(tokenAllowance(false)).toBe(NO_MENTIONS);
    });

    it('a document that is not item text is refused by its path', () => {
        expect(reasonOf(() => itemTextFromInput({ type: 'doc', content: [{ type: 'heading', attrs: { level: 9 } }] }, { field: 'description' }))).toBe('RICH_TEXT_INVALID');
    });

    it('a stored row is read as its document only while the projection is the stored text', () => {
        const stored = itemTextFromInput('one', { field: 'description' })!;
        expect(itemTextFromStored('one', stored.json)).toEqual(stored.document);
        // The text was changed by a writer that did not write the document: the text wins.
        expect(itemTextFromStored('two', stored.json)).toEqual(itemTextFromInput('two', { field: 'description' })!.document);
        expect(itemTextFromStored(null, null)).toBeNull();
    });
});

describe('date-only values', () => {
    it('round-trip as their day, and start after due is refused', () => {
        expect(dateOnly(parseDateOnly('2026-12-18'))).toBe('2026-12-18');
        expect(parseDateOnly(null)).toBeNull();
        expect(reasonOf(() => assertStartNotAfterDue('2026-12-19', '2026-12-18'))).toBe('START_AFTER_DUE');
        expect(reasonOf(() => assertStartNotAfterDue('2026-12-18', '2026-12-18'))).toBe('written');
        expect(reasonOf(() => assertStartNotAfterDue(null, '2026-12-18'))).toBe('written');
    });
});

describe('the write queues', () => {
    it("a project's queue keeps its writes' order and empties", async () => {
        const order: number[] = [];
        let running = 0;
        let peak = 0;
        const job = (n: number) => async () => {
            running++;
            peak = Math.max(peak, running);
            await new Promise((r) => setTimeout(r, 5));
            order.push(n);
            running--;
        };
        // The project's burst limit admits several at once (Islestone's decision 174), finishing in order.
        await Promise.all([1, 2, 3].map((n) => inProjectSequenceQueue('t-units', 'p-units', job(n))));
        expect(order).toEqual([1, 2, 3]);
        expect(peak).toBeGreaterThanOrEqual(1);
        expect(queuedProjectCount()).toBe(0);
    });

    it('the graph queue admits one write a workspace, and the lock refuses a caller outside its turn', async () => {
        expect(WORK_ITEM_GRAPH_WRITES_PER_WORKSPACE).toBe(1);
        const db = { $executeRawUnsafe: jest.fn().mockResolvedValue(1) };
        await expect(lockWorkItemGraph(db, 't-units')).rejects.toThrow(/inWorkItemGraphQueue/);
        expect(db.$executeRawUnsafe).not.toHaveBeenCalled();
        let peak = 0;
        let running = 0;
        await Promise.all(
            [1, 2, 3].map(() =>
                inWorkItemGraphQueue('t-units', async () => {
                    running++;
                    peak = Math.max(peak, running);
                    expect(holdsWorkItemGraphTurn('t-units')).toBe(true);
                    await lockWorkItemGraph(db, 't-units');
                    await new Promise((r) => setTimeout(r, 5));
                    running--;
                }),
            ),
        );
        expect(peak).toBe(1);
        expect(db.$executeRawUnsafe).toHaveBeenCalledWith(expect.stringContaining('pg_advisory_xact_lock'), workItemGraphLockKey('t-units'));
        expect(holdsWorkItemGraphTurn('t-units')).toBe(false);
    });
});
