/**
 * Who is on a canvas and where (Islestone module A29a; the canvas half of
 * Islestone's `src/lib/collab/presence.ts`, sub-phase 4.2b, same licensor; its
 * ADR 0005 §5, owner decision 390): the state the collaboration server keeps,
 * and the peers a browser draws from the states it receives, so both sides
 * spell it one way.
 *
 * A state holds the person, set by the server from the connection (`user`: id,
 * name, colour), and from the client only `idle`, a pointer and the ids of the
 * selected shapes. Nothing a person types enters it. Client-safe and pure.
 */

/** The person a state names, as the collaboration server set them. */
export interface CanvasPresenceUser {
    id: string;
    name: string;
    color: string;
}

/** At most this many selected shapes a state carries: within the 2 KB an awareness state may hold (`COLLAB_LIMITS.awarenessBytes`). */
export const CANVAS_PRESENCE_SELECTED_MAX = 40;
const CANVAS_COORD_BOUND = 10_000_000;
const CANVAS_SHAPE_ID = /^shape:[A-Za-z0-9_-]{1,64}$/;

/** Where a person is on a canvas: their pointer in page space and the shapes they selected. */
export interface CanvasPresence {
    cursor: { x: number; y: number } | null;
    selected: string[];
}

function canvasCoord(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= CANVAS_COORD_BOUND ? value : null;
}

/** A canvas presence as a state may hold it, anything else dropped; `null` when absent or unreadable. */
export function readCanvasPresence(value: unknown): CanvasPresence | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const raw = value as { cursor?: unknown; selected?: unknown };
    let cursor: CanvasPresence['cursor'] = null;
    if (raw.cursor && typeof raw.cursor === 'object') {
        const x = canvasCoord((raw.cursor as { x?: unknown }).x);
        const y = canvasCoord((raw.cursor as { y?: unknown }).y);
        if (x !== null && y !== null) cursor = { x, y };
    }
    const selected = Array.isArray(raw.selected)
        ? [...new Set(raw.selected.filter((id): id is string => typeof id === 'string' && CANVAS_SHAPE_ID.test(id)))].slice(0, CANVAS_PRESENCE_SELECTED_MAX)
        : [];
    return { cursor, selected };
}

/**
 * A canvas's awareness state as the server keeps it (decision 390): the user
 * it sets, the client's `idle`, and `canvas` (a pointer and selected shape
 * ids, bounded); anything else dropped, so no text a person types reaches
 * another person through presence.
 */
export function canvasPresenceState(state: Record<string, unknown>, user: CanvasPresenceUser): { user: CanvasPresenceUser; idle: boolean; canvas: CanvasPresence | null } {
    return { user, idle: state.idle === true, canvas: readCanvasPresence(state.canvas) };
}

/** Another client's place on the canvas, as tldraw's presence record is built from it. */
export interface CanvasPeer {
    clientId: number;
    user: CanvasPresenceUser;
    idle: boolean;
    canvas: CanvasPresence;
}

/**
 * The other clients on a canvas, from its awareness's states: every state but
 * this client's own that the server named (`user`) and that carries a canvas
 * presence, sorted by client id. Each becomes a tldraw `instance_presence`
 * record on this client only, never a synced record (decision 390).
 */
export function canvasPeers(states: Iterable<[number, Record<string, unknown>]>, ownClientId: number): CanvasPeer[] {
    const peers: CanvasPeer[] = [];
    for (const [clientId, state] of states) {
        if (clientId === ownClientId) continue;
        const user = state.user as Partial<CanvasPresenceUser> | undefined;
        if (!user || typeof user.id !== 'string' || !user.id) continue;
        const canvas = readCanvasPresence(state.canvas);
        if (!canvas) continue;
        peers.push({
            clientId,
            user: { id: user.id, name: typeof user.name === 'string' ? user.name : '', color: typeof user.color === 'string' ? user.color : '' },
            idle: state.idle === true,
            canvas,
        });
    }
    return peers.sort((a, b) => a.clientId - b.clientId);
}
