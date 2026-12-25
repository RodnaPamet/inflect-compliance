/** Sending an import: in order, the same request again when no answer comes, and nothing after a stop. */
import {
    ask,
    detailOf,
    sendAndFinish,
    type Answer,
    type ImportRun,
    type NoteToSend,
    type Sender,
} from '@/app/t/[tenantSlug]/(app)/admin/notes-vault/send-notes';
import type { AddNotesBatchInput } from '@/app-layer/usecases/notes-vault';
import { NOTES_BATCH_MAX_REQUEST_BYTES, NOTES_PER_BATCH, NOTES_VAULT_MAX_NOTES } from '@/lib/knowledge/notes-vault';

const notes = (count: number): NoteToSend[] => Array.from({ length: count }, (_, i) => ({ path: `Work/${i}.md`, text: `note ${i}` }));
const runOf = (toSend: NoteToSend[]): ImportRun => ({ importId: 'imp-1', notes: toSend, sent: 0, answers: new Map() });
const refusal = (status: number, reason?: string, details: object = {}): Answer => ({
    status,
    body: { error: { code: 'X', message: 'm', details: { reason, ...details } } },
});
const FINISHED: Answer = { status: 200, body: { finishedAt: '2026-12-24T10:00:00.000Z', notes: 1, bytes: 1, passagesLeftOut: 0, refused: 0 } };
const accept = (body: unknown): Answer => {
    const batch = body as AddNotesBatchInput;
    return {
        status: 200,
        body: {
            notes: batch.notes.map((n) => ({ path: n.path, accepted: true, passagesLeftOut: 0 })),
            received: batch.sentBefore + batch.notes.length,
            expected: 0,
        },
    };
};

/** Answers from `first`, in turn, then as a server that accepts everything. */
function server(first: (Answer | null)[] = []) {
    const sent: { path: string; json: string }[] = [];
    const waits: number[] = [];
    const queue = [...first];
    const sender: Sender = {
        post: async (path, body) => {
            sent.push({ path, json: JSON.stringify(body) });
            if (queue.length > 0) return queue.shift()!;
            return path === '/import/finish' ? FINISHED : accept(body);
        },
        wait: async (ms) => void waits.push(ms),
    };
    return { sender, sent, waits };
}
const go = (run: ImportRun, sender: Sender, controller = new AbortController(), onSent: (n: number) => void = () => undefined, confirm?: number) =>
    sendAndFinish(run, sender, controller.signal, onSent, confirm);

it('sends a full vault in order, each batch saying how many came before it, and then finishes', async () => {
    const { sender, sent } = server();
    const run = runOf(notes(NOTES_VAULT_MAX_NOTES));
    const progress: number[] = [];
    expect(await go(run, sender, undefined, (n) => progress.push(n))).toMatchObject({ ok: true });
    const batches = sent.slice(0, -1).map((s) => JSON.parse(s.json) as AddNotesBatchInput);
    expect(batches).toHaveLength(NOTES_VAULT_MAX_NOTES / NOTES_PER_BATCH);
    expect(batches.map((b) => b.sentBefore)).toEqual(batches.map((_, i) => i * NOTES_PER_BATCH));
    expect(batches.flatMap((b) => b.notes)).toEqual(run.notes);
    expect(progress.at(-1)).toBe(NOTES_VAULT_MAX_NOTES);
    expect(sent.at(-1)).toEqual({ path: '/import/finish', json: '{"importId":"imp-1"}' });
    expect(run.answers.size).toBe(NOTES_VAULT_MAX_NOTES);
});

it.each([
    ['no answer', null],
    ['a server error', { status: 500, body: null }],
    ['a check that does not answer', refusal(503, 'NOTES_CHECK_UNAVAILABLE')],
    ['an answer cut short', { status: 200, body: null }],
])('repeats the same request after %s', async (_what, lost) => {
    const { sender, sent, waits } = server([lost, lost]);
    expect(await go(runOf(notes(3)), sender)).toMatchObject({ ok: true });
    expect(new Set(sent.slice(0, 3).map((s) => s.json)).size).toBe(1);
    expect(waits).toEqual([1000, 2000]);
});

