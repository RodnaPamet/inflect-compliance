/**
 * What an entry of somebody else's ZIP may be, asked of what the archive's
 * directory says and before anything is unpacked. Pure.
 *
 * @module lib/archive/entry-rules
 */
import type { ZipEntry } from './zip-reader';

/** Per-entry compression ratio: anything past it reads as a bomb. Office files and text rarely pass 30:1. */
export const MAX_RATIO = 100;
/** Below this a ratio says nothing: a tiny entry passes it by chance, and unpacks to about a megabyte at most. */
const RATIO_MIN_PACKED_BYTES = 1024;

/**
 * A path that could leave its folder. No entry is ever written under a path made
 * from its name (the store names the object); this is the second of two locks.
 */
export function isUnsafeZipEntryPath(entryPath: string): boolean {
    if (!entryPath) return true;
    if (entryPath.includes('\0')) return true;
    if (entryPath.startsWith('/') || entryPath.startsWith('\\')) return true;
    if (/^[a-zA-Z]:[\\/]/.test(entryPath)) return true; // C:\ or C:/
    // `/` is the only separator a ZIP allows; a backslash is a bad or hostile encoder.
    if (entryPath.includes('\\')) return true;
    return entryPath.split('/').includes('..');
}

/** The name without its folders; `null` for a path that is not safe or names nothing. */
export function safeBasename(entryPath: string): string | null {
    if (isUnsafeZipEntryPath(entryPath)) return null;
    const base = entryPath.slice(entryPath.lastIndexOf('/') + 1);
    return !base || base === '.' ? null : base;
}

export function isLikelyZipBombEntry({ packedBytes, sizeBytes }: Pick<ZipEntry, 'packedBytes' | 'sizeBytes'>): boolean {
    return packedBytes >= RATIO_MIN_PACKED_BYTES && sizeBytes / packedBytes > MAX_RATIO;
}

/** What macOS adds to an archive beside a person's own files. Left out and never reported. */
export function isMetadataEntry(entryPath: string): boolean {
    const base = entryPath.slice(entryPath.lastIndexOf('/') + 1);
    return entryPath.startsWith('__MACOSX/') || base === '.DS_Store' || base.startsWith('._');
}

/** Archives inside the archive. One level is unpacked. */
const ARCHIVE_EXTENSIONS: ReadonlySet<string> = new Set(['zip', '7z', 'rar', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'cab', 'jar']);

export function extensionOf(name: string): string {
    const dot = name.lastIndexOf('.');
    return dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** Why an entry is not unpacked, whatever the archive is for. */
export type EntryRefusal = 'unsafe-path' | 'not-a-file' | 'encrypted' | 'unknown-compression' | 'zip-bomb-ratio' | 'nested-archive';

/** The entry's own name, or why it is not unpacked. */
export function admitEntry(entry: ZipEntry): { name: string } | { refused: EntryRefusal } {
    const name = safeBasename(entry.path);
    if (!name) return { refused: 'unsafe-path' };
    if (entry.kind !== 'file') return { refused: 'not-a-file' };
    if (entry.encrypted) return { refused: 'encrypted' };
    if (!entry.readable) return { refused: 'unknown-compression' };
    if (isLikelyZipBombEntry(entry)) return { refused: 'zip-bomb-ratio' };
    if (ARCHIVE_EXTENSIONS.has(extensionOf(name))) return { refused: 'nested-archive' };
    return { name };
}
