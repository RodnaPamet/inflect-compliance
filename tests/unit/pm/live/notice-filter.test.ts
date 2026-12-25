/**
 * Who hears a PM change notice (Islestone; module map, F2d; the filter's half of
 * Islestone's `tests/unit/live/notice-schema-and-filter.test.ts`, same licensor;
 * its owner decisions 424 and 428): a table of kinds, keys and visibility, by the
 * person's role within the module. A notice carries ids alone, and even an id
 * tells that something happened, so a kind reaches only who may read its record.
 * The schema's half is `collector.test.ts`.
 */
import { pmPermissionsForRole } from '@/lib/modules/pm/contract/roles';
import { noticeReaches, pmNoticeKeysOf, type NoticeViewer, type PmNoticeKeys } from '@/lib/pm/live/notice-filter';
import { CHANGE_NOTICE_KINDS, type ChangeNotice, type ChangeNoticeKind } from '@/lib/pm/live/notice-schema';

const ONE_OF_EACH: { [K in ChangeNoticeKind]: Extract<ChangeNotice, { kind: K }> } = {
    access: { kind: 'access', userId: 'u1' },
    page: { kind: 'page', op: 'move', pageId: 'pg1' },
    workItem: { kind: 'workItem', op: 'upsert', id: 'w1', projectId: 'p1', version: 3 },
    workItemOrder: { kind: 'workItemOrder', id: 'w1', projectId: 'p1' },
    workItemPart: { kind: 'workItemPart', id: 'w1', projectId: 'p1', part: 'comments' },
    resync: { kind: 'resync', projectId: 'p1' },
    project: { kind: 'project', op: 'upsert', id: 'p1', version: 2 },
    cycle: { kind: 'cycle', op: 'delete', id: 'c1' },
    milestone: { kind: 'milestone', op: 'upsert', id: 'm1', projectId: 'p1' },
    savedView: { kind: 'savedView', op: 'upsert', id: 'v1', userId: 'u1' },
    notification: { kind: 'notification', userId: 'u1' },
    pageTree: { kind: 'pageTree', projectId: 'p1' },
    checklist: { kind: 'checklist', op: 'upsert', id: 'cl1', projectId: 'p1' },
    checklistRecord: { kind: 'checklistRecord', op: 'upsert', id: 'cw1', projectId: 'p1', version: 2 },
    automationRule: { kind: 'automationRule', id: 'ar1', projectId: 'p1' },
};

type Role = Parameters<typeof pmPermissionsForRole>[0];
const viewer = (role: Role, over: Partial<NoticeViewer> = {}): NoticeViewer => ({
    userId: 'u1',
    keys: pmNoticeKeysOf(pmPermissionsForRole(role)),
    visibility: role === 'GUEST' ? { kind: 'GRANTED', projectIds: [] } : { kind: 'ALL' },
    ...over,
});
/** The kinds of `ONE_OF_EACH` that reach this viewer. */
const heard = (v: NoticeViewer) => CHANGE_NOTICE_KINDS.filter((kind) => noticeReaches(ONE_OF_EACH[kind], v));

it('a person hears their own access and bell notices, and nobody else hears them', () => {
    for (const role of ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER', 'GUEST'] as const) {
        for (const kind of ['access', 'notification'] as const) {
            expect([role, kind, noticeReaches({ kind, userId: 'u1' }, viewer(role)), noticeReaches({ kind, userId: 'u2' }, viewer(role))]).toEqual([role, kind, true, false]);
        }
    }
});

it('a guest, who holds no key and sees no project yet, hears nothing else', () => {
    expect(heard(viewer('GUEST'))).toEqual(['access', 'notification']);
});

it.each(['OWNER', 'ADMIN', 'MEMBER'] as const)('a module %s hears every kind of a project they see', (role) => {
    expect(heard(viewer(role))).toEqual(CHANGE_NOTICE_KINDS);
});

it("a viewer hears them too but an automation rule's, which they may not read (its decision 616)", () => {
    expect(heard(viewer('VIEWER'))).toEqual(CHANGE_NOTICE_KINDS.filter((kind) => kind !== 'automationRule'));
});

it('each kind needs the read key of its own record, and only that one', () => {
    const kindsOf: Record<keyof PmNoticeKeys, ChangeNoticeKind[]> = {
        work_items: ['workItem', 'workItemOrder', 'workItemPart', 'resync'],
        projects: ['project', 'milestone'],
        cycles: ['cycle'],
        views: ['savedView'],
        pages: ['page', 'pageTree'],
        checklists: ['checklist', 'checklistRecord'],
        automations: ['automationRule'],
    };
    const all = pmNoticeKeysOf(pmPermissionsForRole('OWNER'));
    for (const [key, kinds] of Object.entries(kindsOf)) {
        const without = viewer('OWNER', { keys: { ...all, [key]: false } });
        expect([key, heard(without)]).toEqual([key, CHANGE_NOTICE_KINDS.filter((kind) => !kinds.includes(kind))]);
    }
});

describe('where only some projects may be seen', () => {
    const granted = viewer('OWNER', { visibility: { kind: 'GRANTED', projectIds: ['p2'] } });

    it("a project's notices reach only who sees it", () => {
        expect(heard(granted)).toEqual(['access', 'page', 'cycle', 'savedView', 'notification']);
        for (const notice of [
            { ...ONE_OF_EACH.workItem, projectId: 'p2' },
            { ...ONE_OF_EACH.project, id: 'p2' },
            { ...ONE_OF_EACH.milestone, projectId: 'p2' },
            { ...ONE_OF_EACH.checklistRecord, projectId: 'p2' },
        ]) {
            expect([notice.kind, noticeReaches(notice, granted)]).toEqual([notice.kind, true]);
        }
    });

    it('a moved item reaches who sees either project', () => {
        const from = (fromProjectId: string) => noticeReaches({ ...ONE_OF_EACH.workItem, projectId: 'p3', fromProjectId }, granted);
        expect([from('p2'), from('p1')]).toEqual([true, false]);
    });

    it("the workspace's own pages, checklists and rules are in no project and reach every reader", () => {
        expect(noticeReaches({ kind: 'pageTree' }, granted)).toBe(true);
        expect(noticeReaches({ kind: 'checklist', op: 'upsert', id: 'cl2' }, granted)).toBe(true);
        expect(noticeReaches({ kind: 'automationRule', id: 'ar2' }, granted)).toBe(true);
    });
});

it("a personal saved view's notice reaches its owner alone, a shared one every reader", () => {
    expect(noticeReaches({ kind: 'savedView', op: 'upsert', id: 'v', userId: 'u2' }, viewer('OWNER'))).toBe(false);
    expect(noticeReaches({ kind: 'savedView', op: 'upsert', id: 'v' }, viewer('MEMBER'))).toBe(true);
});

it('a kind this server does not know reaches nobody', () => {
    expect(noticeReaches({ kind: 'salary', userId: 'u1' } as unknown as ChangeNotice, viewer('OWNER'))).toBe(false);
});

it('a permission set without the module grants no key', () => {
    for (const none of [null, undefined, {}, { pm_work_items: { view: 'yes' } }]) expect(Object.values(pmNoticeKeysOf(none)).some(Boolean)).toBe(false);
});
