/**
 * Small pieces every reader here shares: where bytes come from, and giving the
 * event loop back.
 */
import type { Readable } from 'node:stream';

/**
 * A stored file, opened from its start each time it is called: a storage
 * provider answers a stream and no byte range, and a CSV is read twice (once to
 * know its encoding, once for its rows).
 */
export type TabularSource = () => Readable | AsyncIterable<Uint8Array> | Promise<Readable | AsyncIterable<Uint8Array>>;

/** The most text or XML handled between two looks at the clock. */
export const PIECE_BYTES = 64 * 1024;

/** `chunks` in pieces of at most `PIECE_BYTES`: a source may hand over a whole file at once. */
export async function* inPieces(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
    for await (const chunk of chunks) {
        for (let at = 0; at < chunk.length; at += PIECE_BYTES) yield chunk.subarray(at, at + PIECE_BYTES);
    }
}

const TURN_MS = 10;

/**
 * Hands the event loop back at least every `TURN_MS` of reading. A stream whose
 * data is already in memory resolves in microtasks alone, and a worker reading
 * one would answer nothing else (its job locks included) until the file ended.
 */
export function eventLoopTurns(): () => Promise<void> {
    let since = performance.now();
    return async () => {
        if (performance.now() - since < TURN_MS) return;
        await new Promise<void>((resolve) => setImmediate(resolve));
        since = performance.now();
    };
}
