/**
 * The PM list's placement rules (Islestone module A3): the query string the
 * filters become, whether a changed row still belongs in a loaded list, and
 * where `placeRow` puts it. Pure, so the optimistic views agree with the
 * server's answer that replaces them.
 */
import { listQueryString, normaliseFilters, rowBelongs } from '@/components/pm/work-items/data/list-filters';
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
        // A facet that fails decides, whatever the client cannot tell.
        expect(rowBelongs({ q: 'footer', stateCategory: 'DONE' }, row('a', 'a0'))).toBe('no');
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

    it('leaves a row past the last loaded one for the next page to bring', () => {
        const more: WorkItemPage[] = [{ items: [row('a', 'a0')], pageInfo: { hasNextPage: true, nextCursor: 'x' } }];
        expect(ids(placeRow(more, {}, row('z', 'b0')))).toEqual(['a']);
    });

    it('removes a row from every page', () => {
        expect(ids(removeRowFromPages(pages, 'a'))).toEqual(['c']);
    });
});
