/**
 * Who hears a PM change notice: each kind asks its own domain's `view` key and,
 * where the notice names a project, that the viewer sees that project; a
 * person's own notices reach that person alone.
 */
import { noticeReaches, pmNoticeKeysOf, type NoticeViewer, type PmNoticeKeys } from '@/lib/pm/live/notice-filter';
import type { ChangeNotice } from '@/lib/pm/live/notice-schema';

const NO_KEYS: PmNoticeKeys = { work_items: false, projects: false, cycles: false, views: false, pages: false, checklists: false, automations: false };
const ALL_KEYS: PmNoticeKeys = { work_items: true, projects: true, cycles: true, views: true, pages: true, checklists: true, automations: true };

const viewer = (keys: PmNoticeKeys, projectIds?: string[]): NoticeViewer => ({ userId: 'u1', keys, visibility: projectIds ? { kind: 'GRANTED', projectIds } : { kind: 'ALL' } });
const only = (key: keyof PmNoticeKeys) => ({ ...NO_KEYS, [key]: true });
const without = (key: keyof PmNoticeKeys) => ({ ...ALL_KEYS, [key]: false });

/** Every kind naming a project, by the key it is judged by. */
const IN_A_PROJECT: [keyof PmNoticeKeys, ChangeNotice][] = [
    ['work_items', { kind: 'workItem', op: 'upsert', id: 'w1', projectId: 'p1', version: 2 }],
    ['work_items', { kind: 'workItemOrder', id: 'w1', projectId: 'p1' }],
    ['work_items', { kind: 'workItemPart', id: 'w1', projectId: 'p1', part: 'comments' }],
    ['work_items', { kind: 'resync', projectId: 'p1' }],
    ['projects', { kind: 'project', op: 'upsert', id: 'p1', version: 2 }],
    ['projects', { kind: 'milestone', op: 'upsert', id: 'm1', projectId: 'p1' }],
    ['pages', { kind: 'pageTree', projectId: 'p1' }],
    ['checklists', { kind: 'checklist', op: 'upsert', id: 'c1', projectId: 'p1' }],
    ['checklists', { kind: 'checklistRecord', op: 'upsert', id: 'r1', projectId: 'p1', version: 2 }],
    ['automations', { kind: 'automationRule', id: 'a1', projectId: 'p1' }],
] as unknown as [keyof PmNoticeKeys, ChangeNotice][];

/** Every kind about the workspace, by the key it is judged by. */
const OF_THE_WORKSPACE: [keyof PmNoticeKeys, ChangeNotice][] = [
    ['cycles', { kind: 'cycle', op: 'upsert', id: 'y1' }],
    ['views', { kind: 'savedView', op: 'upsert', id: 'v1' }],
    ['pages', { kind: 'page', op: 'move', pageId: 'g1' }],
    ['pages', { kind: 'pageTree' }],
    ['checklists', { kind: 'checklist', op: 'upsert', id: 'c1' }],
    ['automations', { kind: 'automationRule', id: 'a1' }],
] as unknown as [keyof PmNoticeKeys, ChangeNotice][];

describe('a notice about a project', () => {
    it.each(IN_A_PROJECT)('asks %s.view and that the project is seen: %j', (key, notice) => {
        expect(noticeReaches(notice, viewer(only(key)))).toBe(true);
        expect(noticeReaches(notice, viewer(only(key), ['p0', 'p1']))).toBe(true);
        expect(noticeReaches(notice, viewer(only(key), ['p2']))).toBe(false);
        expect(noticeReaches(notice, viewer(without(key)))).toBe(false);
    });

    it('about a moved work item reaches a viewer of either project', () => {
        const moved: ChangeNotice = { kind: 'workItem', op: 'upsert', id: 'w1', projectId: 'p2', fromProjectId: 'p1', version: 3 };
        expect(noticeReaches(moved, viewer(ALL_KEYS, ['p1']))).toBe(true);
        expect(noticeReaches(moved, viewer(ALL_KEYS, ['p2']))).toBe(true);
        expect(noticeReaches(moved, viewer(ALL_KEYS, ['p3']))).toBe(false);
    });
});

describe('a notice about the workspace', () => {
    it.each(OF_THE_WORKSPACE)('asks %s.view alone, whatever projects are seen: %j', (key, notice) => {
        expect(noticeReaches(notice, viewer(only(key), []))).toBe(true);
        expect(noticeReaches(notice, viewer(without(key)))).toBe(false);
    });

    it("about a person's own saved view reaches that person alone", () => {
        const own = (userId: string): ChangeNotice => ({ kind: 'savedView', op: 'upsert', id: 'v1', userId });
        expect(noticeReaches(own('u1'), viewer(only('views')))).toBe(true);
        expect(noticeReaches(own('u2'), viewer(ALL_KEYS))).toBe(false);
    });
});

describe("a person's own notices", () => {
    it.each(['access', 'notification'] as const)('%s reaches that person whatever keys they hold, and nobody else', (kind) => {
        expect(noticeReaches({ kind, userId: 'u1' }, viewer(NO_KEYS, []))).toBe(true);
        expect(noticeReaches({ kind, userId: 'u2' }, viewer(ALL_KEYS))).toBe(false);
    });
});

it('never writes a kind this server does not know', () => {
    expect(noticeReaches({ kind: 'invoice', id: 'i1', userId: 'u1', projectId: 'p1' } as unknown as ChangeNotice, viewer(ALL_KEYS))).toBe(false);
});

describe('the keys read from a permission set', () => {
    it('are each domain’s own view, held only when it is exactly true', () => {
        expect(pmNoticeKeysOf({ pm_work_items: { view: true }, pm_projects: { view: false }, pm_cycles: { manage: true }, pm_views: { view: 'true' }, pm_pages: { view: true }, tasks: { view: true } })).toEqual({ ...NO_KEYS, work_items: true, pages: true });
    });

    it.each([[null], [undefined], [{}]])('are none for %p', (permissions) => {
        expect(pmNoticeKeysOf(permissions)).toEqual(NO_KEYS);
    });
});

describe('a guest of a project (8.4f)', () => {
    // With every key, so that what is said here is the project's part alone; a guest holds neither cycles nor views.
    const guest: NoticeViewer = { userId: 'u1', keys: ALL_KEYS, visibility: { kind: 'GRANTED', projectIds: ['p1'], projectsOnly: true } };

    it.each(IN_A_PROJECT)('hears of their project (%s): %j', (_key, notice) => {
        expect(noticeReaches(notice, guest)).toBe(true);
    });

    it.each(OF_THE_WORKSPACE.filter(([key]) => key !== 'cycles'))('hears nothing that belongs to no project (%s): %j', (_key, notice) => {
        expect(noticeReaches(notice, guest)).toBe(false);
        expect(noticeReaches(notice, viewer(ALL_KEYS, ['p1']))).toBe(true);
    });
});
