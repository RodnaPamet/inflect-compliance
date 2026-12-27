/**
 * Every file this tab sends in pieces, and those it left unfinished.
 *
 * Loaded only when there is one. It belongs to the page's module scope, not to
 * a component, so a file goes on while the person works elsewhere in the app;
 * only closing or reloading the tab stops it, and that is asked about first.
 */
import {
    announceSaved,
    forgetUploads,
    goesInPieces,
    rememberedUploads,
    rememberUploads,
    setPanelWanted,
    uploadDoors,
    type PiecesFor,
} from './any-size';
import { ApiRefusal, askApi, PieceTransfer, type TransferView, type UploadOnServer } from './piece-transfer';
import { normaliseUploadType } from './upload-type';

export type { TransferView, TransferPhase, TransferProblem } from './piece-transfer';

interface Entry {
    readonly uploadsPath: string;
    readonly transfer: PieceTransfer;
}

let entries: Entry[] = [];
let views: readonly TransferView[] = [];
const listeners = new Set<() => void>();

export const uploadViews = (): readonly TransferView[] => views;

export function subscribeUploads(listener: () => void): () => void {
    listeners.add(listener);
    return () => void listeners.delete(listener);
}

const isEnded = (view: TransferView) => view.phase === 'saved' || view.phase === 'failed';
/** Waiting for the person, who may have gone on with the file in another tab. */
const isIdle = (view: TransferView) => view.phase === 'needs-file' || view.phase === 'paused';
const LOOK_AGAIN_MS = 30_000;
let looking: ReturnType<typeof setInterval> | undefined;
const isSending = (view: TransferView) => view.phase === 'sending' || view.phase === 'waiting';

function changed(): void {
    views = entries.map((entry) => entry.transfer.view);
    setPanelWanted(entries.length > 0);
    const sending = views.some(isSending);
    window.removeEventListener('beforeunload', askBeforeLeaving);
    if (sending) window.addEventListener('beforeunload', askBeforeLeaving);
    if (!views.some(isIdle)) {
        clearInterval(looking);
        looking = undefined;
    } else looking ??= setInterval(lookAgain, LOOK_AGAIN_MS);
    for (const listener of [...listeners]) listener();
}

function lookAgain(): void {
    if (document.visibilityState === 'hidden') return;
    for (const { transfer } of entries) run(transfer.lookAgain());
}

function askBeforeLeaving(event: BeforeUnloadEvent): void {
    event.preventDefault();
    // Older browsers ask only for this.
    event.returnValue = true;
}

if (typeof window !== 'undefined') {
    window.addEventListener('online', () => {
        for (const { transfer } of entries) if (transfer.view.phase === 'waiting') transfer.tryNow();
    });
    document.addEventListener('visibilitychange', lookAgain);
}

function add(uploadsPath: string, upload: UploadOnServer, file: File | null): PieceTransfer {
    let announced = false;
    const transfer = new PieceTransfer(uploadsPath, upload, file, (self) => {
        if (self.view.phase === 'saved' && !announced) {
            announced = true;
            const { purpose, targetId, result } = self.about;
            if (result) announceSaved({ purpose, targetId, ...result });
            forgetUploads(uploadsPath, [self.id]);
        }
        changed();
    });
    entries = [...entries, { uploadsPath, transfer }];
    rememberUploads(uploadsPath, [upload.id]);
    changed();
    return transfer;
}

function run(work: Promise<unknown>): void {
    // The transfer has said what stopped it; anything else is a fault here.
    work.catch(() => changed());
}

/** Start sending a file. Throws an `Error` worded for the person when the server refuses it. */
export async function beginUpload(uploadsPath: string, file: File, what: PiecesFor): Promise<void> {
    if (!goesInPieces(file)) throw new Error('A file one request can carry is not sent in pieces');
    let upload: UploadOnServer;
    try {
        upload = await askApi<UploadOnServer>(uploadsPath, {
            method: 'POST',
            body: {
                purpose: what.purpose,
                ...(what.targetId ? { targetId: what.targetId } : {}),
                ...(what.details ? { details: what.details } : {}),
                fileName: file.name,
                mimeType: normaliseUploadType(file.type),
                sizeBytes: file.size,
                fileModifiedAt: file.lastModified,
            },
        });
    } catch (err) {
        // The ones in the way may be from another day or another computer: show them.
        if (err instanceof ApiRefusal && err.reason === 'TOO_MANY_OPEN_UPLOADS') await offerEveryDoor();
        // Without words for the person the page says its own.
        throw err instanceof ApiRefusal ? err : new Error('');
    }
    run(add(uploadsPath, upload, file).start());
}

/**
 * Bring back what was left unfinished: the open ones, waiting for their file,
 * those being finished, and what failed among the ones this browser began.
 */
export async function offerUnfinished(uploadsPath: string, all = false): Promise<void> {
    const remembered = new Set(rememberedUploads(uploadsPath));
    if (remembered.size === 0 && !all) return;
    const { uploads } = await askApi<{ uploads: UploadOnServer[] }>(uploadsPath, { method: 'GET' });
    for (const upload of uploads) {
        if (find(upload.id) || (upload.status === 'FAILED' && !remembered.has(upload.id))) continue;
        // By itself it also says how much has arrived.
        const whole = upload.status === 'OPEN'
            ? await askApi<UploadOnServer>(`${uploadsPath}/${upload.id}`, { method: 'GET' }).catch(() => upload)
            : upload;
        // Another offer may have brought it back while this one asked.
        if (!find(upload.id)) run(add(uploadsPath, whole, null).start());
    }
    // What the list no longer has was saved or has ended, and is not asked for
    // again. Only of those known before it was asked: another tab may have begun one since.
    const listed = new Set(uploads.map((upload) => upload.id));
    forgetUploads(uploadsPath, [...remembered].filter((id) => !listed.has(id)));
}

/** Everything the person has unfinished, whichever of the page's doors it came through. */
export async function offerEveryDoor(): Promise<void> {
    await Promise.all(uploadDoors().map((path) => offerUnfinished(path, true).catch(() => undefined)));
}

function find(id: string): Entry | undefined {
    return entries.find((entry) => entry.transfer.id === id);
}

function drop(entry: Entry): void {
    entry.transfer.letGo();
    entries = entries.filter((other) => other !== entry);
    forgetUploads(entry.uploadsPath, [entry.transfer.id]);
    changed();
}

export function pauseUpload(id: string): void {
    find(id)?.transfer.pause();
}

/** Go on: at once, or with the file the person chose again. */
export function resumeUpload(id: string, file?: File): void {
    const transfer = find(id)?.transfer;
    if (transfer) run(transfer.resume(file));
}

export function tryUploadNow(id: string): void {
    find(id)?.transfer.tryNow();
}

/** Stop a file and delete what arrived. Rejects when the server could not be asked. */
export async function cancelUpload(id: string): Promise<void> {
    const entry = find(id);
    if (entry && (await entry.transfer.cancel())) drop(entry);
}

/** Take an ended file out of the list. */
export function dismissUpload(id: string): void {
    const entry = find(id);
    if (entry && isEnded(entry.transfer.view)) drop(entry);
}

/** Tests only: forget everything. */
export function resetUploadsForTests(): void {
    for (const { transfer } of entries) transfer.letGo();
    entries = [];
    changed();
}
