/**
 * Presence's pure rules (Islestone module A28c; ported from Islestone's
 * `tests/unit/collab/presence.test.ts`, same licensor; its owner decisions 433
 * to 436): what an item's
 * presence state may say, as the collaboration server keeps it, and who "Here
 * now" shows from the states it receives.
 */
import { HERE_NOW_SHOWN, hereNowPeople, itemPresenceState } from '@/lib/pm/collab/presence';

const user = { id: 'u1', name: 'Ann', color: '#123456' };

describe('an item presence state', () => {
    it('keeps the server-set user, the doing and idle, and drops everything else', () => {
        const kept = itemPresenceState({ user: { id: 'someone-else', name: 'Mallory' }, doing: 'writingComment', idle: true, cursor: { x: 1 }, text: 'a secret draft' }, user);
        expect(kept).toEqual({ user, doing: 'writingComment', idle: true });
    });

    it('reads an unknown doing as viewing, and idle only when it is true', () => {
        expect(itemPresenceState({ doing: 'deleting', idle: 'yes' }, user)).toEqual({ user, doing: 'viewing', idle: false });
        expect(itemPresenceState({}, user)).toEqual({ user, doing: 'viewing', idle: false });
    });
});

describe('who Here now shows', () => {
    const state = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ user: { id, name, color: '#000' }, ...extra });

    it('leaves out the viewer (every tab of theirs) and states the server has not named', () => {
        const { shown, more } = hereNowPeople(
            [
                [1, state('me', 'Me')],
                [2, state('me', 'Me', { doing: 'editingDescription' })],
                [3, { doing: 'viewing' }],
                [4, state('b', 'Bea')],
            ],
            'me',
            { withDoing: true },
        );
        expect(shown.map((p) => p.userId)).toEqual(['b']);
        expect(more).toEqual([]);
    });

    it('shows each person once, their most engaged tab winning', () => {
        const { shown } = hereNowPeople(
            [
                [1, state('b', 'Bea', { doing: 'viewing', idle: true })],
                [2, state('b', 'Bea', { doing: 'writingComment' })],
                [3, state('b', 'Bea', { doing: 'viewing' })],
            ],
            'me',
            { withDoing: true },
        );
        expect(shown).toEqual([{ userId: 'b', name: 'Bea', color: '#000', doing: 'writingComment', idle: false }]);
    });

    it('puts present people before idle ones, then by name, and the rest after five as more', () => {
        const states: [number, Record<string, unknown>][] = ['Gus', 'Ann', 'Fay', 'Eve', 'Dan', 'Cy', 'Bo'].map((name, i) => [i, state(`u${i}`, name, { idle: name === 'Ann' })]);
        const { shown, more } = hereNowPeople(states, 'me', { withDoing: true });
        expect(shown).toHaveLength(HERE_NOW_SHOWN);
        expect(shown.map((p) => p.name)).toEqual(['Bo', 'Cy', 'Dan', 'Eve', 'Fay']);
        expect(more.map((p) => p.name)).toEqual(['Gus', 'Ann']);
    });

    it('says nothing about what they do where the surface says only who', () => {
        const { shown } = hereNowPeople([[1, state('b', 'Bea', { doing: 'editingDescription' })]], 'me', { withDoing: false });
        expect(shown[0]?.doing).toBeNull();
    });
});
