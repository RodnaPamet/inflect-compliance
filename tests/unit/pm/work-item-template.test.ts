/**
 * The ONE projection from a PM item template to a create (Islestone module
 * A7c1), the template's request schemas, and (A7c2) a project template's
 * content document. Islestone's
 * `tests/unit/domain/work-item-template.test.ts`, same licensor, without the
 * goal and the estimate, which arrive with their parts.
 */
import { templateToCreateInput, type TemplateItemSource, type TemplateUseContext } from '@/app-layer/domain/pm/work-item-template';
import {
    CreateWorkItemTemplateSchema,
    ProjectTemplateContentSchema,
    SaveProjectTemplateSchema,
    UpdateProjectTemplateSchema,
    UpdateWorkItemTemplateSchema,
} from '@/app-layer/schemas/pm/template.schemas';
import { CreateProjectSchema } from '@/app-layer/schemas/pm/work-config.schemas';
import { CreateWorkItemSchema } from '@/app-layer/schemas/pm/work-item.schemas';

const TODAY = new Date('2026-11-20T00:00:00.000Z');

const source: TemplateItemSource = {
    templateId: 't1',
    title: 'Release checklist',
    description: 'Steps',
    typeId: 'type-task',
    priority: 'HIGH',
    labelIds: ['l-live', 'l-gone'],
    assigneeId: 'u-left',
    dueInDays: 3,
    customFields: { 'f-select': 'o-live', 'f-multi': ['o-live', 'o-archived'], 'f-person': 'u-here', 'f-archived': 'x', 'f-text': 'hello' },
    subItems: [{ title: 'Tag' }, { title: 'Announce' }],
};

const use: TemplateUseContext = {
    today: TODAY,
    usableLabelIds: new Set(['l-live']),
    activeMemberIds: new Set(['u-here']),
    liveFields: new Map([
        ['f-select', { type: 'SELECT', liveOptionIds: new Set(['o-live']) }],
        ['f-multi', { type: 'MULTI_SELECT', liveOptionIds: new Set(['o-live']) }],
        ['f-person', { type: 'PERSON', liveOptionIds: new Set<string>() }],
        ['f-text', { type: 'TEXT', liveOptionIds: new Set<string>() }],
    ]),
};

describe('templateToCreateInput', () => {
    it('takes the template, dates the due date from today, and names what no longer fits', () => {
        const p = templateToCreateInput(source, {}, use);
        expect(p).toMatchObject({
            title: 'Release checklist',
            description: 'Steps',
            typeId: 'type-task',
            priority: 'HIGH',
            labelIds: ['l-live'],
            assigneeId: null,
            dueDate: '2026-11-23',
            milestoneId: null,
            customFields: { 'f-select': 'o-live', 'f-person': 'u-here', 'f-text': 'hello' },
            subItems: [{ title: 'Tag' }, { title: 'Announce' }],
        });
        expect(p.skipped.sort()).toEqual(['assignee:u-left', 'field:f-archived', 'field:f-multi', 'label:l-gone']);
    });

    it('lets the request win for every field it names, and skips nothing it replaced', () => {
        const p = templateToCreateInput(
            source,
            {
                title: 'Mine',
                description: null,
                typeId: 'type-bug',
                priority: 'LOW',
                labelIds: [],
                assigneeId: 'u-here',
                dueDate: null,
                milestoneId: 'm1',
                customFields: { 'f-multi': ['o-live'] },
            },
            use,
        );
        expect(p).toMatchObject({ title: 'Mine', description: null, typeId: 'type-bug', priority: 'LOW', labelIds: [], assigneeId: 'u-here', dueDate: null, milestoneId: 'm1' });
        expect(p.customFields['f-multi']).toEqual(['o-live']);
        expect(p.skipped.sort()).toEqual(['field:f-archived']);
    });

    it('a person value of someone gone, a select of an archived option and an empty multi-select are skipped', () => {
        const p = templateToCreateInput({ ...source, customFields: { 'f-person': 'u-left', 'f-select': 'o-archived', 'f-multi': [] } }, {}, use);
        expect(p.customFields).toEqual({});
        expect(p.skipped.filter((s) => s.startsWith('field:')).sort()).toEqual(['field:f-multi', 'field:f-person', 'field:f-select']);
    });

    it("a repeat source's goal is kept while it is live, else skipped and named (A16b)", () => {
        const from = (state?: 'live' | 'archived' | 'unreadable') => {
            const p = templateToCreateInput({ ...source, goalId: 'g1' }, {}, { ...use, ...(state ? { goalStates: new Map([['g1', state]]) } : {}) });
            return [p.goalId, p.skipped.filter((s) => s.startsWith('goal:'))];
        };
        expect(from('live')).toEqual(['g1', []]);
        expect(from('archived')).toEqual([null, ['goal:archived']]);
        expect(from('unreadable')).toEqual([null, ['goal:unreadable']]);
        expect(from()).toEqual([null, ['goal:deleted']]);
        expect(templateToCreateInput(source, {}, use).goalId).toBeNull();
    });

    it('is deterministic and never mutates its inputs', () => {
        const before = JSON.stringify(source);
        expect(templateToCreateInput(source, {}, use)).toEqual(templateToCreateInput(source, {}, use));
        expect(JSON.stringify(source)).toBe(before);
    });

    it('a template with no due offset gives no due date, and day 0 is today', () => {
        expect(templateToCreateInput({ ...source, dueInDays: null }, {}, use).dueDate).toBeNull();
        expect(templateToCreateInput({ ...source, dueInDays: 0 }, {}, use).dueDate).toBe('2026-11-20');
    });
});

