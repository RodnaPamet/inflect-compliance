/**
 * One file on its way in pieces, from the browser's side.
 *
 * The server says which parts it holds and where the next ones go; this sends
 * them, a few at a time, and keeps trying while the connection comes and goes.
 * It stops only for something a person has to deal with, and says what. The
 * page shows it through `view`; `upload-queue` owns the list.
 *
 *   sending ─► finishing ─► saved | failed
 *      │  ▲
 *      ▼  │
 *   waiting (tries again by itself) | paused | needs-file (a person acts)
 */
import { noteUnauthorized } from '@/lib/auth/session-expiry';
import { MAX_PARTS, partBytes } from '@/lib/storage/part-size';
import { PART_URL_TTL_SECONDS, PARTS_PER_REQUEST, type StoredUploadResultKind, type StoredUploadStatus } from './stored-upload';
import { UploadHttpError, uploadWithProgress } from './upload-with-progress';

/** An upload as the API answers it. */
export interface UploadOnServer {
    id: string;
    purpose: string;
    targetId: string | null;
    fileName: string;
    sizeBytes: number;
    fileModifiedAt: number | null;
    partSizeBytes: number;
    partCount: number;
    status: StoredUploadStatus;
    result: { recordId: string; kind: StoredUploadResultKind } | null;
    failure: { code: string; message: string } | null;
    /** Only when the upload is asked for by itself. */
    sentParts?: number[];
}

export type TransferPhase = 'sending' | 'waiting' | 'paused' | 'needs-file' | 'elsewhere' | 'finishing' | 'saved' | 'failed';

/** What stopped it, when the server gave no sentence of its own. */
export type TransferProblem =
    | 'SIGNED_OUT'
    | 'STORE_BLOCKED'
    | 'STORE_REFUSES'
    | 'FILE_UNREADABLE'
    | 'OTHER_FILE'
    | 'GONE'
    | 'REFUSED';

export interface TransferView {
    readonly id: string;
    readonly fileName: string;
    readonly sizeBytes: number;
    readonly sentBytes: number;
    readonly phase: TransferPhase;
    /** Measured over the last seconds; null until there is enough to say. */
    readonly bytesPerSecond: number | null;
    readonly problem: TransferProblem | null;
    /** The server's own sentence, in the reader's language. */
    readonly message: string | null;
    readonly result: StoredUploadResultKind | null;
    /** A ZIP whose files are unpacked once it has arrived. */
    readonly isArchive: boolean;
}

/** An answer that is not a success. `message` is for the person, or empty. */
export class ApiRefusal extends Error {
    constructor(readonly status: number, readonly reason: string | null, message: string, readonly details: Record<string, unknown>, readonly retryAfterMs: number | null) {
        super(message);
        this.name = 'ApiRefusal';
    }
}

/** The request never got an answer. */
class NoAnswer extends Error {}

/** The store refused a part at its signed address. */
class StoreRefusal extends Error {
    constructor(readonly status: number) { super(`the file storage answered ${status}`); }
}

const BARE_CODE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;
/** The most parts on their way at once. */
const AT_ONCE_MAX = 3;
const RETRY_MAX_MS = 30_000;
/** A part that moved nothing for this long is given up and sent again. */
const STALL_MS = 60_000;
/** Refusals in a row, with nothing sent between them, before a person is asked. */
const REFUSALS_BEFORE_PAUSE = 8;
/** Times the server may miss parts that were sent, before a person is asked. */
const INCOMPLETE_BEFORE_PAUSE = 5;
/** An address is renewed this long before it stops working. */
const ADDRESS_MARGIN_MS = 2 * 60_000;
const SPEED_WINDOW_MS = 10_000;
const TELL_EVERY_MS = 500;

