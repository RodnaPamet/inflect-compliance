/**
 * Storage Provider Abstraction
 *
 * Provider-agnostic interface for file storage operations.
 * Implementations: LocalStorageProvider (filesystem), S3StorageProvider (S3/R2/MinIO).
 */
import { Readable } from 'stream';

// ─── Write Result ───

export interface WriteResult {
    /** SHA-256 hex digest of the written content */
    sha256: string;
    /** Size in bytes */
    sizeBytes: number;
}

// ─── Head Result ───

export interface HeadResult {
    /** Size in bytes */
    sizeBytes: number;
    /** MIME type if available */
    mimeType?: string;
    /** Last modified timestamp */
    lastModified?: Date;
}

// ─── Read Range ───

/** Which bytes to read, both ends included, as in an HTTP range. `start` must lie inside the object. */
export interface ReadRange {
    /** First byte (default: 0). */
    start?: number;
    /** Last byte (default: the object's last). */
    end?: number;
}

// ─── Presigned Upload ───

export interface SignedUploadTarget {
    /** URL to upload to (PUT or POST) */
    url: string;
    /** HTTP method to use */
    method: 'PUT' | 'POST';
    /** Additional fields (for S3 POST policy) */
    fields?: Record<string, string>;
    /** URL expiry in seconds */
    expiresIn: number;
}

// ─── Write Options ───

export interface WriteOptions {
    /** MIME type of the file */
    mimeType?: string;
    /**
     * Maximum allowed size in bytes (streaming enforcement). S3 also derives its
     * part size from it, so pass the real size when it is known.
     */
    maxSizeBytes?: number;
}

// ─── Download URL Options ───

export interface DownloadUrlOptions {
    /** Expiry in seconds (default: 3600) */
    expiresIn?: number;
    /** Force download with this filename (Content-Disposition) */
    downloadFilename?: string;
    /** Send the name's own letters too (`filename*`), not only its ASCII form. */
    downloadFilenameLetters?: boolean;
}

// ─── Upload URL Options ───

export interface UploadUrlOptions {
    /** Expiry in seconds (default: 3600) */
    expiresIn?: number;
    /** MIME type constraint */
    mimeType?: string;
    /** Max file size for upload policy */
    maxSizeBytes?: number;
}

// ─── Prefix Delete ───

export interface PrefixDeleteResult {
    /** Objects deleted. */
    deleted: number;
    /** Objects still there after the attempt. */
    failed: number;
}

// ─── An object sent in parts ───

/** The object a caller is sending in parts, as `startParts` answered. */
export interface PartsRef {
    readonly pathKey: string;
    /** The store's own name for the unfinished object. */
    readonly ref: string;
}

/** One part: its number, from 1, and the exact bytes it carries. */
export interface PartSpec {
    readonly partNumber: number;
    readonly sizeBytes: number;
}

/** How an object is cut: every part but the last carries `partSizeBytes`. */
export interface PartLayout {
    readonly partCount: number;
    readonly partSizeBytes: number;
}

/** The store holds neither the parts nor the object they make. */
export class PartsGoneError extends Error {
    constructor() {
        super('The store holds neither the parts of this object nor the object');
        this.name = 'PartsGoneError';
    }
}

/** A part whose body was not exactly the length it was declared with. Nothing of it is kept. */
export class PartLengthError extends Error {
    constructor() {
        super('The part does not have its declared length');
        this.name = 'PartLengthError';
    }
}

// ─── Provider Interface ───

export interface StorageProvider {
    /** Provider identifier */
    readonly name: 'local' | 's3';

    /**
     * Write a file to storage.
     * Computes SHA-256 and enforces size limits during streaming.
     */
    write(pathKey: string, source: Readable | Buffer, opts?: WriteOptions): Promise<WriteResult>;

    /**
     * Read a file, or part of it, as a stream. Bytes are fetched only as fast as
     * they are read, and destroying the stream stops the fetch. A missing file
     * is the stream's error.
     *
     * Ask the provider the record names (`getProviderByName`), never the
     * configured one: `tests/guards/stored-objects-read-from-their-own-store.test.ts`.
     */
    readStream(pathKey: string, range?: ReadRange): Readable;

    /**
     * Get a time-limited signed download URL (S3 only).
     * The local provider has none and throws: its files are streamed by the
     * download route of the record that holds them.
     */
    createSignedDownloadUrl(pathKey: string, opts?: DownloadUrlOptions): Promise<string>;

    /**
     * Get a presigned upload target (URL + fields) (S3 only).
     * Allows direct browser-to-storage uploads. The local provider throws.
     */
    createSignedUploadUrl(pathKey: string, opts?: UploadUrlOptions): Promise<SignedUploadTarget>;

    /**
     * Get metadata about a stored object without downloading it.
     */
    head(pathKey: string): Promise<HeadResult>;

    /**
     * Delete a stored object. No-op if the object doesn't exist.
     *
     * On S3 this names no version: a bucket with versioning keeps the bytes as
     * a noncurrent version until its own lifecycle rule expires them, and an
     * object lock keeps them for its term (docs/cloud-storage.md).
     */
    delete(pathKey: string): Promise<void>;

    /**
     * Remove what a `write` that was cut off left of this object. A bucket's own
     * rule ends an upload nobody finishes, so there it does nothing.
     */
    dropUnfinishedWrite(pathKey: string): Promise<void>;

    /**
     * Delete every object of one tenant. `prefix` comes from
     * `tenantObjectPrefix` and nothing else is accepted: it ends in the
     * separator, so a tenant id that begins another's never matches it.
     * Throws when the objects cannot be listed.
     */
    deletePrefix(prefix: string): Promise<PrefixDeleteResult>;

    /**
     * Copy an object within the same storage backend.
     */
    copy(srcKey: string, destKey: string): Promise<void>;

    // An object sent in parts by somebody else: the browser. Nothing is an
    // object until `joinParts`, and every part but the last has one size.

    /** Begin an object sent in parts. Answers the store's name for it. */
    startParts(pathKey: string, opts: { mimeType: string }): Promise<string>;

    /**
     * An address one part is PUT to, signed for exactly its length (S3 only;
     * the local provider throws, and `writePart` takes its parts).
     */
    signPart(object: PartsRef, part: PartSpec, expiresIn: number): Promise<string>;

    /**
     * Take one part (local only; S3 throws: its parts go to `signPart`'s
     * address). The same part again replaces the one before. Any other length
     * is a `PartLengthError`.
     */
    writePart(object: PartsRef, part: PartSpec, source: Readable): Promise<void>;

    /** The parts the store holds, in order; `null` when it knows no such unfinished object. */
    listParts(object: PartsRef): Promise<PartSpec[] | null>;

    /**
     * Make the object of its parts. Safe to repeat, after a success and after a
     * crash half way. `PartsGoneError` when there is nothing to make it of.
     */
    joinParts(object: PartsRef, layout: PartLayout): Promise<void>;

    /** Drop the parts of an unfinished object. No-op when there are none. */
    dropParts(object: PartsRef): Promise<void>;

    /** Free and total bytes of the disk the objects are on; `null` when the store is not a disk. */
    diskSpace(): Promise<{ freeBytes: number; totalBytes: number } | null>;
}

// ─── Provider Type ───

export type StorageProviderType = 'local' | 's3';