describe('the template schemas', () => {
    it('a create names a name and a title; an update something to change; both are strict', () => {
        expect(CreateWorkItemTemplateSchema.safeParse({ name: 'A', title: 'B' }).success).toBe(true);
        expect(CreateWorkItemTemplateSchema.safeParse({ name: 'A' }).success).toBe(false);
        expect(CreateWorkItemTemplateSchema.safeParse({ name: 'A', title: 'B', estimate: 3 }).success).toBe(false);
        expect(CreateWorkItemTemplateSchema.safeParse({ name: 'A', title: 'B', estimatePoints: 3 }).success).toBe(true);
        expect(CreateWorkItemTemplateSchema.safeParse({ name: 'A', title: 'B', estimatePoints: 101 }).success).toBe(false);
        expect(UpdateWorkItemTemplateSchema.safeParse({}).success).toBe(false);
        expect(UpdateWorkItemTemplateSchema.safeParse({ archived: true }).success).toBe(true);
        expect(UpdateWorkItemTemplateSchema.safeParse({ position: { afterId: 'a', beforeId: 'b' } }).success).toBe(false);
    });

    it('bounds "due in N days" to 0..3650 and the sub-items to 50', () => {
        expect(CreateWorkItemTemplateSchema.safeParse({ name: 'A', title: 'B', dueInDays: 3650 }).success).toBe(true);
        expect(CreateWorkItemTemplateSchema.safeParse({ name: 'A', title: 'B', dueInDays: 3651 }).success).toBe(false);
        expect(CreateWorkItemTemplateSchema.safeParse({ name: 'A', title: 'B', dueInDays: 1.5 }).success).toBe(false);
        const subItems = Array.from({ length: 51 }, (_, i) => ({ title: `s${i}` }));
        expect(CreateWorkItemTemplateSchema.safeParse({ name: 'A', title: 'B', subItems }).success).toBe(false);
    });

    it('a create of a work item names a title and a type, or a template', () => {
        expect(CreateWorkItemSchema.safeParse({ projectId: 'p', typeId: 't', title: 'x' }).success).toBe(true);
        expect(CreateWorkItemSchema.safeParse({ projectId: 'p', templateId: 'tpl' }).success).toBe(true);
        expect(CreateWorkItemSchema.safeParse({ projectId: 'p', title: 'x' }).success).toBe(false);
        expect(CreateWorkItemSchema.safeParse({ projectId: 'p', typeId: 't' }).success).toBe(false);
    });
});