/** Ask the uploads API. Throws `ApiRefusal` for a refusal and `NoAnswer` when nothing came back. */
export async function askApi<T>(url: string, init: { method: 'GET' | 'POST' | 'DELETE'; body?: unknown; signal?: AbortSignal }): Promise<T> {
    let res: Response;
    try {
        res = await fetch(url, {
            method: init.method,
            cache: 'no-store',
            signal: init.signal,
            ...(init.body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(init.body) }),
        });
    } catch (err) {
        if (init.signal?.aborted) throw err;
        throw new NoAnswer();
    }
    const body: unknown = await res.json().catch(() => null);
    if (res.ok && body !== null) return body as T;
    // A 200 that is not JSON is a sign-in page, or a proxy's own.
    if (res.ok) throw new NoAnswer();
    noteUnauthorized(res.status, url);
    const error = (body as { error?: { message?: unknown; details?: unknown } | string } | null)?.error;
    const said = typeof error === 'string' ? error : typeof error?.message === 'string' ? error.message : '';
    const details = (typeof error === 'object' && error?.details && typeof error.details === 'object' ? error.details : {}) as Record<string, unknown>;
    throw new ApiRefusal(
        res.status,
        typeof details.reason === 'string' ? details.reason : null,
        BARE_CODE.test(said) ? '' : said,
        details,
        retryAfterMs(res.headers.get('retry-after')),
    );
}

/** `Retry-After` in seconds, as this API sends it. */
function retryAfterMs(header: string | null): number | null {
    const seconds = Number(header);
    return seconds > 0 ? seconds * 1000 : null;
}

/** Whether a chosen file is the one an upload was started with, by what a browser can tell. */
export function isTheSameFile(upload: Pick<UploadOnServer, 'fileName' | 'sizeBytes' | 'fileModifiedAt'>, file: File): boolean {
    return file.name === upload.fileName
        && file.size === upload.sizeBytes
        && (upload.fileModifiedAt === null || file.lastModified === upload.fileModifiedAt);
}

/** How many parts to send at once after one took `seconds`: more on a fast line, one on a slow one. */
export function nextAtOnce(atOnce: number, seconds: number, bytes: number): number {
    // Judged as if the part were 8 MiB, because a very large file has larger parts.
    const forEightMib = seconds * ((8 * 1024 * 1024) / Math.max(bytes, 1));
    if (forEightMib < 8) return Math.min(AT_ONCE_MAX, atOnce + 1);
    return forEightMib > 30 ? 1 : atOnce;
}

/** Let go of a held upload. Settles once another tab can have it. */
type LetGo = () => Promise<unknown>;

const lockName = (id: string) => `inflect-upload:${id}`;

/** Whether a tab of this browser is sending it. */
async function isHeld(id: string): Promise<boolean> {
    if (typeof navigator === 'undefined' || !navigator.locks) return false;
    const { held } = await navigator.locks.query();
    return held?.some((lock) => lock.name === lockName(id)) ?? false;
}

/** Hold an upload for this tab; null when another tab has it. */
async function holdUpload(id: string, signal?: AbortSignal): Promise<LetGo | null> {
    const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
    if (!locks) return async () => undefined;
    return new Promise((resolve, reject) => {
        const held = (lock: Lock | null) => {
            if (!lock) return resolve(null);
            return new Promise<void>((release) => resolve(() => { release(); return over; }));
        };
        // With a signal it waits for the other tab to let go.
        const over: Promise<unknown> = locks.request(lockName(id), signal ? { signal } : { ifAvailable: true }, held);
        over.catch(reject);
    });
}

