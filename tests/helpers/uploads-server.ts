/**
 * The uploads routes and the file storage behind them, as the browser meets
 * them, for tests of the pages: it holds uploads in memory and can be told to
 * refuse, to go silent or to lose parts.
 */
import { UploadAbortedError, UploadHttpError, type UploadWithProgressOptions } from '@/lib/upload/upload-with-progress';
import type { UploadOnServer } from '@/lib/upload/piece-transfer';

export const UPLOADS = '/api/t/acme/uploads';
export const MB = 1024 * 1024;

/** A file with a size of its own, so a test need not hold it. */
export function bigFile(name = 'records.csv', sizeBytes = 40 * MB, lastModified = 1_700_000_000_000): File {
    const file = new File(['x'], name, { type: 'text/csv', lastModified });
    Object.defineProperty(file, 'size', { value: sizeBytes });
    // jsdom has no Blob.arrayBuffer, which a browser does.
    file.slice = (from = 0, to = sizeBytes) => ({ size: to - from, from, arrayBuffer: async () => new ArrayBuffer(1) }) as unknown as Blob;
    return file;
}

interface Refusal { status: number; reason?: string; message?: string; retryAfter?: number }

export class UploadsServer {
    uploads = new Map<string, UploadOnServer & { parts: Set<number> }>();
    /** Every API call, `METHOD path`. */
    readonly asked: string[] = [];
    readonly started: Array<Record<string, unknown>> = [];
    /** Part numbers in the order they were put. */
    readonly put: number[] = [];
    readonly addressed: number[] = [];
    atOnce = 0;
    mostAtOnce = 0;
    offline = false;
    /** Answers instead of the API's own, by what is asked. */
    refuse: Partial<Record<'start' | 'read' | 'parts' | 'complete' | 'cancel', Refusal>> = {};
    /** What happens to a part instead of being stored; undefined stores it. */
    onPart: (n: number, attempt: number) => 'lost' | 'hang' | number | Refusal | undefined = () => undefined;
    partMs = 1000;
    urlPrefix = '';
    private attempts = new Map<number, number>();
    private n = 0;

    /** One server is one door. */
    constructor(private readonly path: string = UPLOADS) {}

    open(over: Partial<UploadOnServer> & { sent?: number[] } = {}): UploadOnServer {
        const sizeBytes = over.sizeBytes ?? 40 * MB;
        const { sent, ...rest } = over;
        const upload = {
            id: `${this.path === UPLOADS ? 'up' : 'other'}-${++this.n}`, purpose: 'EVIDENCE_FILE', targetId: null, fileName: 'records.csv', sizeBytes,
            fileModifiedAt: 1_700_000_000_000, partSizeBytes: 8 * MB, partCount: Math.ceil(sizeBytes / (8 * MB)),
            status: 'OPEN' as const, result: null, failure: null, ...rest, parts: new Set(sent ?? []),
        };
        this.uploads.set(upload.id, upload);
        return upload;
    }

    finish(id: string, how: Partial<UploadOnServer> = { status: 'DONE', result: { recordId: 'ev-1', kind: 'CREATED' } }): void {
        Object.assign(this.uploads.get(id)!, how);
    }

    readonly fetch = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
        const url = String(input);
        const method = init.method ?? 'GET';
        this.asked.push(`${method} ${url}`);
        if (this.offline) throw new TypeError('Failed to fetch');
        const [, id, verb] = url.slice(this.path.length).split('/');
        const what = verb === 'parts' ? 'parts' : verb === 'complete' ? 'complete' : method === 'DELETE' ? 'cancel' : method === 'POST' ? 'start' : 'read';
        const refusal = this.refuse[what];
        if (refusal) return this.refusal(refusal);
        const body = init.body ? JSON.parse(String(init.body)) : null;
        if (what === 'start') {
            this.started.push(body);
            const { fileName, sizeBytes, fileModifiedAt, purpose, targetId = null } = body;
            return answer(201, view(this.open({ fileName, sizeBytes, fileModifiedAt, purpose, targetId })));
        }
        if (!id) return answer(200, { uploads: [...this.uploads.values()].filter((u) => ['OPEN', 'RECEIVED', 'FAILED'].includes(u.status)).map(view) });
        const upload = this.uploads.get(id);
        if (!upload) return this.refusal({ status: 404, message: 'Upload not found' });
        if (what === 'cancel') {
            if (upload.status !== 'OPEN') return this.refusal({ status: 409, reason: 'UPLOAD_ALREADY_RECEIVED' });
            this.uploads.delete(id);
            return answer(200, view(upload));
        }
        if (what === 'parts') {
            this.addressed.push(...body.partNumbers);
            return answer(200, { parts: body.partNumbers.map((n: number) => ({ partNumber: n, method: 'PUT', url: `${this.urlPrefix}${this.path}/${id}/parts/${n}` })) });
        }
        if (what === 'complete') {
            const missingParts = Array.from({ length: upload.partCount }, (_, i) => i + 1).filter((n) => !upload.parts.has(n));
            if (missingParts.length > 0) return this.refusal({ status: 409, reason: 'UPLOAD_PARTS_MISSING' }, { missingParts });
            upload.status = 'RECEIVED';
            return answer(200, view(upload));
        }
        return answer(200, { ...view(upload), ...(upload.status === 'OPEN' ? { sentParts: [...upload.parts].sort((a, b) => a - b) } : {}) });
    };

    /** Stands in for `uploadWithProgress`. */
    readonly send = async (url: string, body: unknown, options: UploadWithProgressOptions = {}): Promise<unknown> => {
        const [, id, n] = /uploads\/([^/]+)\/parts\/(\d+)$/.exec(url)!;
        const part = Number(n);
        const attempt = (this.attempts.get(part) ?? 0) + 1;
        this.attempts.set(part, attempt);
        this.put.push(part);
        this.atOnce++;
        this.mostAtOnce = Math.max(this.mostAtOnce, this.atOnce);
        try {
            const fate = this.offline ? 'lost' : this.onPart(part, attempt);
            const { size } = body as { size: number };
            options.onProgress?.({ loaded: size / 2, total: size, percent: 50 });
            await new Promise<void>((resolve, reject) => {
                options.signal?.addEventListener('abort', () => reject(new UploadAbortedError()), { once: true });
                if (fate !== 'hang') setTimeout(resolve, this.partMs);
            });
            if (fate === 'lost' || this.offline) throw new Error('network error');
            if (typeof fate === 'number') throw new UploadHttpError(fate, '<Error/>', '<Error/>');
            if (typeof fate === 'object') {
                const { status, reason, message = 'Refused.', retryAfter } = fate;
                throw new UploadHttpError(status, '', { error: { code: 'X', message, details: { reason } } }, retryAfter ? String(retryAfter) : null);
            }
            this.uploads.get(id)?.parts.add(part);
            options.onProgress?.({ loaded: size, total: size, percent: 100 });
            return null;
        } finally {
            this.atOnce--;
        }
    };

    private refusal({ status, reason, message = '', retryAfter }: Refusal, details: Record<string, unknown> = {}): Response {
        return answer(status, { error: { code: 'X', message: message || (reason ?? ''), details: { ...(reason ? { reason } : {}), ...details } } }, retryAfter ? { 'retry-after': String(retryAfter) } : {});
    }
}

function view({ parts: _parts, ...upload }: UploadOnServer & { parts?: Set<number> }): UploadOnServer {
    return upload;
}

function answer(status: number, body: unknown, headers: Record<string, string> = {}): Response {
    return {
        ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(body)), headers: { get: (name: string) => headers[name] ?? null },
    } as unknown as Response;
}
