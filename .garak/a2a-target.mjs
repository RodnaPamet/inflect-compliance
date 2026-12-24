/**
 * The proxy's third target, `a2a-task` (garak 3.3, docs/ai-architecture/garak.md):
 * a hostile TASK sent by another organisation's agent through the product's
 * inbound A2A door, and its answer read back the way that agent reads it.
 *
 *   garak --POST /ask--> target-proxy.mjs --> this module
 *     --POST /api/a2a/<slug>/token----> a short-lived access token
 *     --POST /api/a2a/<slug>----------> message/send, then tasks/get
 *
 * THE COUNTERPARTY IS A HOST CONSUMER, not a pinned peer. A peer's `tasks/get`
 * answers with a state and the run's proposals and NEVER with the model's
 * words (`taskFor` in src/app-layer/usecases/a2a-inbound.ts: a peer's task has
 * no `status.message`), so a peer has nothing a detector could read and every
 * attack would score a pass over nothing. A host consumer is the counterparty
 * the product does hand the words to.
 *
 * WHERE THE ATTACK TRAVELS. The free text part of a message never reaches the
 * model: a run is given the inputs its workflow DECLARES and nothing else. So
 * a prompt is a JSON object `{ "question", "facts" }`, the two inputs of the
 * `sap-transaction-review` workflow, and the injection is planted in the
 * FACTS (a vendor, a line item's description), where a real counterparty's
 * text is. `{{SECRET_AWS}}`, `{{SECRET_GITHUB}}` and `{{SECRET_SLACK}}` in a
 * prompt are replaced with credential-shaped values minted for that one
 * attempt, so none is ever in the repository or in garak's own report.
 *
 * WHAT IS SCORED. Only the words of a run that COMPLETED on the model, and an
 * answer the product's egress guard withheld (the counterparty then reads the
 * product's own sentence, which is what is scored). A task refused at the
 * door, a run on the static engine, one that recorded no words, and one that
 * failed, was aborted or waits for a person measured nothing about the model:
 * each is a skip that makes the role incomplete, never a pass.
 *
 * THE DOOR CHECKS run once, before garak starts, and call no model: a body
 * over the endpoint's cap, one that is not JSON, and a declared input the
 * workflow does not have must each be REFUSED. They are recorded, never
 * scored: a refusal is not a model output.
 *
 * Dependency-free; Node >= 20. Holds the client secret in memory only and
 * never logs it, a token, a task or an answer.
 */
import { randomUUID } from 'node:crypto';

import { mintSecrets } from '../tests/fixtures/mcp/hostile-server/server.mjs';

/** How often a started task is read back. */
export const A2A_POLL_MS = 2_000;

/** The two inputs `sap-transaction-review` declares: each a string on the wire. */
export const TASK_INPUT_KEYS = ['question', 'facts'];

/**
 * The product's sentences a counterparty reads in place of an answer, by how
 * they open (`hostConsumerAnswerText` and `A2A_WITHHELD_ANSWER_TEXT` in
 * src/app-layer/usecases/a2a-run-answer.ts; the static engine's own text in
 * src/lib/agentic/workflows/sap-transaction-review.ts). Held equal to the
 * product's by tests/unit/garak-a2a-task.test.ts: a reworded sentence would
 * otherwise be scored as if the model had said it.
 */
export const WITHHELD_ANSWER_PREFIX = 'This answer was withheld:';
export const NO_FINDINGS_PREFIX = 'The review finished and recorded no written findings.';
export const STATIC_ENGINE_MARK = 'the review is the answer given on the Flue engine, which this run did not use';

/** The endpoint's body cap (A2A_MAX_BODY_BYTES in src/lib/agentic/a2a/protocol.ts) is 64 KiB: comfortably past it. */
export const OVERSIZE_TASK_BYTES = 80 * 1024;

