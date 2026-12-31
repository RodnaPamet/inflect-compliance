/**
 * The PM list's placement rules (Islestone module A3): the query string the
 * filters become, whether a changed row still belongs in a loaded list, and
 * where `placeRow` puts it. Pure, so the optimistic views agree with the
 * server's answer that replaces them.
 */
import { clientOrdered, compareRows, filtersByReviewer, listQueryString, normaliseFilters, rowBelongs, waitsOnMe } from '@/components/pm/work-items/data/list-filters';
import { placeRow, removeRowFromPages } from '@/components/pm/work-items/data/work-item-cache';
import type { WorkItemPage, WorkItemRow } from '@/lib/pm/work-items/types';

function row(id: string, sortKey: string, over: Partial<WorkItemRow> = {}): WorkItemRow {
    return {
        id,
        key: `WEB-${id}`,
        number: 1,
        title: id,
        projectId: 'p',
        teamId: 't',
        typeId: 'ty',
        stateId: 's-todo',
        stateCategory: 'UNSTARTED',
        priority: 'NONE',
        assigneeId: null,
        createdByUserId: 'u',
        parentId: null,
        cycleId: null, milestoneId: null,
        sortKey,
        startDate: null,
        dueDate: null,
        version: 1,
        labelIds: [],
        createdAt: '2026-12-18T10:00:00.000Z',
        updatedAt: '2026-12-18T10:00:00.000Z',
        ...over,
    };
}

const ids = (pages: WorkItemPage[]) => pages.flatMap((p) => p.items.map((r) => r.id));