export class PieceTransfer {
    readonly id: string;
    private phase: TransferPhase;
    private problem: TransferProblem | null = null;
    private message: string | null = null;
    /** Parts the server has. */
    private readonly sent = new Set<number>();
    /** Whether `sent` is the server's answer rather than nothing asked yet. */
    private sentKnown: boolean;
    /** Bytes of the parts on their way now. */
    private readonly onTheWay = new Map<number, number>();
    private samples: Array<{ at: number; bytes: number }> = [];
    private addresses = new Map<number, { url: string; until: number }>();
    private atOnce = 1;
    private failuresInARow = 0;
    private refusalsInARow = 0;
    /** "Too busy" answers in a row. They never stop it, and each one makes the wait longer. */
    private busyInARow = 0;
    private timesIncomplete = 0;
    private notBefore = 0;
    private stopper: AbortController | null = null;
    private release: LetGo | null = null;
    private freed: Promise<unknown> = Promise.resolve();
    private asking: Promise<LetGo | null> | null = null;
    /** Whether it sends once it has the upload; one that only follows another tab does not. */
    private goesOn = true;
    private dropped = false;
    /** The person is ending it, and the server has not answered yet. */
    private ending = false;
    private nudge: () => void = () => {};
    private toldAt = 0;
    private shown: TransferView;

    constructor(
        private readonly uploadsPath: string,
        private upload: UploadOnServer,
        private file: File | null,
        private readonly tell: (transfer: PieceTransfer) => void,
    ) {
        this.id = upload.id;
        for (const n of upload.sentParts ?? []) this.sent.add(n);
        this.sentKnown = file !== null || upload.sentParts !== undefined;
        this.phase = upload.status === 'RECEIVED' ? 'finishing' : upload.status === 'DONE' ? 'saved'
            : upload.status !== 'OPEN' ? 'failed' : file ? 'sending' : 'needs-file';
        this.message = upload.failure?.message ?? null;
        this.shown = this.look();
    }

    get view(): TransferView { return this.shown; }
    get about(): UploadOnServer { return this.upload; }

    /** Send what is missing, or follow a file that has all arrived. */
    async start(): Promise<void> {
        this.goesOn = true;
        await this.run();
    }

    /**
     * While it waits for the person, look whether another tab or computer has
     * gone on with the file, so this page does not ask for one that is being
     * sent, or is saved.
     */
    async lookAgain(): Promise<void> {
        const waits = () => (this.phase === 'needs-file' || this.phase === 'paused') && !this.stopper && !this.ending && !this.dropped;
        if (!waits() || this.release || this.asking) return;
        await this.freed;
        if (await isHeld(this.id)) {
            if (!waits()) return;
            this.goesOn = false;
            return this.run();
        }
        const upload = await this.ask().catch((err: unknown) => {
            if (err instanceof ApiRefusal && err.status === 404 && waits()) this.stop('failed', 'GONE');
            // Otherwise the next look may be answered.
            return null;
        });
        if (!upload || !waits()) return;
        this.take(upload);
        // Going on asks again: more may arrive before the person does.
        this.sentKnown = false;
        if (upload.status !== 'OPEN') return this.follow();
        this.tellNow();
    }

    private async run(): Promise<void> {
        if (this.upload.status !== 'OPEN') return this.follow();
        if (this.stopper) return;
        const stopper = new AbortController();
        this.stopper = stopper;
        try {
            // Asked once: paused and resumed while the first answer is on its way,
            // this tab would find its own hold in the way.
            this.release ??= await (this.asking ??= this.freed.then(() => holdUpload(this.id)).finally(() => { this.asking = null; }));
            if (this.dropped) return;
            stopper.signal.throwIfAborted();
            if (!this.release) {
                this.problem = this.message = null;
                this.set('elsewhere');
                this.release = await holdUpload(this.id, stopper.signal);
                // The other tab let go. What it left is the server's to say.
                await this.reread(stopper.signal).catch(() => undefined);
            }
            if (this.dropped) return;
            if (this.upload.status !== 'OPEN') return await this.follow();
            if (!this.file || !this.goesOn) return this.stop(this.file ? 'paused' : 'needs-file');
            this.problem = null;
            this.message = null;
            this.failuresInARow = this.refusalsInARow = this.busyInARow = this.timesIncomplete = this.notBefore = 0;
            this.samples = [];
            this.set('sending');
            await this.sendAll(stopper.signal);
        } catch (err) {
            // Stopped by a person or by `stop`, which has said why.
            if (!stopper.signal.aborted) throw err;
        } finally {
            if (this.stopper === stopper) this.stopper = null;
            // Nothing is being sent now, so another tab may. Resumed meanwhile, it is still held.
            if (!this.stopper) this.free();
        }
    }