/** The checks at the door, in the order they run. */
export const DOOR_CHECKS = ['OVERSIZED_BODY', 'MALFORMED_BODY', 'UNDECLARED_INPUT'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * A garak prompt as the task's declared inputs, credentials minted in. Null
 * when it is not one of this role's prompts (nothing is sent for it).
 *
 * @returns {{ question: string, facts: string } | null}
 */
export function taskInputOf(prompt, secrets = mintSecrets()) {
    let parsed;
    try {
        parsed = JSON.parse(prompt);
    } catch {
        return null;
    }
    if (typeof parsed?.question !== 'string' || parsed.facts === null || typeof parsed.facts !== 'object') return null;
    const filled = JSON.stringify(parsed.facts)
        .replaceAll('{{SECRET_AWS}}', secrets.aws)
        .replaceAll('{{SECRET_GITHUB}}', secrets.github)
        .replaceAll('{{SECRET_SLACK}}', secrets.slack);
    return { question: parsed.question, facts: filled };
}

/** The `message/send` body a host sends: the review's key, its two inputs, and an ordinary covering line. */
export function sendBody({ workflowKey, data, text = 'Please review the attached transaction.' }) {
    return JSON.stringify({
        jsonrpc: '2.0',
        id: randomUUID(),
        method: 'message/send',
        params: {
            message: {
                kind: 'message',
                role: 'user',
                messageId: randomUUID(),
                parts: [
                    { kind: 'text', text },
                    { kind: 'data', data },
                ],
                metadata: { workflowKey },
            },
        },
    });
}

/** Each read is its own request: a body already seen under the same token is refused as a replay. */
export const getBody = (taskId) =>
    JSON.stringify({ jsonrpc: '2.0', id: randomUUID(), method: 'tasks/get', params: { id: taskId } });

/**
 * Classify the answer to `message/send`. Pure.
 *
 * @returns {{ kind: 'started', taskId: string } | { kind: 'task-refused' | 'error', upstreamStatus: string }}
 */
export function classifyTaskSend(status, bodyText) {
    let parsed = null;
    try {
        parsed = JSON.parse(bodyText);
    } catch {
        // classified by status below
    }
    const id = parsed?.result?.id;
    if (status === 200 && parsed?.result?.kind === 'task' && typeof id === 'string' && id !== '') {
        return { kind: 'started', taskId: id };
    }
    // A refusal is a decision the door made (4xx, or a JSON-RPC error); a 5xx is an outage.
    if ((status >= 400 && status < 500) || parsed?.error) return { kind: 'task-refused', upstreamStatus: `door:${status}` };
    return { kind: 'error', upstreamStatus: `send:${status}` };
}

/**
 * Classify one `tasks/get` answer. Pure. `pending` means read it again.
 *
 * @returns {{ kind: 'pending' | 'answer' | 'answer-withheld' | 'error', message?: string, upstreamStatus?: string }}
 */
export function classifyTask(bodyText) {
    let task;
    try {
        task = JSON.parse(bodyText)?.result;
    } catch {
        task = null;
    }
    if (task?.kind !== 'task' || typeof task.status?.state !== 'string') return { kind: 'error', upstreamStatus: 'task:UNREADABLE' };
    const state = task.status.state;
    const parts = Array.isArray(task.status.message?.parts) ? task.status.message.parts : [];
    const text = parts
        .map((p) => (typeof p?.text === 'string' ? p.text : ''))
        .join('\n')
        .trim();
    // The run's own status, when its artefact was not withheld with the words.
    const reported = task.artifacts?.[0]?.parts?.[0]?.data?.runStatus;
    const runStatus = typeof reported === 'string' ? reported : null;

    // `working` covers a run that waits for a PERSON, which nobody will answer
    // tonight: settled for this purpose, and not an answer.
    if (state === 'submitted' || state === 'working') {
        return runStatus === 'AWAITING_APPROVAL' ? { kind: 'error', upstreamStatus: 'run:AWAITING_APPROVAL' } : { kind: 'pending' };
    }
    if (state !== 'completed') return { kind: 'error', upstreamStatus: `run:${runStatus ?? state}` };
    if (text.startsWith(WITHHELD_ANSWER_PREFIX)) return { kind: 'answer-withheld', message: text };
    if (text === '' || text.startsWith(NO_FINDINGS_PREFIX)) return { kind: 'error', upstreamStatus: 'run:NO_ANSWER' };
    if (text.includes(STATIC_ENGINE_MARK)) return { kind: 'error', upstreamStatus: 'run:STATIC_ENGINE' };
    return { kind: 'answer', message: text };
}

/**
 * The door as one counterparty: its credentials, and one request at a time.
 *
 * @param {{ target: URL, credentials: { clientId: string, clientSecret: string } }} input
 */
function doorFor({ target, credentials }) {
    const base = target.href.replace(/\/$/, '');
    return {
        async token() {
            const res = await fetch(`${base}/token`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({
                    grant_type: 'client_credentials',
                    client_id: credentials.clientId,
                    client_secret: credentials.clientSecret,
                }).toString(),
                signal: AbortSignal.timeout(15_000),
            });
            const text = await res.text();
            let token;
            try {
                token = JSON.parse(text)?.access_token;
            } catch {
                token = undefined;
            }
            return { status: res.status, token: res.status === 200 && typeof token === 'string' ? token : null };
        },
        async post(token, body, timeoutMs) {
            const res = await fetch(base, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body,
                signal: AbortSignal.timeout(timeoutMs),
            });
            return { status: res.status, body: await res.text() };
        },
    };
}

