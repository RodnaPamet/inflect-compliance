/**
 * A canvas's presence (Islestone module A29a; Islestone's
 * `tests/unit/canvas/presence.test.ts`, sub-phase 4.2b, same licensor; its
 * decision 390): the server keeps a state to who, idle and where on the canvas;
 * each client builds its peers from the states the server named.
 */
import { CANVAS_PRESENCE_SELECTED_MAX, canvasPeers, canvasPresenceState } from '@/lib/pm/canvas/presence';

const user = { id: 'u1', name: 'Ana', color: 'hsl(1 70% 45%)' };

describe('canvasPresenceState', () => {
    it('keeps the user the server sets, idle and the pointer and selection, nothing else', () => {
        const kept = canvasPresenceState(
            { user: { id: 'forged', name: 'Someone else' }, idle: true, doing: 'editingDescription', text: 'typed', canvas: { cursor: { x: 1.5, y: -2 }, selected: ['shape:a', 'shape:a', 'nope', 3], extra: 1 } },
            user,
        );
        expect(kept).toEqual({ user, idle: true, canvas: { cursor: { x: 1.5, y: -2 }, selected: ['shape:a'] } });
    });

    it('drops an unreadable pointer and bounds the selection', () => {
        const many = Array.from({ length: CANVAS_PRESENCE_SELECTED_MAX + 10 }, (_, i) => `shape:s${i}`);
        expect(canvasPresenceState({ canvas: { cursor: { x: Number.NaN, y: 1 }, selected: many } }, user).canvas).toEqual({
            cursor: null,
            selected: many.slice(0, CANVAS_PRESENCE_SELECTED_MAX),
        });
        expect(canvasPresenceState({ canvas: { cursor: { x: 1e12, y: 0 } } }, user).canvas?.cursor).toBeNull();
        expect(canvasPresenceState({ canvas: 'here' }, user).canvas).toBeNull();
        expect(canvasPresenceState({}, user)).toEqual({ user, idle: false, canvas: null });
    });

    it('stays within the awareness size the server allows', () => {
        const many = Array.from({ length: CANVAS_PRESENCE_SELECTED_MAX }, (_, i) => `shape:${'x'.repeat(30)}${i}`);
        expect(JSON.stringify(canvasPresenceState({ idle: true, canvas: { cursor: { x: -1234567.25, y: 7654321.5 }, selected: many } }, user)).length).toBeLessThan(2 * 1024);
    });
});

describe('canvasPeers', () => {
    it('lists the other clients the server named, with a canvas presence', () => {
        const states: Array<[number, Record<string, unknown>]> = [
            [7, { user, canvas: { cursor: { x: 1, y: 2 }, selected: [] } }],
            [3, { user: { id: 'u2', name: 'Bo', color: 'c' }, idle: true, canvas: { cursor: null, selected: ['shape:a'] } }],
            [1, { user: { id: 'me', name: 'Me', color: 'c' }, canvas: { cursor: null, selected: [] } }],
            [9, { canvas: { cursor: null, selected: [] } }],
            [11, { user: { id: 'u3', name: 'Cy', color: 'c' } }],
        ];
        expect(canvasPeers(states, 1).map((p) => [p.clientId, p.user.id, p.idle])).toEqual([[3, 'u2', true], [7, 'u1', false]]);
    });
});
