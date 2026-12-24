/**
 * Inflating one entry of a ZIP somebody else wrote, with a limit that holds
 * whatever size the entry declares.
 *
 * @module lib/archive/inflate-entry
 */
import type JSZip from 'jszip';

/**
 * The archive's own size claims were false: an entry inflated past what the
 * central directory declared for it, or past what the caller had left to give
 * it. Every check made before inflation read those claims, so nothing else in
 * the archive can be trusted either.
 */
export class ArchiveSizeClaimError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'ArchiveSizeClaimError';
    }
}

/**
 * JSZip's `internalStream` — documented in its API, absent from its type
 * definitions. Only what `inflateEntryBounded` uses is declared.
 */
export interface JSZipEntryStream {
    on(event: 'data', listener: (chunk: Buffer<ArrayBuffer>) => void): JSZipEntryStream;
    on(event: 'error', listener: (err: Error) => void): JSZipEntryStream;
    on(event: 'end', listener: () => void): JSZipEntryStream;
    pause(): JSZipEntryStream;
    resume(): JSZipEntryStream;
}
type StreamableEntry = { internalStream(type: 'nodebuffer'): JSZipEntryStream };

/** An entry's inflated bytes, in the pieces they arrived in. */
export interface InflatedEntry {
    readonly chunks: Array<Buffer<ArrayBuffer>>;
    readonly size: number;
}

/**
 * Inflate one entry, counting bytes as they arrive, and stop as soon as more
 * than `limitBytes` have come out. Inflating to a Buffer first and measuring
 * after would hold the whole lie in memory before noticing it.
 *
 * The pieces are returned as they came: a `File` is built from them directly,
 * so joining them first would only hold the file in memory once more.
 */
export function inflateEntryBounded(
    obj: JSZip.JSZipObject,
    limitBytes: number,
    path: string,
): Promise<InflatedEntry> {
    return new Promise<InflatedEntry>((resolve, reject) => {
        const chunks: Array<Buffer<ArrayBuffer>> = [];
        let total = 0;
        let settled = false;
        const stream = (obj as unknown as StreamableEntry).internalStream('nodebuffer');
        stream.on('data', (chunk) => {
            if (settled) return;
            total += chunk.length;
            if (total > limitBytes) {
                settled = true;
                stream.pause();
                chunks.length = 0;
                reject(
                    new ArchiveSizeClaimError(
                        `Archive entry "${path}" inflated past ${limitBytes} bytes, more than the archive declared; refusing the archive`,
                    ),
                );
                return;
            }
            chunks.push(chunk);
        });
        stream.on('error', (err) => {
            if (settled) return;
            settled = true;
            reject(err);
        });
        stream.on('end', () => {
            if (settled) return;
            settled = true;
            resolve({ chunks, size: total });
        });
        stream.resume();
    });
}