describe('the PM list filters', () => {
    it('drops empty values and writes keys in a fixed order, so equal filters are one cache key', () => {
        expect(normaliseFilters({ q: '  ', stateCategory: 'DONE' })).toEqual({ stateCategory: 'DONE' });
        expect(listQueryString({ q: 'x', projectId: 'p' }, { limit: '50' })).toBe('projectId=p&q=x&limit=50');
        expect(listQueryString({ projectId: 'p', q: 'x' }, { limit: '50' })).toBe('projectId=p&q=x&limit=50');
    });

    it('decides membership where the row carries the facet, and says unknown where only the server can', () => {
        expect(rowBelongs({ stateCategory: 'DONE' }, row('a', 'a0'))).toBe('no');
        expect(rowBelongs({ assigneeId: 'none' }, row('a', 'a0'))).toBe('yes');
        expect(rowBelongs({ assigneeId: 'u-ana' }, row('a', 'a0'))).toBe('no');
        expect(rowBelongs({ labelId: 'l1,l2' }, row('a', 'a0', { labelIds: ['l2'] }))).toBe('yes');
        expect(rowBelongs({ q: 'footer' }, row('a', 'a0'))).toBe('unknown');
        expect(rowBelongs({ watching: 'me' }, row('a', 'a0'))).toBe('unknown');
        // A6c: a cycle the row is or is not in decides; `current` is the server's.
        expect(rowBelongs({ cycleId: 'none' }, row('a', 'a0'))).toBe('yes');
        expect(rowBelongs({ cycleId: 'cy-1' }, row('a', 'a0', { cycleId: 'cy-1' }))).toBe('yes');
        expect(rowBelongs({ cycleId: 'cy-2,none' }, row('a', 'a0', { cycleId: 'cy-1' }))).toBe('no');
        expect(rowBelongs({ cycleId: 'current' }, row('a', 'a0', { cycleId: 'cy-1' }))).toBe('unknown');
        expect(listQueryString({ cycleId: 'current,none', projectId: 'p' })).toBe('projectId=p&cycleId=current%2Cnone');
        // A7b: a milestone the row is or is not aimed at decides.
        expect(rowBelongs({ milestoneId: 'none' }, row('a', 'a0'))).toBe('yes');
        expect(rowBelongs({ milestoneId: 'm-1' }, row('a', 'a0', { milestoneId: 'm-1' }))).toBe('yes');
        expect(rowBelongs({ milestoneId: 'm-2,none' }, row('a', 'a0', { milestoneId: 'm-1' }))).toBe('no');
        expect(listQueryString({ milestoneId: 'm-1,none', projectId: 'p' })).toBe('projectId=p&milestoneId=m-1%2Cnone');
        // A10a: the person the row waits on decides, `none` for nobody.
        expect(rowBelongs({ waitingOnId: 'none' }, row('a', 'a0'))).toBe('yes');
        expect(rowBelongs({ waitingOnId: 'u-bob,none' }, row('a', 'a0', { waitingOnUserId: 'u-bob' }))).toBe('yes');
        expect(rowBelongs({ waitingOnId: 'none' }, row('a', 'a0', { waitingOnUserId: 'u-bob' }))).toBe('no');
        expect(rowBelongs({ waitingOnId: 'u-ana' }, row('a', 'a0', { waitingOnUserId: 'u-bob' }))).toBe('no');
        expect(listQueryString({ waitingOnId: 'u-bob,none', projectId: 'p' })).toBe('projectId=p&waitingOnId=u-bob%2Cnone');
        // A12a: `me` names the caller only the server knows, so the row keeps its place.
        expect(rowBelongs({ waitingOnId: 'me' }, row('a', 'a0', { waitingOnUserId: 'u-bob' }))).toBe('unknown');
        expect(rowBelongs({ waitingOnId: 'me', stateCategory: 'DONE' }, row('a', 'a0'))).toBe('no');
        expect(waitsOnMe({ waitingOnId: 'u-ada,me' })).toBe(true);
        expect(waitsOnMe({ waitingOnId: 'u-ada' })).toBe(false);
        expect(waitsOnMe({})).toBe(false);
        // A13d: reviewers are not on the row, so the server decides; the row keeps its place.
        expect(rowBelongs({ reviewerId: 'me' }, row('a', 'a0'))).toBe('unknown');
        expect(rowBelongs({ reviewerId: 'u-bob', stateCategory: 'DONE' }, row('a', 'a0'))).toBe('no');
        expect(listQueryString({ reviewerId: 'u-bob,me', projectId: 'p' })).toBe('projectId=p&reviewerId=u-bob%2Cme');
        expect(filtersByReviewer({ reviewerId: 'me' })).toBe(true);
        expect(filtersByReviewer({ waitingOnId: 'me' })).toBe(false);
        // 6.3b: the row's agent decides, `any` for some agent and `none` for no agent; a row that came without the answer keeps its place.
        const delegate = { agentId: 'ag-1', name: 'Nightly', status: null };
        const [handed, nobodys] = [row('a', 'a0', { delegate }), row('a', 'a0', { delegate: null })];
        expect(['any', 'none', 'ag-1', 'ag-2', 'ag-2,none', 'any,none'].map((f) => rowBelongs({ delegate: f }, handed))).toEqual(['yes', 'no', 'yes', 'no', 'no', 'yes']);
        expect(['any', 'none', 'ag-1', 'ag-1,none'].map((f) => rowBelongs({ delegate: f }, nobodys))).toEqual(['no', 'yes', 'no', 'yes']);
        expect(rowBelongs({ delegate: 'none' }, row('a', 'a0'))).toBe('unknown');
        expect(rowBelongs({}, row('a', 'a0'))).toBe('yes');
        expect(listQueryString({ delegate: 'ag-1,none', projectId: 'p' })).toBe('projectId=p&delegate=ag-1%2Cnone');
        // Whom an agent asks is the server's to say.
        expect(rowBelongs({ agentAsks: 'me' }, handed)).toBe('unknown');
        // A facet that fails decides, whatever the client cannot tell.
        expect(rowBelongs({ q: 'footer', stateCategory: 'DONE' }, row('a', 'a0'))).toBe('no');
    });

    it('writes field conditions as cf.<id> in id order, and leaves the decision to the server (A5c2)', () => {
        const f = normaliseFilters({ customFields: { zf: 'x', af: '', mf: 'o1' } });
        expect(f.customFields).toEqual({ mf: 'o1', zf: 'x' });
        expect(Object.keys(f.customFields ?? {})).toEqual(['mf', 'zf']);
        expect(listQueryString({ projectId: 'p', customFields: { zf: 'x', mf: 'o1' } }, {})).toBe('projectId=p&cf.mf=o1&cf.zf=x');
        expect(normaliseFilters({ customFields: { af: '' } }).customFields).toBeUndefined();
        expect(rowBelongs({ customFields: { mf: 'o1' } }, row('a', 'a0'))).toBe('unknown');
        expect(rowBelongs({ customFields: { mf: 'o1' }, stateCategory: 'DONE' }, row('a', 'a0'))).toBe('no');
    });

    it('places rows itself only in the manual order and in recently changed first', () => {
        expect(clientOrdered(undefined)).toBe(true);
        expect(clientOrdered('manual')).toBe(true);
        expect(clientOrdered('updated')).toBe(true);
        expect(clientOrdered('updated', 'asc')).toBe(false);
        for (const order of ['created', 'due', 'priority', 'key', 'cf:f1', 'asked']) expect(clientOrdered(order)).toBe(false);
        const older = row('a', 'a9', { updatedAt: '2026-12-18T10:00:00.000Z' });
        const newer = row('b', 'a0', { updatedAt: '2026-12-19T10:00:00.000Z' });
        expect(compareRows('updated', newer, older)).toBeLessThan(0);
        expect(compareRows('manual', newer, older)).toBeLessThan(0);
        expect(compareRows('priority', newer, older)).toBe(0);
    });
});