describe('ProjectTemplateContentSchema (A7c2)', () => {
    const base = { version: 1, customFields: [], milestones: [{ name: 'Beta', dueInDays: 14 }], itemTemplates: [], items: [] };
    const item = { title: 'Kick-off', description: null, typeName: 'Task', priority: 'NONE', labelNames: [], dueInDays: null, subItems: [] };

    it('accepts version 1 with a starter item naming a milestone it holds, and a document or a string as a description', () => {
        expect(ProjectTemplateContentSchema.safeParse({ ...base, items: [{ ...item, milestoneIndex: 0 }] }).success).toBe(true);
        const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Plan' }] }] };
        expect(ProjectTemplateContentSchema.safeParse({ ...base, items: [{ ...item, milestoneIndex: null, description: doc }] }).success).toBe(true);
        expect(ProjectTemplateContentSchema.safeParse({ ...base, items: [{ ...item, milestoneIndex: null, description: 'Plan' }] }).success).toBe(true);
    });

    it("takes the project's due date as days from when it is used, none, or unsaid (A14b)", () => {
        for (const projectDueInDays of [0, 45, 3650, null, undefined]) {
            const parsed = ProjectTemplateContentSchema.safeParse({ ...base, projectDueInDays });
            expect(parsed.success && parsed.data.projectDueInDays).toBe(projectDueInDays);
        }
        for (const projectDueInDays of [-1, 1.5, 3651, '45']) {
            expect(ProjectTemplateContentSchema.safeParse({ ...base, projectDueInDays }).success).toBe(false);
        }
    });

    it('refuses another version, unknown keys, a milestone the template does not hold and too many sub-items', () => {
        expect(ProjectTemplateContentSchema.safeParse({ ...base, version: 2 }).success).toBe(false);
        expect(ProjectTemplateContentSchema.safeParse({ ...base, extra: true }).success).toBe(false);
        expect(ProjectTemplateContentSchema.safeParse({ ...base, items: [{ ...item, milestoneIndex: 1 }] }).success).toBe(false);
        const subs = Array.from({ length: 51 }, (_, i) => ({ title: `s${i}` }));
        expect(ProjectTemplateContentSchema.safeParse({ ...base, items: [{ ...item, milestoneIndex: null, subItems: subs }] }).success).toBe(false);
        // People are not carried: a starter item has no assignee.
        expect(ProjectTemplateContentSchema.safeParse({ ...base, items: [{ ...item, milestoneIndex: null, assigneeId: 'u1' }] }).success).toBe(false);
    });

    it('a project create names a template optionally; a save names a project and a name', () => {
        expect(CreateProjectSchema.safeParse({ teamId: 't', name: 'P', keyPrefix: 'PRJ', templateId: 'x' }).success).toBe(true);
        expect(SaveProjectTemplateSchema.safeParse({ fromProjectId: 'p', name: 'Kit', includeItems: true }).success).toBe(true);
        expect(SaveProjectTemplateSchema.safeParse({ name: 'Kit' }).success).toBe(false);
        expect(UpdateProjectTemplateSchema.safeParse({}).success).toBe(false);
    });
});

describe("templateToCreateInput and the estimate (A19a; Islestone's decision 258)", () => {
    it("keeps the source's estimate in the column of the team's unit, and skips one in another unit, named", () => {
        const points = { ...source, estimatePoints: 5, estimateMinutes: null };
        expect(templateToCreateInput(points, {}, { ...use, estimateUnit: 'POINTS' })).toMatchObject({ estimatePoints: 5, estimateMinutes: null });
        const skipped = templateToCreateInput(points, {}, { ...use, estimateUnit: 'HOURS' });
        expect(skipped).toMatchObject({ estimatePoints: null, estimateMinutes: null });
        expect(skipped.skipped).toContain('estimate:unit');
        // A team that does not estimate, or a context that says nothing, skips it too.
        expect(templateToCreateInput(points, {}, { ...use, estimateUnit: null }).skipped).toContain('estimate:unit');
        expect(templateToCreateInput(points, {}, use).skipped).toContain('estimate:unit');
    });

    it('a hidden value beside the counted one is not copied and not named; no estimate names nothing', () => {
        const both = templateToCreateInput({ ...source, estimatePoints: 3, estimateMinutes: 90 }, {}, { ...use, estimateUnit: 'HOURS' });
        expect(both).toMatchObject({ estimatePoints: null, estimateMinutes: 90 });
        expect(both.skipped).not.toContain('estimate:unit');
        expect(templateToCreateInput(source, {}, { ...use, estimateUnit: 'POINTS' }).skipped).not.toContain('estimate:unit');
    });

    it('the request wins when it names the estimate', () => {
        const p = templateToCreateInput({ ...source, estimatePoints: 5 }, { estimatePoints: 1 }, { ...use, estimateUnit: 'POINTS' });
        expect(p).toMatchObject({ estimatePoints: 1, estimateMinutes: null });
        expect(templateToCreateInput({ ...source, estimatePoints: 5 }, { estimatePoints: null }, { ...use, estimateUnit: 'POINTS' })).toMatchObject({ estimatePoints: null });
    });

    it("a project template's starter item may carry an estimate; content saved before has none", () => {
        const content = { version: 1, customFields: [], milestones: [], itemTemplates: [], items: [] };
        expect(ProjectTemplateContentSchema.safeParse(content).success).toBe(true);
        const item = { title: 'x', description: null, typeName: null, priority: 'NONE', labelNames: [], dueInDays: null, subItems: [], milestoneIndex: null };
        expect(ProjectTemplateContentSchema.safeParse({ ...content, items: [{ ...item, estimatePoints: 13 }] }).success).toBe(true);
        expect(ProjectTemplateContentSchema.safeParse({ ...content, items: [{ ...item, estimatePoints: 101 }] }).success).toBe(false);
    });
});
