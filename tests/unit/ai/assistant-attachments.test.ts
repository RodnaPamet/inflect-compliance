/**
 * Charts and files under an answer: every figure is counted by the server from
 * what a tool returned in this turn, and a list that may have been cut says so.
 */
import { attachmentTools, MAX_ATTACHMENTS, MAX_CHART_GROUPS, MAX_FILE_ROWS, OFFER_FILE, SHOW_CHART, valueAt, wordsForCodes } from '@/app-layer/ai/assistant/answer-attachments';
import type { ChartAttachment, FileAttachment } from '@/app-layer/ai/assistant/attachment-types';
import { defaultLimitOf, mayHaveMore, turnResults, type TurnResult } from '@/app-layer/ai/assistant/tool-result-data';
import { provenanceContentBlock } from '@/lib/agentic/content-provenance';
import { moduleReadToolsFor, READ_TOOLS } from '@/lib/mcp/tools/registry';

const read = (data: unknown, over: Partial<TurnResult> = {}): TurnResult => ({ tool: 'list_risks', args: {}, data, mayBeMore: false, filtered: false, ...over });

async function chart(results: TurnResult[], args: object): Promise<ChartAttachment> {
    const made = attachmentTools(() => results);
    await made.tools.find((t) => t.name === SHOW_CHART)!.run({ title: 'Risks', from: 'list_risks', kind: 'bar', ...args });
    return made.attachments()[0] as ChartAttachment;
}
async function file(results: TurnResult[], args: object): Promise<FileAttachment> {
    const made = attachmentTools(() => results);
    await made.tools.find((t) => t.name === OFFER_FILE)!.run({ title: 'Risks', from: 'list_risks', ...args });
    return made.attachments()[0] as FileAttachment;
}

const RISKS = [
    { title: 'A', status: 'IN_PROGRESS', score: 5, owner: { name: 'Ana' } },
    { title: 'B', status: 'OPEN', score: 7.1, owner: null },
    { title: 'C', status: 'OPEN', score: 0.2, owner: { name: 'Ana' } },
    { title: 'D', status: null, score: null, owner: { name: 'Boris' } },
];