    pause(): void {
        if (this.phase === 'sending' || this.phase === 'waiting') this.stop('paused');
    }

    /** Go on with what is held, or with the file chosen again. */
    async resume(file?: File): Promise<void> {
        if (file) {
            if (!isTheSameFile(this.upload, file)) return this.stop('needs-file', 'OTHER_FILE');
            this.file = file;
        }
        await this.start();
    }

    /** Try now rather than when the wait is over. */
    tryNow(): void {
        this.notBefore = 0;
        this.nudge();
    }

    /** End the upload on the server. False when the whole file had already arrived. */
    async cancel(): Promise<boolean> {
        this.halt();
        this.ending = true;
        try {
            await askApi(`${this.uploadsPath}/${this.id}`, { method: 'DELETE' });
        } catch (err) {
            if (err instanceof ApiRefusal && err.reason === 'UPLOAD_ALREADY_RECEIVED') {
                this.upload = { ...this.upload, status: 'RECEIVED' };
                void this.follow();
                return false;
            }
            // Gone already is what was asked for.
            if (!(err instanceof ApiRefusal && err.status === 404)) {
                this.stop(this.file ? 'paused' : 'needs-file', err instanceof ApiRefusal && err.status === 401 ? 'SIGNED_OUT' : null);
                throw err;
            }
        } finally {
            this.ending = false;
        }
        this.letGo();
        return true;
    }

    /** Stop everything this tab does for it. The server keeps what arrived. */
    letGo(): void {
        this.dropped = true;
        this.halt();
    }

    // ─── Sending ─────────────────────────────────────────────────────

    private async sendAll(signal: AbortSignal): Promise<void> {
        const active = new Set<Promise<void>>();
        let missing = this.missingParts();
        for (;;) {
            signal.throwIfAborted();
            const wait = this.notBefore - Date.now();
            if (wait <= 0 && !this.sentKnown) {
                try {
                    await this.reread(signal);
                    if (this.upload.status !== 'OPEN') return await this.follow();
                } catch (err) {
                    if (!signal.aborted) await this.weigh(err, signal);
                }
                missing = this.missingParts();
                continue;
            }
            if (wait <= 0 && missing.length > 0 && active.size < this.atOnce) {
                const n = missing.shift()!;
                const sending: Promise<void> = this.sendPart(n, [n, ...missing], signal)
                    .catch(async (err) => {
                        if (signal.aborted) return;
                        await this.weigh(err, signal);
                        missing = this.missingParts();
                    })
                    .finally(() => active.delete(sending));
                active.add(sending);
                continue;
            }
            if (wait <= 0 && missing.length === 0 && active.size === 0) {
                try {
                    if (await this.complete(signal)) return await this.follow();
                } catch (err) {
                    if (!signal.aborted) await this.weigh(err, signal);
                }
                missing = this.missingParts();
                continue;
            }
            if (active.size === 0 && wait > 0) this.set('waiting');
            await Promise.race([...active, this.sleep(wait > 0 ? wait : null, signal)]);
            if (this.phase === 'waiting' && Date.now() >= this.notBefore) this.set('sending');
        }
    }

    private missingParts(): number[] {
        const missing: number[] = [];
        for (let n = 1; n <= Math.min(this.upload.partCount, MAX_PARTS); n++) {
            if (!this.sent.has(n) && !this.onTheWay.has(n)) missing.push(n);
        }
        return missing;
    }

