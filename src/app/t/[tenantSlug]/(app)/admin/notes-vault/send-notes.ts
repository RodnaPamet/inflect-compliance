/**
 * Sends the chosen notes, a batch at a time and in order. An answer that never
 * arrives is asked for again with the same request, which the server counts
 * once. What cannot go on is returned with its reason, so nothing is lost and
 * the person decides.
 */
import type { FinishedNotesImport, NoteAnswer, NotesBatchResult } from '@/app-layer/usecases/notes-vault';
import { NOTES_BATCH_MAX_REQUEST_BYTES, NOTES_PER_BATCH } from '@/lib/knowledge/notes-vault';

/** `body` is null when the answer was cut short. */
export interface Answer {
    readonly status: number;
    readonly body: unknown;
}

export interface Sender {
    /** Null when no answer came. */
    readonly post: (path: string, body: unknown, signal: AbortSignal) => Promise<Answer | null>;
    /** Ends early when the signal does. */
    readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
}

export interface NoteToSend {
    readonly path: string;
    readonly text: string;
}

/** The import this page runs. `sent` and `answers` grow as batches are answered. */
export interface ImportRun {
    readonly importId: string;
    readonly notes: readonly NoteToSend[];
    sent: number;
    /** By path. A batch sent again can answer a note differently, and the last answer counts. */
    readonly answers: Map<string, NoteAnswer>;
}

export interface Refusal {
    /** The server's reason, `SIGNED_OUT` when the session has ended, or null when it gave none. */
    readonly reason: string | null;
    readonly body: unknown;
    /** Asking the same thing later can succeed. */
    readonly again: boolean;
}

export type Outcome<T> = { readonly ok: true; readonly body: T } | ({ readonly ok: false } & Refusal);

const WAITS_MS = [1_000, 2_000, 4_000, 8_000, 16_000];
const RATE_LIMIT_WINDOW_S = 60;

function field(value: unknown, name: string): unknown {
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[name] : undefined;
}

/** What a refusal says beside its sentence: `reason`, `removing`, … */
export const detailOf = (body: unknown, name: string): unknown => field(field(field(body, 'error'), 'details'), name);

/** One request, asked again while the server gives no answer to it. Returns null once the signal has ended. */
export async function ask<T>(sender: Sender, path: string, body: unknown, signal: AbortSignal): Promise<Outcome<T> | null> {
    for (let tries = 0; ; tries++) {
        const answer = await sender.post(path, body, signal);
        if (signal.aborted) return null;
        const status = answer?.status ?? 0;
        const answered = answer !== null && (status < 400 ? answer.body !== null : status < 500 && status !== 429);
        if (answer !== null && answered && status < 400) return { ok: true, body: answer.body as T };
        // The person can sign in elsewhere and go on: the import is still open.
        if (status === 401) return { ok: false, reason: 'SIGNED_OUT', body: answer?.body ?? null, again: true };
        const reason = detailOf(answer?.body, 'reason');
        if (answered || tries === WAITS_MS.length) {
            return { ok: false, reason: typeof reason === 'string' ? reason : null, body: answer?.body ?? null, again: !answered };
        }
        const retryAfter = Number(field(field(answer?.body, 'error'), 'retryAfterSeconds'));
        await sender.wait(status === 429 ? (retryAfter > 0 ? retryAfter : RATE_LIMIT_WINDOW_S) * 1_000 : WAITS_MS[tries], signal);
        if (signal.aborted) return null;
    }
}

function nextBatch(run: ImportRun): readonly NoteToSend[] {
    let batch = run.notes.slice(run.sent, run.sent + NOTES_PER_BATCH);
    while (batch.length > 1 && new TextEncoder().encode(JSON.stringify(batch)).length > NOTES_BATCH_MAX_REQUEST_BYTES - 1024) {
        batch = batch.slice(0, batch.length >> 1);
    }
    return batch;
}

/** Sends what is left of the run, then finishes it. Null once the signal has ended. */
export async function sendAndFinish(
    run: ImportRun,
    sender: Sender,
    signal: AbortSignal,
    onSent: (sent: number) => void,
    confirmRemoval?: number,
): Promise<Outcome<FinishedNotesImport> | null> {
    while (run.sent < run.notes.length) {
        const notes = nextBatch(run);
        const outcome = await ask<NotesBatchResult>(sender, '/import/batches', { importId: run.importId, sentBefore: run.sent, notes }, signal);
        if (outcome === null || !outcome.ok) return outcome;
        for (const answer of outcome.body.notes) run.answers.set(answer.path, answer);
        run.sent += notes.length;
        onSent(run.sent);
    }
    return ask(sender, '/import/finish', { importId: run.importId, ...(confirmRemoval === undefined ? {} : { confirmRemoval }) }, signal);
}
