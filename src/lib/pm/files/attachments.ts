/**
 * Uploads' and attachments' client-safe shapes and rules (Islestone modules A31
 * and A32; Islestone's `src/lib/files/attachments.ts`, sub-phases 4.4b and 4.4c, same licensor;
 * its ADR 0017 and owner decisions 456 and 458 to 461). Read by the routes'
 * answers and by the browser; nothing here reads the server.
 */

/** At most this many attachments on one item or page, uploads on their way counted. */
export const ATTACHMENTS_PER_PARENT = 200;

/** At most this many images in one page's text, or on one canvas, uploads on their way counted (Islestone's 4.4c; A32h). */
export const EMBEDDED_PER_PAGE = 200;

/** At most this many files are one check result's evidence, uploads on their way counted (Islestone's 4.5b; A32d). */
export const EVIDENCE_PER_CHECK_RESULT = 20;

/** At most this many files one comment takes when it is sent. */
export const COMMENT_UPLOADS_MAX = 20;

/** An allowance's reason, in characters (Islestone's decision 463; A32b). */
export const ALLOW_REASON_MIN = 10;
export const ALLOW_REASON_MAX = 500;

/** tus chunks: under every proxy's body limit. */
export const UPLOAD_CHUNK_BYTES = 5 * 1024 * 1024;

/** The response header naming the attachment a finished upload made; absent for a comment's file. */
export const ATTACHMENT_ID_HEADER = 'X-Attachment-Id';

/** The waits before each retry of a failed chunk (milliseconds). */
export const UPLOAD_RETRY_DELAYS_MS = [0, 1_000, 3_000, 5_000] as const;

/**
 * The images a thumbnail and a stripped preview copy are made of (Islestone's
 * decision 458). An SVG is not one: it is script.
 */
export const IMAGE_CONTENT_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;

export type PreviewKind = 'image' | 'pdf';

/** How a detected type is previewed, or null: every other type is only downloaded. */
export function previewKindOf(contentType: string | null): PreviewKind | null {
    if (contentType === 'application/pdf') return 'pdf';
    return (IMAGE_CONTENT_TYPES as readonly (string | null)[]).includes(contentType) ? 'image' : null;
}

/** One attachment as the routes answer it: never a store key, a hash or a link into the store. */
export interface AttachmentData {
    id: string;
    fileName: string;
    byteCount: number;
    /**
     * `checking` while the malware check runs, `available` once it is clean (or
     * was allowed), `quarantined` or `unchecked` when it is held: no byte of a
     * held file is ever served.
     */
    state: 'checking' | 'available' | 'quarantined' | 'unchecked';
    /** How it can be shown; null: only downloaded. */
    preview: PreviewKind | null;
    /** The image's stripped copies are made. */
    thumbnail: boolean;
    imageWidth: number | null;
    imageHeight: number | null;
    createdAt: string;
    /** Who attached it; `name` null for a person who left the workspace. */
    createdBy: { id: string; name: string | null };
    /** The module made it itself (a checklist record's PDF, A32f): nobody attached it and nobody removes it. */
    generated?: true;
    /** The reader may remove it, asked on the server. */
    removable: boolean;
    /** An owner let it out without a clean check (A32b): it is `available`, downloaded only, and says so. */
    allowed: boolean;
    /** Held, and the reader may allow it (the module's Owner), or ask for a re-check (any person who sees it); A32b. */
    allowable: boolean;
    recheckable: boolean;
}

export interface WorkItemAttachmentsData {
    attachments: AttachmentData[];
    /** Whether the reader may attach to the item, and to a comment they write on it; both false where a start would be refused. */
    viewer: { attach: boolean; attachToComment: boolean };
}

/** One check result's evidence (A32d). */
export interface CheckResultEvidenceData {
    /** The result the files belong to; null while the check has none, and then nothing can be attached yet. */
    checkResultId: string | null;
    attachments: AttachmentData[];
    viewer: { attach: boolean };
}

/** Where a page's upload goes (A32a): the page's own files, its text or canvas (an image, A32h), or the comment being written on it. */
export const PAGE_UPLOAD_TARGETS = ['LISTED', 'EMBEDDED', 'COMMENT'] as const;
export type PageUploadTarget = (typeof PAGE_UPLOAD_TARGETS)[number];

/**
 * A page's own files, as an item's (A32a), and the images its text or canvas
 * draws (A32h): never listed, and never removed by a person, because the content
 * and its versions name them.
 */
export interface PageAttachmentsData extends WorkItemAttachmentsData {
    embedded: AttachmentData[];
}

/** `?as=` of the read route. */
export const FILE_READS = ['download', 'preview', 'thumbnail'] as const;
export type FileReadAs = (typeof FILE_READS)[number];

/** Where the routes of an item's files are, tenant-relative; a page's are its own (A32c), and a checklist record's (A32e). */
export const ITEM_FILES_PATH = '/pm/files';
export const pageFilesPath = (pageId: string): string => `/pm/pages/${encodeURIComponent(pageId)}/files`;
export const recordFilesPath = (recordId: string): string => `/pm/checklist-records/${encodeURIComponent(recordId)}/files`;

/** The read route's tenant-relative path: every byte the browser shows comes from here, never from the store. */
export function fileReadPath(attachmentId: string, as: FileReadAs, files: string = ITEM_FILES_PATH): string {
    return `${files}/${encodeURIComponent(attachmentId)}?as=${as}`;
}