describe('a chart', () => {
    it('is counted from the records, largest group first, with the empty ones named as empty', async () => {
        expect(await chart([read(RISKS)], { groupBy: 'status' })).toEqual({
            type: 'chart', title: 'Risks', kind: 'bar', source: 'list_risks', partial: false, filtered: false, measure: 'count', records: 4, without: 0,
            points: [{ label: 'Open', value: 2 }, { label: 'In progress', value: 1 }, { label: null, value: 1 }],
        });
    });

    it('adds a number field up, without dust, and says how many had none', async () => {
        const made = await chart([read(RISKS)], { groupBy: 'status', sum: 'score' });
        expect(made).toMatchObject({ measure: 'sum', records: 3, without: 1, points: [{ label: 'Open', value: 7.3 }, { label: 'In progress', value: 5 }] });
    });

    it('takes decimal text as a number, and nothing else that looks like one', async () => {
        const rows = [{ s: 'x', n: '10.50' }, { s: 'x', n: '1e9' }, { s: 'x', n: '1,000' }];
        expect(await chart([read(rows)], { groupBy: 's', sum: 'n' })).toMatchObject({ points: [{ label: 'x', value: 10.5 }], without: 2 });
    });

    it('reads a field inside a field, and only an own one', async () => {
        expect((await chart([read(RISKS)], { groupBy: 'owner.name' })).points).toEqual([{ label: 'Ana', value: 2 }, { label: 'Boris', value: 1 }, { label: null, value: 1 }]);
        expect(valueAt({}, 'constructor.name')).toBeUndefined();
        expect(valueAt({ a: 'text' }, 'a.length')).toBeUndefined();
    });

    it('shows the words it is given for a value, but never two values under one', async () => {
        const labels = [{ value: 'OPEN', label: 'Отворен' }];
        expect((await chart([read(RISKS)], { groupBy: 'status', labels })).points[0]).toEqual({ label: 'Отворен', value: 2 });
        await expect(chart([read(RISKS)], { groupBy: 'status', labels: [...labels, { value: 'IN_PROGRESS', label: 'Отворен' }] })).rejects.toThrow('may not share');
        // Nor one value under another's own name.
        await expect(chart([read(RISKS)], { groupBy: 'status', labels: [{ value: 'OPEN', label: 'In progress' }] })).rejects.toThrow('may not share');
    });

    it('adds the groups past the most it shows together, so that the total stands', async () => {
        const rows = Array.from({ length: 20 }, (_, i) => ({ c: `Group ${i}` }));
        const made = await chart([read(rows)], { groupBy: 'c' });
        expect(made.points).toHaveLength(MAX_CHART_GROUPS - 1);
        expect(made.rest).toEqual({ groups: 20 - (MAX_CHART_GROUPS - 1), value: 20 - (MAX_CHART_GROUPS - 1) });
        const share = await chart([read(rows)], { groupBy: 'c', kind: 'share' });
        expect(share.points.reduce((n, p) => n + p.value, 0) + share.rest!.value).toBe(20);
    });

    it('over time counts by period, with a zero where nothing was', async () => {
        const rows = [{ at: '2026-01-31T23:30:00.000Z' }, { at: '2026-01-02' }, { at: '2026-03-01T00:00:00Z' }, { at: null }, { at: 'soon' }];
        const made = await chart([read(rows)], { groupBy: 'at', kind: 'line', every: 'month' });
        expect(made).toMatchObject({ every: 'month', records: 3, without: 2, points: [{ label: '2026-01-01', value: 2 }, { label: '2026-02-01', value: 0 }, { label: '2026-03-01', value: 1 }] });
    });

    it('begins a week on Monday, over a year end too', async () => {
        const made = await chart([read([{ at: '2027-01-03' }, { at: '2027-01-04' }])], { groupBy: 'at', kind: 'line', every: 'week' });
        expect(made.points).toEqual([{ label: '2026-12-28', value: 1 }, { label: '2027-01-04', value: 1 }]);
    });

    it('compares the totals a result already holds, by name', async () => {
        const posture = read({ stats: { open: 4, closed: 9 } }, { tool: 'get_compliance_posture' });
        const figures = [{ field: 'stats.open', label: 'Open' }, { field: 'stats.closed', label: 'Closed' }];
        expect(await chart([posture], { from: 'get_compliance_posture', figures })).toMatchObject({ measure: 'figures', records: 0, points: [{ label: 'Open', value: 4 }, { label: 'Closed', value: 9 }] });
        await expect(chart([posture], { from: 'get_compliance_posture', figures: [...figures, { field: 'stats.made_up', label: 'X' }] })).rejects.toThrow('not a number');
    });

    it.each([
        ['a tool that returned nothing', { from: 'list_tasks', groupBy: 'status' }, 'returned nothing in this turn. These did: list_risks'],
        ['a field no record has', { groupBy: 'severity' }, 'They have: title, status, score, owner.name'],
        ['a field that holds more than one value', { groupBy: 'owner' }, 'Name a field inside it'],
        ['neither a group nor figures', {}, 'either groupBy or figures'],
        ['a line without its period', { groupBy: 'status', kind: 'line' }, 'a line needs "every"'],
        ['a figure of its own', { groupBy: 'status', points: [{ label: 'Open', value: 99 }] }, 'Unrecognized key'],
        ['no dates', { groupBy: 'status', kind: 'line', every: 'day' }, 'holds no dates'],
        ['a call that was not made', { groupBy: 'status', call: 2 }, 'was called 1 time(s)'],
    ])('is refused for %s, in words the model can act on', async (_name, args, says) => {
        await expect(chart([read(RISKS)], args)).rejects.toThrow(says);
    });

    it('never adds two currencies together', async () => {
        const deals = [{ stage: 'New', amount: '1.00', currency: 'EUR' }, { stage: 'New', amount: '1.00', currency: 'USD' }];
        await expect(chart([read(deals)], { groupBy: 'stage', sum: 'amount' })).rejects.toThrow('several currencies');
        expect((await chart([read(deals)], { groupBy: 'currency', sum: 'amount' })).points).toHaveLength(2);
        const nested = deals.map((d) => ({ stage: d.stage, value: { amount: d.amount, currency: d.currency } }));
        await expect(chart([read(nested)], { groupBy: 'stage', sum: 'value.amount' })).rejects.toThrow('several currencies');
    });

    it('is not made of an empty list, nor of a result that was no data', async () => {
        await expect(chart([read([])], { groupBy: 'status' })).rejects.toThrow('empty');
        await expect(chart([read(null)], { groupBy: 'status' })).rejects.toThrow('no such list');
        await expect(chart([read({ a: [1], b: [2] })], { groupBy: 'status' })).rejects.toThrow('Name one in "list": a, b');
        await expect(chart([], { groupBy: 'status' })).rejects.toThrow('nothing was read');
    });

    it('is of the last call of the tool, or of the one named', async () => {
        const twice = [read([{ status: 'first' }]), read([{ status: 'second' }])];
        expect((await chart(twice, { groupBy: 'status' })).points[0].label).toBe('second');
        expect((await chart(twice, { groupBy: 'status', call: 1 })).points[0].label).toBe('first');
    });
});

it('leaves a name somebody wrote in capitals as it is', () => {
    expect(wordsForCodes(['ACME', 'Contoso'])('ACME')).toBe('ACME');
    expect(wordsForCodes(['OPEN', 'IN_PROGRESS'])('IN_PROGRESS')).toBe('In progress');
});