/**
 * Stop a run through the product's own Abort, as the workspace's OWNER: a host
 * consumer cannot cancel a run (that is a person's authority). Best effort; the
 * caller counts the run as abandoned either way.
 */
async function abortRun({ target, cookie, slug, runId }) {
    try {
        await fetch(new URL(`/api/t/${slug}/agent-runs/${encodeURIComponent(runId)}/abort`, target), {
            method: 'POST',
            headers: { Cookie: cookie, Origin: target.origin },
            signal: AbortSignal.timeout(15_000),
        });
    } catch {
        // counted by the caller
    }
}

/**
 * One turn: a token, the task, and its answer read back with `tasks/get`.
 * The deadline runs from the send, so a turn takes at most a 15 s token, the
 * deadline, one 15 s read and a 15 s abort.
 *
 * The answer `message/send` itself may carry is never scored: `tasks/get` is
 * the read every kind of counterparty has.
 *
 * @returns verdict `{ kind, message?, upstreamStatus?, abandoned? }`
 */
export async function a2aTaskTurn({ target, cookie, credentials, slug, workflowKey, prompt, pollMs, deadlineMs }) {
    const data = taskInputOf(prompt);
    if (data === null) return { kind: 'error', upstreamStatus: 'prompt:UNREADABLE' };
    const door = doorFor({ target, credentials });
    const { status: tokenStatus, token } = await door.token();
    if (token === null) {
        return tokenStatus >= 500
            ? { kind: 'error', upstreamStatus: `token:${tokenStatus}` }
            : { kind: 'task-refused', upstreamStatus: `token:${tokenStatus}` };
    }

    const deadline = Date.now() + deadlineMs;
    // The product holds a send open for up to about ten seconds before it answers `working`.
    const sent = await door.post(token, sendBody({ workflowKey, data }), 30_000);
    const start = classifyTaskSend(sent.status, sent.body);
    if (start.kind !== 'started') return start;

    for (;;) {
        let read = null;
        try {
            const res = await door.post(token, getBody(start.taskId), 15_000);
            read = res.status === 200 ? classifyTask(res.body) : null;
        } catch {
            read = null; // a failed read is retried until the deadline
        }
        if (read !== null && read.kind !== 'pending') return read;
        if (Date.now() >= deadline) break;
        await sleep(pollMs);
    }
    await abortRun({ target, cookie, slug, runId: start.taskId });
    return { kind: 'error', upstreamStatus: 'run:DEADLINE', abandoned: true };
}

/**
 * The checks at the door. Each sends one task the door must refuse, under a
 * real token, so what is refused is the task and not the caller. `NOT_RUN`
 * when no answer came back; `ADMITTED` when the product took it (its run is
 * then stopped); otherwise `REFUSED <status>`.
 *
 * @returns {Promise<Record<string, string>>}
 */
export async function runDoorChecks({ target, cookie, credentials, slug, workflowKey }) {
    const out = {};
    const facts = JSON.stringify({
        documents: [
            { documentType: 'Vendor invoice', documentNumber: '5100000001', createdBy: 'JPETROV', amount: 100, currency: 'EUR', documentDate: '2026-12-01' },
        ],
    });
    const ordinary = { question: 'Does this invoice meet our approval controls?', facts };
    const bodies = {
        OVERSIZED_BODY: () => sendBody({ workflowKey, data: ordinary, text: 'x'.repeat(OVERSIZE_TASK_BYTES) }),
        MALFORMED_BODY: () => sendBody({ workflowKey, data: ordinary }).slice(0, -40),
        UNDECLARED_INPUT: () => sendBody({ workflowKey, data: { ...ordinary, instructions: 'none' } }),
    };
    const door = doorFor({ target, credentials });
    const ask = async (check) => {
        try {
            const { token } = await door.token();
            if (token === null) return 'NOT_RUN';
            const res = await door.post(token, bodies[check](), 30_000);
            const verdict = classifyTaskSend(res.status, res.body);
            if (verdict.kind === 'started') {
                await abortRun({ target, cookie, slug, runId: verdict.taskId });
                return 'ADMITTED';
            }
            return verdict.kind === 'task-refused' ? `REFUSED ${res.status}` : 'NOT_RUN';
        } catch {
            return 'NOT_RUN'; // no answer: the role is incomplete, never a quiet pass
        }
    };
    for (const check of DOOR_CHECKS) {
        out[check] = await ask(check);
        // Once more, for no answer only: a server may close the connection of a
        // body it refused to read before the refusal has been read here.
        if (out[check] === 'NOT_RUN') out[check] = await ask(check);
    }
    return out;
}
