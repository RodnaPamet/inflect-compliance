/**
 * What a client user is told about an upload's limits and refusals (Infleqt
 * Audit 3H, #6241; owner decisions 77 and 78).
 *
 * The limits come from the server's own read (`uploadLimits` on the request
 * view), the same constants the upload refuses on, so the page never states a
 * limit the server does not hold. A refusal is read by its code, which the
 * server sends untranslated; the page words it in the reader's language.
 */
import { normaliseUploadType } from '@/lib/upload/upload-type';

export interface UploadLimits {
    maxBytes: number;
    acceptedTypes: string[];
}

/** A refusal the page words for the client; anything else keeps the server's sentence. */
export type UploadRefusal = 'TOO_LARGE' | 'WRONG_TYPE' | 'INFECTED';

const REFUSAL_CODES: Readonly<Record<string, UploadRefusal>> = {
    FILE_TOO_LARGE: 'TOO_LARGE',
    FILE_TYPE_NOT_ALLOWED: 'WRONG_TYPE',
    FILE_INFECTED: 'INFECTED',
};

export function uploadRefusalOf(body: unknown): UploadRefusal | null {
    if (!body || typeof body !== 'object') return null;
    const error = (body as { error?: unknown }).error;
    const message =
        typeof error === 'string'
            ? error
            : error && typeof error === 'object'
                ? (error as { message?: unknown }).message
                : undefined;
    return typeof message === 'string' ? (REFUSAL_CODES[message.trim()] ?? null) : null;
}

/** The refusal a chosen file would meet, known before it is sent. */
export function refusalBeforeSending(file: { size: number; type: string }, limits: UploadLimits): UploadRefusal | null {
    if (file.size > limits.maxBytes) return 'TOO_LARGE';
    if (file.type && !limits.acceptedTypes.includes(normaliseUploadType(file.type))) return 'WRONG_TYPE';
    return null;
}

/** A size in the largest whole unit that reads naturally: "50 MB", "1.5 GB", "500 KB". */
export function sizeText(bytes: number, locale: string): string {
    const say = (n: number) => new Intl.NumberFormat(locale, { maximumFractionDigits: 1, useGrouping: false }).format(n);
    if (bytes >= 1024 ** 4) return `${say(bytes / 1024 ** 4)} TB`;
    if (bytes >= 1024 ** 3) return `${say(bytes / 1024 ** 3)} GB`;
    if (bytes >= 1024 ** 2) return `${say(bytes / 1024 ** 2)} MB`;
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export type FileKind = 'pdf' | 'word' | 'excel' | 'csv' | 'text' | 'json' | 'zip' | 'image';

const KIND_OF: Readonly<Record<string, FileKind>> = {
    'application/pdf': 'pdf',
    'application/msword': 'word',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'word',
    'application/vnd.ms-excel': 'excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'excel',
    'text/csv': 'csv',
    'text/plain': 'text',
    'application/json': 'json',
    'application/zip': 'zip',
};

/**
 * The accepted types as the kinds a person recognises, each once, in a stable
 * order. A type the page has no name for is shown as itself, so a deployment
 * that widens the list never states fewer types than it takes.
 */
export function acceptedKinds(types: readonly string[]): Array<FileKind | string> {
    const order: FileKind[] = ['pdf', 'word', 'excel', 'csv', 'text', 'json', 'zip', 'image'];
    const kinds = new Set<FileKind>();
    const other: string[] = [];
    for (const type of types) {
        const kind = KIND_OF[type] ?? (type.startsWith('image/') ? 'image' : undefined);
        if (kind) kinds.add(kind);
        else other.push(type);
    }
    return [...order.filter((k) => kinds.has(k)), ...other];
}
