/**
 * THE v1.0 WIRE SHAPES OF A HOST CONSUMER'S MESSAGES (#6149).
 *
 * The handlers build and read every task and message in the v0.3 shape: a
 * `kind` member on the task, the message and each part; roles `user` and
 * `agent`; parts `{ kind: 'text', text }`. v1.0 is protobuf JSON, and spells
 * the same things differently: no `kind` anywhere, roles `ROLE_USER` and
 * `ROLE_AGENT`, a part is a oneof (`{ text }`, `{ data }`, `{ url }`,
 * `{ raw }`), and `SendMessage`'s answer is the oneof `SendMessageResponse`,
 * `{ task }`. A strict v1.0 client rejects a field it does not know, so the
 * v0.3 shape is not a dialect it tolerates.
 *
 * So this module translates at the edge, in both directions, and only for a
 * caller that negotiated v1.0:
 *
 *   - `v1MessageToV03` turns an incoming v1.0 `Message` into the v0.3 one the
 *     parser validates. A message that already carries `kind` is left alone,
 *     so a v1.0 caller written against the earlier lenient answer still works.
 *   - `v1WireTask` / `v1SendMessageResponse` / `v1StreamResponse` turn an
 *     answer into v1.0, AFTER the egress guard has seen it: a relabelling of
 *     what the guard let leave, never a second source of content.
 *
 * Every field these produce is a field of the vendored proto
 * (`tests/fixtures/a2a/a2a-v1.0.1.proto`), checked by
 * `tests/unit/a2a-v1-wire.test.ts`. A pinned peer never passes through here:
 * its answers are signed over their exact bytes, and stay v0.3.
 *
 * Pure: no I/O.
 */

type Json = Record<string, unknown>;

const isRecord = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** v1.0 role names, both directions. */
const ROLE_TO_V03: Readonly<Record<string, 'user' | 'agent'>> = { ROLE_USER: 'user', ROLE_AGENT: 'agent' };
const ROLE_TO_V1: Readonly<Record<string, 'ROLE_USER' | 'ROLE_AGENT'>> = { user: 'ROLE_USER', agent: 'ROLE_AGENT' };

/**
 * One v1.0 `Part` as the v0.3 parser reads it, or `null` when it is not a part
 * at all. `url` and `raw` are files, which the parser refuses by name; a
 * `mediaType` or `filename` on a text or data part says nothing the parser
 * reads, and is dropped.
 */
function v1PartToV03(part: unknown): Json | null {
    if (!isRecord(part)) return null;
    const meta = part.metadata === undefined ? {} : { metadata: part.metadata };
    const content = ['text', 'data', 'url', 'raw'].filter((k) => part[k] !== undefined);
    if (content.length !== 1) return null;
    if (content[0] === 'text') return { kind: 'text', text: part.text, ...meta };
    if (content[0] === 'data') return { kind: 'data', data: part.data, ...meta };
    return { kind: 'file' };
}

/**
 * An incoming v1.0 `Message`, in the v0.3 shape. Returned unchanged when it
 * already has `kind` (the v0.3 shape) or is not an object; `null` when it is a
 * v1.0 message that cannot be translated, which the caller refuses as invalid
 * parameters.
 */
export function v1MessageToV03(message: unknown): unknown {
    if (!isRecord(message) || message.kind !== undefined) return message;
    const role = typeof message.role === 'string' ? ROLE_TO_V03[message.role] : undefined;
    if (!role || !Array.isArray(message.parts)) return null;
    const parts = message.parts.map(v1PartToV03);
    if (parts.some((p) => p === null)) return null;
    const rest = { ...message };
    delete rest.role;
    delete rest.parts;
    return { kind: 'message', role, parts, ...rest };
}

/**
 * An incoming v1.0 `SendMessageConfiguration`, in the v0.3 shape: v1.0 renamed
 * `blocking` to its negation `returnImmediately`, and `pushNotificationConfig`
 * to `taskPushNotificationConfig`. Unknown members pass through, so the
 * parser's strict schema still refuses them.
 */
export function v1ConfigurationToV03(configuration: unknown): unknown {
    if (!isRecord(configuration)) return configuration;
    const out: Json = { ...configuration };
    if ('returnImmediately' in out) {
        const r = out.returnImmediately;
        delete out.returnImmediately;
        if (typeof r !== 'boolean') return null;
        if (out.blocking === undefined) out.blocking = !r;
    }
    if ('taskPushNotificationConfig' in out) {
        out.pushNotificationConfig = out.taskPushNotificationConfig;
        delete out.taskPushNotificationConfig;
    }
    return out;
}

/** One outgoing part in v1.0: the oneof member, without `kind`. */
function v1WirePart(part: unknown): unknown {
    if (!isRecord(part)) return part;
    const out = { ...part };
    delete out.kind;
    return out;
}

/** One outgoing message in v1.0. */
function v1WireMessage(message: unknown): unknown {
    if (!isRecord(message)) return message;
    const out: Json = { ...message };
    delete out.kind;
    if (typeof out.role === 'string') out.role = ROLE_TO_V1[out.role] ?? 'ROLE_UNSPECIFIED';
    if (Array.isArray(out.parts)) out.parts = out.parts.map(v1WirePart);
    return out;
}

/** One outgoing artifact in v1.0. */
function v1WireArtifact(artifact: unknown): unknown {
    if (!isRecord(artifact)) return artifact;
    return Array.isArray(artifact.parts) ? { ...artifact, parts: artifact.parts.map(v1WirePart) } : artifact;
}

/**
 * A task as v1.0's `Task`: no `kind`, its status message and artifacts in v1.0
 * too. The state is already v1.0's (`taskFor` relabels it for a v1.0 caller).
 */
export function v1WireTask(task: unknown): unknown {
    if (!isRecord(task)) return task;
    const out: Json = { ...task };
    delete out.kind;
    if (isRecord(out.status) && out.status.message !== undefined) {
        out.status = { ...out.status, message: v1WireMessage(out.status.message) };
    }
    if (Array.isArray(out.artifacts)) out.artifacts = out.artifacts.map(v1WireArtifact);
    if (Array.isArray(out.history)) out.history = out.history.map(v1WireMessage);
    return out;
}

/** `SendMessage`'s answer: the oneof `SendMessageResponse`, always a task here. */
export function v1SendMessageResponse(task: unknown): { readonly task: unknown } {
    return { task: v1WireTask(task) };
}

/** One event of `SendStreamingMessage` or `SubscribeToTask`: the oneof `StreamResponse`. */
export function v1StreamResponse(task: unknown): { readonly task: unknown } {
    return { task: v1WireTask(task) };
}