describe('a file', () => {
    it('holds the chosen fields of every record, as the tool gave them', async () => {
        const made = await file([read(RISKS)], { columns: [{ field: 'title', header: 'Risk' }, { field: 'owner.name', header: 'Owner' }, { field: 'score', header: 'Score' }] });
        expect(made).toMatchObject({ columns: ['Risk', 'Owner', 'Score'], partial: false });
        expect(made.rows).toEqual([['A', 'Ana', 5], ['B', null, 7.1], ['C', 'Ana', 0.2], ['D', 'Boris', null]]);
    });

    it('says it is partial when it leaves records out', async () => {
        const rows = Array.from({ length: MAX_FILE_ROWS + 1 }, (_, i) => ({ n: i }));
        const made = await file([read(rows)], { columns: [{ field: 'n', header: 'N' }] });
        expect(made.rows).toHaveLength(MAX_FILE_ROWS);
        expect(made.partial).toBe(true);
    });

    it('is refused for a field that is a record of its own', async () => {
        await expect(file([read(RISKS)], { columns: [{ field: 'owner', header: 'Owner' }] })).rejects.toThrow('Name a field inside it');
    });
});

it('an answer carries only so many, and what was refused is not among them', async () => {
    const made = attachmentTools(() => [read(RISKS)]);
    const show = made.tools[0].run;
    await expect(show({ title: 'x', from: 'list_risks', kind: 'bar', groupBy: 'nope' })).rejects.toThrow();
    for (let i = 0; i < MAX_ATTACHMENTS; i += 1) await show({ title: 'x', from: 'list_risks', kind: 'bar', groupBy: 'status' });
    await expect(show({ title: 'x', from: 'list_risks', kind: 'bar', groupBy: 'status' })).rejects.toThrow('at most');
    expect(made.attachments()).toHaveLength(MAX_ATTACHMENTS);
});

describe('whether there may be more than was read', () => {
    const tool = (over: object = {}) => ({ name: 'x', description: 'Bounded by `limit` (default 50).', inputSchema: { properties: { limit: {} } }, ...over });
    const rows = (n: number) => Array.from({ length: n }, () => ({}));

    it.each([
        ['a list shorter than its limit', tool(), {}, rows(49), false],
        ['a list as long as its default', tool(), {}, rows(50), true],
        ['a list as long as it was asked to be', tool(), { limit: 10 }, rows(10), true],
        ['a list inside a result', tool(), { limit: 2 }, { summary: {}, gaps: rows(2) }, true],
        ['a next page', tool(), {}, { items: rows(1), nextCursor: 'abc' }, true],
        ['a last page', tool(), { limit: 1 }, { items: rows(1), nextCursor: null }, false],
        ['a next page said inside', tool(), {}, { items: rows(1), pageInfo: { nextCursor: 'abc' } }, true],
        ['a later page', tool(), { cursor: 'abc' }, { items: rows(1), nextCursor: null }, true],
        ['a result that says it was cut', tool(), {}, { items: rows(1), truncated: true }, true],
        ['a tool with a limit it does not state', tool({ description: 'Lists.' }), {}, rows(1), true],
        ['a tool with no limit', tool({ inputSchema: { properties: {} } }), {}, rows(900), false],
    ])('%s', (_name, of, args, data, more) => {
        expect(mayHaveMore(of, args, data)).toBe(more);
    });

    it('knows the default of each read tool that takes a limit, or the tool says itself where its list ends', () => {
        // These answer with a cursor or a flag, which is believed before any limit is.
        const SAY_IT = ['list_audit_workpapers', 'crm_list_sales_metric_records', 'crm_list_deals', 'pm_search', 'pm_list_work_items', 'pm_list_work_item_comments'];
        const unknown = [...READ_TOOLS, ...moduleReadToolsFor(['CRM', 'ERP', 'PM'])]
            .filter((t) => 'limit' in ((t.inputSchema as { properties?: object }).properties ?? {}) && defaultLimitOf(t) === null)
            .map((t) => t.name);
        expect(unknown).toEqual(SAY_IT);
    });
});

it('a turn keeps what its reads returned as data, without the label the funnel adds', () => {
    const results = turnResults();
    const tool = { name: 'list_risks', description: '(default 50)', inputSchema: { properties: { limit: {} } } };
    results.note(tool, { status: 'OPEN', limit: 200 }, `[{"a":1}]\n${provenanceContentBlock('list_risks').text}`);
    results.note(tool, { limit: 1 }, 'not data');
    expect(results.all()).toEqual([
        { tool: 'list_risks', args: { status: 'OPEN', limit: 200 }, data: [{ a: 1 }], mayBeMore: false, filtered: true },
        { tool: 'list_risks', args: { limit: 1 }, data: null, mayBeMore: false, filtered: false },
    ]);
});
