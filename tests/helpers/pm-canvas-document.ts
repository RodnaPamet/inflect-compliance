/**
 * A canvas's document and its connection for the rendered editor tests
 * (Islestone module A29b, A30a): the records another person's client wrote, and
 * a provider that is only its awareness.
 */
import type { HocuspocusProvider } from '@hocuspocus/provider';
import * as Y from 'yjs';

import { CANVAS_RECORDS_MAP } from '@/lib/pm/canvas/schema';

export function fakeCanvasProvider() {
    const states = new Map<number, Record<string, unknown>>();
    const handlers = new Set<() => void>();
    const awareness = {
        clientID: 1,
        getStates: () => states,
        on: (_event: string, handler: () => void) => void handlers.add(handler),
        off: (_event: string, handler: () => void) => void handlers.delete(handler),
    };
    const setAwarenessField = jest.fn();
    return {
        provider: { awareness, setAwarenessField } as unknown as HocuspocusProvider,
        setAwarenessField,
        peer: (clientId: number, state: Record<string, unknown>) => {
            states.set(clientId, state);
            for (const handler of handlers) handler();
        },
    };
}

/** A document that holds `records`, as another person's client wrote it. */
export function canvasDocumentOf(records: ReadonlyArray<{ id: string }>): Y.Doc {
    const doc = new Y.Doc();
    doc.transact(() => {
        for (const record of records) doc.getMap(CANVAS_RECORDS_MAP).set(record.id, record);
    });
    return doc;
}

export const canvasRecordsOf = (doc: Y.Doc) =>
    [...doc.getMap<{ id: string; type?: string; toId?: string; x?: number; y?: number; props?: Record<string, unknown> }>(CANVAS_RECORDS_MAP).values()];