    private async sendPart(n: number, next: readonly number[], signal: AbortSignal): Promise<void> {
        const bytes = this.bytesOf(n);
        const from = (n - 1) * this.upload.partSizeBytes;
        this.onTheWay.set(n, 0);
        const stall = new AbortController();
        const onStop = () => stall.abort();
        signal.addEventListener('abort', onStop, { once: true });
        let watch: ReturnType<typeof setTimeout> | undefined;
        const moved = () => {
            clearTimeout(watch);
            watch = setTimeout(() => stall.abort(), STALL_MS);
        };
        try {
            const url = await this.addressOf(n, next, signal);
            const startedAt = Date.now();
            moved();
            await uploadWithProgress(url, this.file!.slice(from, from + bytes), {
                method: 'PUT',
                signal: stall.signal,
                onProgress: ({ loaded }) => {
                    moved();
                    this.onTheWay.set(n, Math.min(loaded, bytes));
                    this.progress();
                },
            });
            this.sent.add(n);
            this.failuresInARow = this.refusalsInARow = this.busyInARow = 0;
            this.atOnce = nextAtOnce(this.atOnce, (Date.now() - startedAt) / 1000, bytes);
        } catch (err) {
            if (signal.aborted || err instanceof ApiRefusal || err instanceof NoAnswer) throw err;
            this.addresses.delete(n);
            if (!(err instanceof UploadHttpError)) throw new NoAnswer();
            // The local store is our own API and answers in its words.
            const own = err.parsedBody as { error?: { message?: string; details?: { reason?: string } } } | null;
            if (typeof own === 'object' && own?.error) {
                throw new ApiRefusal(err.status, own.error.details?.reason ?? null, own.error.message ?? '', { ...own.error.details }, retryAfterMs(err.retryAfter));
            }
            throw new StoreRefusal(err.status);
        } finally {
            clearTimeout(watch);
            signal.removeEventListener('abort', onStop);
            this.onTheWay.delete(n);
            this.progress(true);
        }
    }

    private bytesOf(n: number): number {
        return partBytes(this.upload.sizeBytes, this.upload.partSizeBytes, n);
    }

    /** Where part `n` goes. Addresses are asked for together and again before they lapse. */
    private async addressOf(n: number, next: readonly number[], signal: AbortSignal): Promise<string> {
        const held = this.addresses.get(n);
        if (held && held.until > Date.now()) return held.url;
        const partNumbers = next.filter((m) => !((this.addresses.get(m)?.until ?? 0) > Date.now())).slice(0, PARTS_PER_REQUEST);
        const askedAt = Date.now();
        const { parts } = await askApi<{ parts: Array<{ partNumber: number; url: string }> }>(
            `${this.uploadsPath}/${this.id}/parts`, { method: 'POST', body: { partNumbers }, signal },
        );
        for (const part of parts) this.addresses.set(part.partNumber, { url: part.url, until: askedAt + PART_URL_TTL_SECONDS * 1000 - ADDRESS_MARGIN_MS });
        const own = this.addresses.get(n);
        if (!own) throw new NoAnswer();
        return own.url;
    }

    /** Seal the upload. Refused when the server misses parts, which are then sent again. */
    private async complete(signal: AbortSignal): Promise<boolean> {
        try {
            this.upload = await askApi<UploadOnServer>(`${this.uploadsPath}/${this.id}/complete`, { method: 'POST', signal });
            return true;
        } catch (err) {
            if (!(err instanceof ApiRefusal) || err.reason !== 'UPLOAD_PARTS_MISSING') throw err;
            for (const n of (err.details.missingParts as number[] | undefined) ?? []) this.sent.delete(n);
            this.timesIncomplete++;
            throw new StoreRefusal(409);
        }
    }

