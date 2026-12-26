/**
 * What one person may see, for the tests of the list the assistant puts
 * together (roadmap 7.3): two teams with a project each, two people called
 * Maria, and one record of every kind a list is filtered by.
 */
import type { ListGround } from '@/app-layer/domain/pm/list-request';
import type { CustomFieldType } from '@/lib/pm/work-items/custom-fields';
import type { Member, ViewCustomField, WorkItemViewConfig } from '@/lib/pm/work-items/types';

const member = (id: string, name: string | null, email = `${id}@example.test`): Member => ({ id, name, email, image: null });
export const field = (id: string, name: string, type: CustomFieldType, options: string[] = [], archived = false): ViewCustomField =>
    ({ id, name, type, archived, options: options.map((o) => ({ id: `${id}-${o.toLowerCase()}`, name: o, color: null, archived: false })) }) as unknown as ViewCustomField;

export const LIST_CONFIG: WorkItemViewConfig = {
    teams: [{ id: 't-web', name: 'Web' }, { id: 't-ops', name: 'Operations' }],
    projects: [
        { id: 'p-web', teamId: 't-web', name: 'Client portal', keyPrefix: 'WEB', archived: false },
        { id: 'p-ops', teamId: 't-ops', name: 'Site work', keyPrefix: 'OPS', archived: false },
        { id: 'p-old', teamId: 't-ops', name: 'Old site', keyPrefix: 'OLD', archived: true },
    ],
    states: [
        { id: 's-todo', teamId: 't-web', name: 'Todo', category: 'UNSTARTED', isDefault: true },
        { id: 's-qa', teamId: 't-web', name: 'In QA', category: 'STARTED', isDefault: true },
        { id: 's-live', teamId: 't-web', name: 'Live', category: 'DONE', isDefault: true },
        { id: 's-ops-qa', teamId: 't-ops', name: 'In QA', category: 'STARTED', isDefault: true },
    ],
    types: [{ id: 'ty-bug', name: 'Bug', icon: null, color: null }, { id: 'ty-task', name: 'Task', icon: null, color: null }],
    labels: [
        { id: 'l-web', teamId: 't-web', name: 'Urgent fix', color: null },
        { id: 'l-ops', teamId: 't-ops', name: 'Urgent fix', color: null },
        { id: 'l-all', teamId: null, name: 'Customer', color: null },
    ],
    customFields: [],
    cycles: [
        { id: 'c-4', teamId: 't-web', number: 4, name: null, startsOn: '2026-12-01', endsOn: '2026-12-14', status: 'active' },
        { id: 'c-5', teamId: 't-web', number: 5, name: 'Launch', startsOn: '2026-12-15', endsOn: '2026-12-28', status: 'upcoming' },
        { id: 'c-o', teamId: 't-ops', number: 4, name: null, startsOn: '2026-12-01', endsOn: '2026-12-14', status: 'active' },
    ],
    milestones: [{ id: 'm-beta', projectId: 'p-web', name: 'Beta', dueDate: null }, { id: 'm-roof', projectId: 'p-ops', name: 'Roof', dueDate: null }],
    goals: [{ id: 'g-1', title: 'Fewer calls' }],
    initiatives: [{ id: 'i-1', name: 'New portal' }],
    fieldSetEntries: [],
} as unknown as WorkItemViewConfig;

export const LIST_GROUND: ListGround = {
    config: LIST_CONFIG,
    members: [member('u-maria', 'Maria Petrova'), member('u-ivan', 'Ivan Ivanov'), member('u-maya', 'Maya Ivanova'), member('u-bare', null, 'bare@example.test')],
    delegates: [{ id: 'ag-1', name: 'Nightly' }, { id: 'ag-2', name: null }],
    me: 'u-ivan',
};

/** The project's own page, with fields of every kind. */
export const WEB_GROUND: ListGround = {
    ...LIST_GROUND,
    config: {
        ...LIST_CONFIG,
        customFields: [
            field('f-sev', 'Severity', 'SELECT', ['High', 'Low']),
            field('f-own', 'Owner', 'PERSON'),
            field('f-ok', 'Approved', 'CHECKBOX'),
            field('f-ref', 'Ticket', 'TEXT'),
            field('f-gone', 'Old field', 'TEXT', [], true),
        ],
    },
};
