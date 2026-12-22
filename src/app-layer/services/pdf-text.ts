/**
 * The text of a PDF, read in a thread of its own so that it can be STOPPED.
 *
 * The parser is synchronous for long stretches: on the main thread it holds up
 * every other request, and no timer can interrupt it. A PDF's size does not
 * bound the work either, because its pages are compressed. Here the parser runs
 * in a worker thread, and this side ends that thread when it has taken the time
 * or the memory it was given.
 *
 * The worker's source is a string because the bundled server has no source file
 * to point a thread at. It `require`s the parser from the process's own
 * `node_modules`, which the image ships whole.
 */
import { Worker } from 'node:worker_threads';

export interface PdfReadLimits {
    /** Pages after this one are not read. */
    readonly maxPages: number;
    /** No further page is read once this much text is held, and the text is cut here. */
    readonly maxChars: number;
    readonly deadlineMs: number;
    /** The thread's heap plus the buffers it holds. */
    readonly maxMemoryBytes: number;
}

export type PdfReadResult =
    | { readonly ok: true; readonly text: string }
    /** `LIMIT`: stopped at the deadline or the memory limit. `UNREADABLE`: not a PDF the parser can open. */
    | { readonly ok: false; readonly reason: 'LIMIT' | 'UNREADABLE' };

const MEMORY_CHECK_MS = 20;

// `pagerender` is the library's own page layout with a stop once enough text is
// held; it returns '' so the library does not keep a second copy of the text.
// The console is silenced because the parser prints a line for each oddity in the
// file, and the file decides how many there are.
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
globalThis.console = { log() {}, warn() {}, error() {}, info() {} };
const pdfParse = require('pdf-parse/lib/pdf-parse.js');
let text = '';
async function pagerender(page) {
    if (text.length >= workerData.maxChars) return '';
    const { items } = await page.getTextContent();
    let line;
    let pageText = '';
    for (const item of items) {
        if (line !== undefined && line !== item.transform[5]) pageText += '\\n';
        pageText += item.str;
        line = item.transform[5];
    }
    text += '\\n\\n' + pageText;
    return '';
}
pdfParse(workerData.bytes, { max: workerData.maxPages, pagerender }).then(
    () => parentPort.postMessage({ ok: true, text: text.slice(0, workerData.maxChars) }),
    () => parentPort.postMessage({ ok: false, reason: 'UNREADABLE' }),
);
`;

export async function readPdfText(file: Uint8Array, limits: PdfReadLimits): Promise<PdfReadResult> {
    // A copy with an ArrayBuffer of its own: it is handed over to the thread, and
    // the parser reads the whole of the buffer it is given.
    const bytes = new Uint8Array(file);
    const worker = new Worker(WORKER_SOURCE, {
        eval: true,
        // The parser needs neither, so it is given neither.
        env: {},
        execArgv: [],
        workerData: { bytes, maxPages: limits.maxPages, maxChars: limits.maxChars },
        transferList: [bytes.buffer],
        resourceLimits: { maxOldGenerationSizeMb: Math.ceil(limits.maxMemoryBytes / (1024 * 1024)) },
    });
    let deadline: NodeJS.Timeout | undefined;
    let memoryCheck: NodeJS.Timeout | undefined;
    try {
        return await new Promise<PdfReadResult>((resolve, reject) => {
            const stopped = { ok: false, reason: 'LIMIT' } as const;
            deadline = setTimeout(() => resolve(stopped), limits.deadlineMs);
            // `resourceLimits` counts the heap only, and an unpacked page is a
            // buffer outside it. The thread answers this even while it is busy.
            memoryCheck = setInterval(() => {
                worker.getHeapStatistics().then(
                    (heap) => {
                        if (heap.used_heap_size + heap.external_memory > limits.maxMemoryBytes) resolve(stopped);
                    },
                    () => undefined, // The thread has just ended; its own event answers.
                );
            }, MEMORY_CHECK_MS);
            worker.once('message', resolve);
            worker.once('error', (error: NodeJS.ErrnoException) =>
                error.code === 'ERR_WORKER_OUT_OF_MEMORY' ? resolve(stopped) : reject(error),
            );
            worker.once('exit', (code) => reject(new Error(`The PDF reader ended with code ${code}`)));
        });
    } finally {
        clearTimeout(deadline);
        clearInterval(memoryCheck);
        await worker.terminate();
    }
}