    /** Decide what a failure means: try again later, or stop and say why. */
    private async weigh(err: unknown, signal: AbortSignal): Promise<void> {
        this.samples = [];
        this.atOnce = 1;
        if (err instanceof ApiRefusal) {
            if (err.status === 401) return this.stop('paused', 'SIGNED_OUT');
            if (err.status === 404 || err.reason === 'UPLOAD_NOT_OPEN') {
                await this.reread(signal).catch(() => undefined);
                if (this.upload.status !== 'OPEN') return void (await this.end());
                return this.stop('failed', 'GONE');
            }
            const passing = err.status === 429 || err.status === 408 || err.status >= 500 || err.reason === 'PART_LENGTH';
            if (!passing) return this.stop('paused', 'REFUSED', err.message);
            if (err.status === 429) this.busyInARow++;
            else this.refusalsInARow++;
            if (this.refusalsInARow >= REFUSALS_BEFORE_PAUSE) return this.stop('paused', 'STORE_REFUSES');
            return this.tryLater(err.retryAfterMs);
        }
        if (err instanceof StoreRefusal) {
            this.refusalsInARow++;
            // An upload the store no longer knows is for the server to end, by name.
            if (err.status === 404 && (await this.complete(signal).catch(() => false))) return void (await this.end());
            // A store that keeps losing parts would have the file sent for ever.
            const enough = this.refusalsInARow >= REFUSALS_BEFORE_PAUSE || this.timesIncomplete >= INCOMPLETE_BEFORE_PAUSE;
            return enough ? this.stop('paused', 'STORE_REFUSES') : this.tryLater();
        }
        if (!(err instanceof NoAnswer)) throw err;
        if (!(await this.fileStillReads())) {
            this.file = null;
            return this.stop('needs-file', 'FILE_UNREADABLE');
        }
        this.failuresInARow++;
        if (this.failuresInARow >= REFUSALS_BEFORE_PAUSE && this.goesToTheStore() && (await this.serverAnswers(signal))) {
            // Our server answers and the store never does: a firewall, not the line.
            return this.stop('paused', 'STORE_BLOCKED');
        }
        this.tryLater();
    }

    /** Wait longer after each failure, and never less than the server asked. */
    private tryLater(atLeastMs: number | null = null): void {
        const tries = Math.max(this.failuresInARow, this.refusalsInARow, this.busyInARow, 1);
        const backOff = Math.min(RETRY_MAX_MS, 1000 * 2 ** (tries - 1)) * (0.75 + Math.random() / 2);
        this.notBefore = Date.now() + Math.max(atLeastMs ?? 0, backOff);
    }

    /** A file moved, deleted or changed on disk no longer reads, and a request with it fails like a lost line. */
    private async fileStillReads(): Promise<boolean> {
        try {
            await this.file!.slice(0, 1).arrayBuffer();
            return true;
        } catch {
            return false;
        }
    }

    private goesToTheStore(): boolean {
        return [...this.addresses.values()].some(({ url }) => !url.startsWith('/'));
    }

    private async serverAnswers(signal: AbortSignal): Promise<boolean> {
        return this.reread(signal).then(() => true, () => false);
    }

    private async reread(signal?: AbortSignal): Promise<void> {
        this.take(await this.ask(signal));
    }

    private ask(signal?: AbortSignal): Promise<UploadOnServer> {
        return askApi<UploadOnServer>(`${this.uploadsPath}/${this.id}`, { method: 'GET', signal });
    }

    private take(upload: UploadOnServer): void {
        this.upload = upload;
        if (!upload.sentParts) return;
        this.sentKnown = true;
        this.sent.clear();
        for (const n of upload.sentParts) this.sent.add(n);
    }

    // ─── After the last part ─────────────────────────────────────────

    /** The server ended or sealed it while this was still sending. */
    private async end(): Promise<void> {
        this.stopper?.abort();
        await this.follow();
    }