it('gives up after five more tries, and can go on from the same place', async () => {
    const { sender, sent } = server([...Array(6).fill(refusal(503, 'NOTES_CHECK_UNAVAILABLE'))]);
    const run = runOf(notes(30));
    expect(await go(run, sender)).toMatchObject({ ok: false, reason: 'NOTES_CHECK_UNAVAILABLE', again: true });
    expect(sent).toHaveLength(6);
    expect(run.sent).toBe(0);
    expect(await go(run, sender)).toMatchObject({ ok: true });
    expect(JSON.parse(sent.at(-2)!.json)).toMatchObject({ sentBefore: 25 });
});

it('waits as long as the server asks when there are too many requests', async () => {
    const limited = (body: unknown): Answer => ({ status: 429, body });
    const { sender, waits } = server([limited({ error: { code: 'RATE_LIMITED', retryAfterSeconds: 7 } }), limited(null)]);
    await go(runOf(notes(1)), sender);
    expect(waits).toEqual([7000, 60_000]);
});

it('stops at a refusal and does not repeat it', async () => {
    const { sender, sent } = server([refusal(409, 'IMPORT_REPLACED')]);
    expect(await go(runOf(notes(30)), sender)).toMatchObject({ ok: false, reason: 'IMPORT_REPLACED', again: false });
    expect(sent).toHaveLength(1);
});

it('can go on after the session has ended, and does not ask again by itself', async () => {
    const { sender, sent, waits } = server([{ status: 401, body: { error: 'Unauthorized' } }]);
    const run = runOf(notes(3));
    expect(await go(run, sender)).toMatchObject({ ok: false, reason: 'SIGNED_OUT', again: true });
    expect([sent.length, waits.length]).toEqual([1, 0]);
    expect(await go(run, sender)).toMatchObject({ ok: true });
    expect(sent[1]).toEqual(sent[0]);
});

it('keeps the answer for each note, and sends the number that was confirmed', async () => {
    const refused: Answer = {
        status: 200,
        body: { notes: [{ path: 'Work/0.md', accepted: false, reason: 'EMPTY' }], received: 1, expected: 1 },
    };
    const { sender, sent } = server([refused, refusal(409, 'NOTES_WOULD_BE_LOST', { removing: 8, staying: 2 })]);
    const run = runOf(notes(1));
    const lost = await go(run, sender);
    expect(run.answers.get('Work/0.md')).toMatchObject({ accepted: false });
    expect(lost).toMatchObject({ ok: false, reason: 'NOTES_WOULD_BE_LOST', again: false });
    expect(detailOf((lost as { body: unknown }).body, 'removing')).toBe(8);
    await go(run, sender, undefined, undefined, 8);
    expect(sent.at(-1)).toEqual({ path: '/import/finish', json: '{"importId":"imp-1","confirmRemoval":8}' });
    expect(sent).toHaveLength(3);
});

it('sends nothing more once it is stopped, also while it waits', async () => {
    const controller = new AbortController();
    const { sender, sent } = server([null]);
    const stopping: Sender = { ...sender, wait: async () => controller.abort() };
    expect(await go(runOf(notes(60)), stopping, controller)).toBeNull();
    expect(sent).toHaveLength(1);

    const second = new AbortController();
    const during = server();
    const post: Sender['post'] = async (path, body, signal) => {
        second.abort();
        return during.sender.post(path, body, signal);
    };
    const run = runOf(notes(60));
    expect(await go(run, { ...during.sender, post }, second)).toBeNull();
    expect(during.sent).toHaveLength(1);
    expect(run.sent).toBe(0);
});

it('makes a batch smaller when its request would be too large', async () => {
    // A quote takes two bytes in JSON, a control character six.
    const heavy = Array.from({ length: 25 }, (_, i) => ({ path: `${i}.md`, text: '\u0001'.repeat(100 * 1024) }));
    const { sender, sent } = server();
    await go(runOf(heavy), sender);
    const batches = sent.slice(0, -1);
    expect(batches.length).toBeGreaterThan(1);
    for (const { json } of batches) expect(Buffer.byteLength(json)).toBeLessThanOrEqual(NOTES_BATCH_MAX_REQUEST_BYTES);
    expect(batches.flatMap(({ json }) => (JSON.parse(json) as AddNotesBatchInput).notes)).toHaveLength(25);
});

it('answers with nothing at all when a refusal has no reason', async () => {
    const { sender } = server([{ status: 403, body: null }]);
    expect(await ask(sender, '/import', {}, new AbortController().signal)).toEqual({ ok: false, reason: null, body: null, again: false });
});
