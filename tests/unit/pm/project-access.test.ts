/**
 * The pure parts of who can see a project (Islestone module 8.4d): what people hold
 * added up, which projects a list of people is asked for, and which refusals of a move
 * are a question. The acts themselves are `tests/integration/pm-project-access.test.ts`'s.
 */
import { MovePageSchema } from '@/app-layer/schemas/pm/page.schemas';
import { SaveProjectTemplateSchema } from '@/app-layer/schemas/pm/template.schemas';
import { ListMembersQuery } from '@/app-layer/schemas/pm/work-config.schemas';
import { MoveWorkItemSchema } from '@/app-layer/schemas/pm/work-item.schemas';
import { accessRefusal, PROJECT_ACCESS_PATHS, sightOfRefusedMove } from '@/components/pm/projects/access/access-data';
import { ApiClientError } from '@/lib/api-client';
import { addedUp, ENDS_SHOWN, HELD_AS, PEOPLE_OF_MANY_MAX, STOPS, TAKEN_OFF } from '@/lib/pm/projects/access';

describe('what people hold', () => {
    it('is added up by the way of being named, one without a number once', () => {
        expect(addedUp([{ as: 'ASSIGNEE', count: 3 }, { as: 'WATCHER' }, { as: 'ASSIGNEE', count: 2 }, { as: 'WATCHER' }])).toEqual({ ASSIGNEE: 5, WATCHER: 2 });
        expect(addedUp([])).toEqual({});
    });

    it('is either taken off or stops, never both', () => {
        expect(TAKEN_OFF.filter((as) => (STOPS as readonly string[]).includes(as))).toEqual([]);
        expect(HELD_AS).toHaveLength(TAKEN_OFF.length + STOPS.length);
        expect(ENDS_SHOWN).toBeGreaterThan(0);
    });
});

describe('the projects a list of people is asked for', () => {
    const asked = (projectId: string) => ListMembersQuery.safeParse({ projectId });

    it('is one or several by commas, up to twenty', () => {
        expect(ListMembersQuery.parse({})).toEqual({});
        expect(ListMembersQuery.parse({ projectId: 'p1' })).toEqual({ projectId: ['p1'] });
        expect(ListMembersQuery.parse({ projectId: 'p1,p2' })).toEqual({ projectId: ['p1', 'p2'] });
        const many = (n: number) => Array.from({ length: n }, (_, i) => `p${i}`).join(',');
        expect([asked(many(PEOPLE_OF_MANY_MAX)).success, asked(many(PEOPLE_OF_MANY_MAX + 1)).success]).toEqual([true, false]);
    });

    it.each(['', ',', 'p1,', ',p1', 'p1,,p2', 'x'.repeat(65)])('is not %j', (projectId) => {
        // Nothing of it is dropped: an answer for fewer projects would offer more people.
        expect(asked(projectId).success).toBe(false);
    });
});

describe('a move that is asked about', () => {
    const details = { reason: 'MOVE_CHANGES_WHO_SEES', losing: { count: 1, names: ['Ana'] }, gaining: 0, held: {} };
    const refusal = (over: Record<string, unknown>) => new ApiClientError('This move changes who can see it.', 'CONFLICT', 409, { ...details, ...over });

    it('is told apart from every other refusal, which is said as it is', () => {
        expect(sightOfRefusedMove(refusal({}))).toEqual(details);
        expect(sightOfRefusedMove(refusal({ reason: 'VERSION_CONFLICT' }))).toBeNull();
        expect(sightOfRefusedMove(new Error('no network'))).toBeNull();
        expect(accessRefusal(new Error('no network'), 'Nothing was changed.')).toBe('Nothing was changed.');
    });

    it('is confirmed by the word alone, in every body that moves something', () => {
        expect(MoveWorkItemSchema.safeParse({ projectId: 'p1', confirmWhoSees: 'yes' }).success).toBe(false);
        expect(MovePageSchema.safeParse({ projectId: null, parentId: null, confirmWhoSees: 1 }).success).toBe(false);
        expect(SaveProjectTemplateSchema.safeParse({ fromProjectId: 'p1', name: 'T', confirmPrivate: 'yes' }).success).toBe(false);
    });
});

it('an address holds what it is given, whatever that is', () => {
    expect(PROJECT_ACCESS_PATHS.person('a/b', '../c')).toBe('/pm/projects/a%2Fb/people/..%2Fc');
    expect(PROJECT_ACCESS_PATHS.page('ROOF')).toBe('/pm/projects/ROOF/people');
});
