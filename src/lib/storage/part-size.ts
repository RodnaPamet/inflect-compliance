/** How an object too large for one request is cut into parts. Imports nothing. */
const MIB = 1024 * 1024;
/** The smallest part sent. The store's own floor is 5 MiB. */
const MIN_PART_SIZE = 8 * MIB;
/** The most parts one upload may have. */
export const MAX_PARTS = 10_000;

/**
 * The part size for an object of at most `maxSizeBytes`: every part the same
 * size, because some stores require it, and never more than 10,000 of them.
 */
export function multipartPartSize(maxSizeBytes: number): number {
    return Math.max(MIN_PART_SIZE, Math.ceil(maxSizeBytes / MAX_PARTS / MIB) * MIB);
}

/** The largest object a bucket takes: 5 TiB. */
export const MAX_OBJECT_BYTES = 5 * 1024 ** 4;

/** The bytes part `partNumber` (from 1) carries: a full part, or what is left for the last. */
export function partBytes(sizeBytes: number, partSizeBytes: number, partNumber: number): number {
    return Math.min(partSizeBytes, sizeBytes - (partNumber - 1) * partSizeBytes);
}