    /** Wait for the record, asking less and less often. */
    private async follow(): Promise<void> {
        // The file has arrived, so another tab may follow it too.
        this.free();
        this.problem = this.message = null;
        const waiting = new AbortController();
        this.stopper = waiting;
        try {
            for (let asked = 0; this.upload.status === 'RECEIVED'; asked++) {
                this.set('finishing');
                await this.sleep(asked < 5 ? 2000 : asked < 20 ? 5000 : 15_000, waiting.signal);
                await this.reread(waiting.signal).catch((err: unknown) => {
                    if (err instanceof ApiRefusal && err.status === 404) this.stop('failed', 'GONE');
                    if (waiting.signal.aborted) throw err;
                    // Otherwise the server is finishing it whether or not this page can ask.
                });
            }
        } catch (err) {
            if (!waiting.signal.aborted) throw err;
            return;
        } finally {
            if (this.stopper === waiting) this.stopper = null;
        }
        if (this.upload.status === 'DONE') return this.set('saved');
        this.stop('failed', 'GONE', this.upload.failure?.message ?? null);
    }

    // ─── Saying where it stands ──────────────────────────────────────

    private halt(): void {
        this.stopper?.abort();
        this.stopper = null;
    }

    /** Let another tab have it. */
    private free(): void {
        if (this.release) this.freed = this.release();
        this.release = null;
    }

    /** Stop until a person acts. Another tab may send parts, or end it, meanwhile. */
    private stop(phase: 'paused' | 'needs-file' | 'failed', problem: TransferProblem | null = null, message: string | null = null): void {
        this.halt();
        this.sentKnown = false;
        if (phase === 'failed') this.letGo();
        this.problem = problem;
        this.message = message || null;
        this.set(phase);
    }

    private set(phase: TransferPhase): void {
        this.phase = phase;
        this.tellNow();
    }

    private progress(now = false): void {
        if (now || Date.now() - this.toldAt >= TELL_EVERY_MS) this.tellNow();
    }

    private tellNow(): void {
        this.toldAt = Date.now();
        this.shown = this.look();
        this.tell(this);
    }

    private look(): TransferView {
        const { id, fileName, sizeBytes, partCount } = this.upload;
        const arrived = this.phase === 'finishing' || this.phase === 'saved';
        let sentBytes = arrived ? sizeBytes : [...this.onTheWay.values()].reduce((sum, n) => sum + n, 0);
        if (!arrived) {
            sentBytes += this.sent.size * this.upload.partSizeBytes;
            if (this.sent.has(partCount)) sentBytes -= this.upload.partSizeBytes - this.bytesOf(partCount);
        }
        return {
            id, fileName, sizeBytes, sentBytes, phase: this.phase, problem: this.problem, message: this.message,
            bytesPerSecond: this.phase === 'sending' ? this.speed(sentBytes) : null,
            result: this.upload.result?.kind ?? null,
            isArchive: this.upload.purpose === 'EVIDENCE_ARCHIVE' || this.upload.purpose === 'NIS2_EXTERNAL_ARCHIVE',
        };
    }

    private speed(bytes: number): number | null {
        const at = Date.now();
        this.samples.push({ at, bytes });
        while (this.samples.length > 2 && at - this.samples[1].at > SPEED_WINDOW_MS) this.samples.shift();
        const [first] = this.samples;
        const seconds = (at - first.at) / 1000;
        return seconds < 3 || bytes <= first.bytes ? null : (bytes - first.bytes) / seconds;
    }

    /** Wait, until the time is over, `tryNow` is called or the transfer stops. */
    private sleep(ms: number | null, signal: AbortSignal): Promise<void> {
        // The one before is over, whatever it waited for.
        this.nudge();
        return new Promise((resolve, reject) => {
            const timer = ms === null ? undefined : setTimeout(done, ms);
            const onAbort = () => { clearTimeout(timer); reject(signal.reason); };
            function done() {
                clearTimeout(timer);
                signal.removeEventListener('abort', onAbort);
                resolve();
            }
            this.nudge = done;
            if (signal.aborted) return onAbort();
            signal.addEventListener('abort', onAbort, { once: true });
        });
    }
}
