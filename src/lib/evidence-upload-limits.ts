/**
 * What the evidence surfaces advertise about uploads, in one place.
 *
 * The accept string was byte-identical in three files, each with its own
 * constant, and two of them carried a comment saying they mirrored a third
 * ("Mirrors the evidence upload modal's accept list + hint copy…",
 * "mirrors FileDropzone's local helper"). Copies that know they are copies
 * are still copies — the comment records the intent and does nothing to
 * enforce it.
 *
 * There is no size here: evidence may be of any size. A file above what one
 * request can carry is sent in pieces (`@/lib/upload/any-size`).
 *
 * `formatBytes` drifted further, and visibly: `EvidenceDetailSheet` and
 * `FileDropzone` both handle sub-kilobyte sizes, `EvidenceAddForm`'s copy
 * did not, so a 500-byte file rendered "0.5 KB".
 *
 * The server remains the authority on the type: this exists to avoid burning a
 * round trip on a 4xx, and to make every surface promise the same thing.
 */

/** Accepted extensions, for the `accept` attribute of a file input. */
export const EVIDENCE_ACCEPT =
    '.pdf,.jpg,.jpeg,.png,.gif,.webp,.csv,.txt,.doc,.docx,.xlsx,.xls,.json,.zip';

/**
 * Human-readable byte size. It lives in `@/lib/format-bytes`, which imports
 * nothing, so the shared `FileDropzone` can show a size without importing this
 * evidence module (projectZ #428); re-exported so every evidence surface keeps
 * its one import.
 */
export { formatBytes } from '@/lib/format-bytes';