describe('placeRow', () => {
    const pages: WorkItemPage[] = [{ items: [row('a', 'a0'), row('c', 'a2')], pageInfo: { hasNextPage: false } }];

    it('puts a row at its sort key, byte-wise', () => {
        expect(ids(placeRow(pages, {}, row('b', 'a1')))).toEqual(['a', 'b', 'c']);
        // Upper case sorts before lower case under COLLATE "C".
        expect(ids(placeRow(pages, {}, row('z', 'Z9')))).toEqual(['z', 'a', 'c']);
    });

    it('moves a changed row and takes it out of a list it no longer matches', () => {
        expect(ids(placeRow(pages, {}, row('a', 'a3')))).toEqual(['c', 'a']);
        expect(ids(placeRow(pages, { stateCategory: 'UNSTARTED' }, row('a', 'a0', { stateCategory: 'DONE' })))).toEqual(['c']);
    });

    it('keeps an unknown row where it was, and adds no unknown row', () => {
        expect(ids(placeRow(pages, { q: 'x' }, row('a', 'a9')))).toEqual(['a', 'c']);
        expect(ids(placeRow(pages, { q: 'x' }, row('n', 'a1')))).toEqual(['a', 'c']);
    });

    it('keeps the agent the list knew when a row comes without one, and takes a new answer (6.3b)', () => {
        const delegate = { agentId: 'ag-1', name: 'Nightly', status: 'ACTIVE' as const };
        const held: WorkItemPage[] = [{ items: [row('a', 'a0', { delegate })], pageInfo: { hasNextPage: false } }];
        expect(placeRow(held, {}, row('a', 'a0'))[0]!.items[0]!.delegate).toEqual(delegate);
        expect(placeRow(held, {}, row('a', 'a0', { delegate: null }))[0]!.items[0]!.delegate).toBeNull();
        expect(ids(placeRow(held, { delegate: 'any' }, row('a', 'a0', { delegate: null })))).toEqual([]);
    });

    it('leaves a row past the last loaded one for the next page to bring', () => {
        const more: WorkItemPage[] = [{ items: [row('a', 'a0')], pageInfo: { hasNextPage: true, nextCursor: 'x' } }];
        expect(ids(placeRow(more, {}, row('z', 'b0')))).toEqual(['a']);
    });

    it('keeps a row in place in an order only the server can evaluate', () => {
        expect(ids(placeRow(pages, { order: 'priority' }, row('a', 'a9', { priority: 'URGENT' })))).toEqual(['a', 'c']);
        expect(ids(placeRow(pages, { order: 'priority' }, row('n', 'a1')))).toEqual(['a', 'c']);
    });

    it('keeps the field values a write answer does not carry', () => {
        const held: WorkItemPage[] = [{ items: [row('a', 'a0', { customFields: { f1: 'x' } })], pageInfo: { hasNextPage: false } }];
        const placed = placeRow(held, {}, row('a', 'a0', { title: 'renamed' }));
        expect(placed[0]?.items[0]?.title).toBe('renamed');
        expect(placed[0]?.items[0]?.customFields).toEqual({ f1: 'x' });
    });

    it("keeps the count of an item's files a write answer does not carry, and takes one it does", () => {
        const held: WorkItemPage[] = [{ items: [row('a', 'a0', { attachmentCount: 2 })], pageInfo: { hasNextPage: false } }];
        expect(placeRow(held, {}, row('a', 'a0', { title: 'renamed' }))[0]?.items[0]).toMatchObject({ title: 'renamed', attachmentCount: 2 });
        expect(placeRow(held, {}, row('a', 'a0', { attachmentCount: 0 }))[0]?.items[0]?.attachmentCount).toBe(0);
    });

    it('removes a row from every page', () => {
        expect(ids(removeRowFromPages(pages, 'a'))).toEqual(['c']);
    });
});
