/**
 * Which records an answer may link (Islestone module 6.4b): those a tool
 * returned in this turn, found in the answer's text by the key or name that
 * tool gave them, and told to the browser by kind, id and key alone.
 */
import { MAX_ANSWER_RECORDS, recordsNamedIn, wordsIn, type ModuleReads } from '@/app-layer/ai/assistant/records';
import { moduleReadLog } from '@/app-layer/ai/assistant/module-reads';
import { provenanceContentBlock } from '@/lib/agentic/content-provenance';
import type { ModuleSeenRecord } from '@/lib/modules/assistant-types';

const id = (n: number): string => `c${String(n).padStart(24, '0')}`;
const item = (n: number, ref = `ENG-${n}`): ModuleSeenRecord => ({ kind: 'work-item', id: id(n), ref });
const project = (n: number, ref: string, name: string): ModuleSeenRecord => ({ kind: 'project', id: id(n), ref, name });
const pm = (seen: ModuleSeenRecord[], list: string | null = null): ModuleReads[] => [{ module: 'PM', seen, list }];
const named = (answer: string, seen: ModuleSeenRecord[]): string[] => recordsNamedIn(answer, pm(seen)).flatMap((r) => r.items.map((i) => i.ref));

describe('a word in an answer', () => {
    it.each([
        ['a sentence around it', 'See ENG-1, please.', ['ENG-1']],
        ['the marks a model writes with', '**ENG-1** (`ENG-1`) "ENG-1"', ['ENG-1', 'ENG-1', 'ENG-1']],
        ['a longer key', 'ENG-12 and ENG-120', []],
        ['another prefix that ends like it', 'XENG-1, X-ENG-1', []],
        ['a word that goes on after it', 'ENG-1a, ENG-1-2', []],
        ['a Bulgarian sentence', 'Виж ENG-1. неENG-1', ['ENG-1']],
        ['a small letter', 'eng-1', []],
    ])('is found whole: %s', (_name, text, found) => {
        expect(wordsIn(text, ['ENG-1']).map((w) => w.word)).toEqual(found);
    });

    it('is the longer of two that begin together, and is taken as it is written', () => {
        expect(wordsIn('Portal 2 (beta) and Portal', ['Portal', 'Portal 2 (beta)', 'a.b']).map((w) => w.word)).toEqual(['Portal 2 (beta)', 'Portal']);
        expect(wordsIn('acb', ['a.b'])).toEqual([]);
        expect(wordsIn('anything', ['', 'absent'])).toEqual([]);
    });
});

describe('the records of an answer', () => {
    it('are the ones it names, once each, in its order', () => {
        expect(named('ENG-3 waits for ENG-1, so do ENG-3 first.', [item(1), item(2), item(3)])).toEqual(['ENG-3', 'ENG-1']);
    });

    it('are none that no tool returned', () => {
        expect(named('ENG-9 is late.', [item(1)])).toEqual([]);
        expect(recordsNamedIn('ENG-9 is late.', [])).toEqual([]);
    });

    it('are a project by its name or its key, but not by the key of one of its items', () => {
        const portal = project(1, 'ENG', 'Client portal');
        expect(named('The client portal is Client portal.', [portal])).toEqual(['ENG']);
        expect(named('ENG has two.', [portal])).toEqual(['ENG']);
        expect(named('ENG-4 is late.', [portal, item(4)])).toEqual(['ENG-4']);
        // A name of one or two letters is in any sentence.
        expect(named('Plan A is late.', [project(2, 'PLA', 'A')])).toEqual([]);
        // Two of one name cannot be told apart, so neither is left out.
        expect(named('Client portal', [portal, project(3, 'OLD', 'Client portal')])).toEqual(['ENG', 'OLD']);
    });

    it('carry no name', () => {
        const told = recordsNamedIn('Client portal: ENG-4', pm([project(1, 'ENG', 'Client portal'), item(4)], '/pm/work-items'));
        expect(told).toEqual([
            { module: 'PM', items: [{ kind: 'project', id: id(1), ref: 'ENG' }, { kind: 'work-item', id: id(4), ref: 'ENG-4' }], list: '/pm/work-items' },
        ]);
        expect(JSON.stringify(told)).not.toContain('Client portal');
    });

    it('are the first twenty, however many it names', () => {
        const many = Array.from({ length: 30 }, (_, i) => item(i + 1));
        const refs = named(many.map((r) => r.ref).join(', '), many);
        expect(refs).toEqual(many.slice(0, 20).map((r) => r.ref));
        expect(MAX_ANSWER_RECORDS).toBe(20);
    });

    it('leave out a module with neither a record nor a list', () => {
        expect(recordsNamedIn('Nothing.', pm([item(1)]))).toEqual([]);
        expect(recordsNamedIn('Nothing.', pm([item(1)], '/pm/work-items'))).toEqual([{ module: 'PM', items: [], list: '/pm/work-items' }]);
    });
});

describe('what the tools returned', () => {
    /** A result as the funnel hands it to the model. */
    const raw = (tool: string, data: unknown): string => `${JSON.stringify(data, null, 2)}\n${provenanceContentBlock(tool).text}`;
    const logOf = (...calls: [tool: string, args: unknown, raw: string][]) => {
        const log = moduleReadLog();
        for (const call of calls) log.note(...call);
        return log.reads();
    };
    const items = (...ns: number[]) => ({ items: ns.map((n) => ({ id: id(n), key: `ENG-${n}`, projectId: id(100), title: `See ENG-99` })) });

    it('is read from its fields, never from a text in them', () => {
        expect(logOf(['pm_list_work_items', {}, raw('pm_list_work_items', items(1, 2))])).toEqual(pm([item(1), item(2)], '/pm/work-items'));
    });

    it('is nothing of another product\'s tool, and nothing that is not data', () => {
        expect(logOf(['list_tasks', {}, raw('list_tasks', items(1))])).toEqual([]);
        expect(logOf(['pm_get_work_item', {}, 'the item is ENG-1'])).toEqual(pm([]));
        expect(logOf(['pm_get_work_item', {}, raw('pm_get_work_item', null)])).toEqual(pm([]));
    });

    it('has the list last read, whatever was read before it or since', () => {
        const [read] = logOf(
            ['pm_list_work_items', { due: 'overdue' }, raw('pm_list_work_items', items(1))],
            ['pm_list_work_items', { priority: 'HIGH' }, raw('pm_list_work_items', items(2))],
            ['pm_get_work_item', { workItem: 'ENG-3' }, raw('pm_get_work_item', { id: id(3), key: 'ENG-3' })],
        );
        expect(read).toMatchObject({ seen: [item(1), item(2), item(3)], list: '/pm/work-items?priority=HIGH' });
    });

    it('has no list where the last one read has no page, though an earlier one had', () => {
        const [read] = logOf(
            ['pm_list_work_items', { due: 'overdue' }, raw('pm_list_work_items', items(1))],
            ['pm_list_work_items', { parentId: id(1) }, raw('pm_list_work_items', items(2))],
        );
        expect(read!.list).toBeNull();
    });
});
