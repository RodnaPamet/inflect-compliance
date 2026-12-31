/**
 * A stored setting that names a project its reader does not see (Islestone module
 * 8.4b): what they read in its place, and what their save puts back.
 */
import { UNSEEN_PROJECT, withoutUnseen, withUnseenBack } from '@/app-layer/domain/pm/unseen-projects';

const unseen = new Set(['p-private', 'p-second']);
const stored = { filters: { projectId: ['p-open', 'p-private'], label: ['l1'] }, columns: [{ of: 'p-private', width: 3 }], sort: null };

describe('what the reader is shown', () => {
    it('names the stand-in where a project they do not see was, and changes nothing else', () => {
        expect(withoutUnseen(stored, unseen)).toEqual({ filters: { projectId: ['p-open', UNSEEN_PROJECT], label: ['l1'] }, columns: [{ of: UNSEEN_PROJECT, width: 3 }], sort: null });
        // The stored value itself stays as it was.
        expect(stored.filters.projectId).toEqual(['p-open', 'p-private']);
    });

    it('holds it once in a list, however many projects it stands for: how many is not said', () => {
        expect(withoutUnseen(['p-private', 'p-open', 'p-second'], unseen)).toEqual([UNSEEN_PROJECT, 'p-open']);
    });

    it('is the setting itself for whoever sees every project', () => {
        expect(withoutUnseen(stored, new Set())).toBe(stored);
        expect(withUnseenBack(stored, stored, new Set())).toBe(stored);
    });

    it('leaves a text that only holds an id alone, and a value that is no plain object', () => {
        const at = new Date(0);
        expect(withoutUnseen({ note: 'see p-private', at }, unseen)).toEqual({ note: 'see p-private', at });
    });
});

describe('what a save keeps', () => {
    it('is what was stored, however many the stand-in stood for', () => {
        const two = { filters: { projectId: ['p-private', 'p-open', 'p-second'] } };
        const sent = withoutUnseen(two, unseen);
        expect(withUnseenBack(sent, two, unseen)).toEqual({ filters: { projectId: ['p-private', 'p-second', 'p-open'] } });
    });

    it('drops them when the stand-in was taken out, and adds none that was not stored', () => {
        expect(withUnseenBack({ filters: { projectId: ['p-open'] } }, stored, unseen)).toEqual({ filters: { projectId: ['p-open'] } });
        // A stand-in sent for a setting that names none stays one: it matches nothing.
        expect(withUnseenBack({ projectId: UNSEEN_PROJECT }, { projectId: 'p-open' }, unseen)).toEqual({ projectId: UNSEEN_PROJECT });
    });
});
