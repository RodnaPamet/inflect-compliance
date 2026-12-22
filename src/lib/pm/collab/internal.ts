/**
 * The collaboration server's private port: the app's server-side writes of a
 * PM page's content (Islestone module A25, A27a; Islestone's
 * `src/lib/collab/internal.ts`, sub-phases 4.1b and 4.1e, same licensor; its ADR 0005
 * §6.6 and owner decision 361).
 *
 * The app never writes `PageContent` itself: it calls
 * `POST /internal/pages/:pageId/apply` on the collaboration server's private
 * port, which applies the change through a direct connection as the acting
 * person and stores it, so live editors see it at once and the next store
 * keeps it. When the server cannot be reached the call answers 503 and
 * nothing changes. Its callers are a version's save and restore
 * (`usecases/pm/page-version.ts`, A27a).
 *
 *   body       {"tenantId","pageId","actorUserId","change":{"kind":"replace","contentJson":{…}}}
 *              {…,"change":{"kind":"saveVersion","name":"…"|null}}
 *              {…,"change":{"kind":"restoreVersion","versionId":"…"}}
 *              {…,"change":{"kind":"canvas","operations":[…]}}      (a canvas's, A29a)
 *   answer     200 with what the kind answers (`PageChangeAnswerSchema`)
 *   headers    x-inflect-pm-collab-timestamp: <ms>
 *              x-inflect-pm-collab-signature: base64url(HMAC-SHA256(deriveSubkey('inflect-pm-collab-internal-v1'), `<ms>.<body>`))
 *
 * A request older than 30 seconds, or a signature in any other spelling, is
 * refused. Server-only.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

import { env } from '@/env';
import { AppError } from '@/lib/errors/types';
import { CanvasOperationsSchema } from '@/lib/pm/canvas/operations';
import { PAGE_VERSION_NAME_MAX } from '@/lib/pm/pages/versions';
import { deriveSubkey } from '@/lib/security/encryption';

const PURPOSE = 'inflect-pm-collab-internal-v1';
export const INTERNAL_TIMESTAMP_HEADER = 'x-inflect-pm-collab-timestamp';
export const INTERNAL_SIGNATURE_HEADER = 'x-inflect-pm-collab-signature';
/** A signed request is refused once older than this (and this far in the future). */
export const INTERNAL_MAX_AGE_MS = 30_000;
/** The largest body the private port reads: a page's content JSON with room to spare. */
export const INTERNAL_MAX_BODY_BYTES = 8 * 1024 * 1024;

const MAC = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const Id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

export const PageChangeSchema = z.object({
    tenantId: Id,
    pageId: Id,
    actorUserId: Id,
    change: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('replace'), contentJson: z.record(z.string(), z.unknown()) }).strict(),
        // Record a saved version of the live content, with the person's name for it.
        z.object({ kind: z.literal('saveVersion'), name: z.string().min(1).max(PAGE_VERSION_NAME_MAX).nullable() }).strict(),
        // Record a before-restore version, then replace the live content with the version's.
        z.object({ kind: z.literal('restoreVersion'), versionId: Id }).strict(),
        // Add, change and remove a canvas's records (A29a).
        z.object({ kind: z.literal('canvas'), operations: CanvasOperationsSchema }).strict(),
    ]),
}).strict();
export type PageChange = z.infer<typeof PageChangeSchema>;

const VersionRef = z.object({ id: Id, number: z.number().int().positive() }).strict();

/**
 * What the private port answers: `replace` and `canvas` their `applied`; a save the version
 * it stored; a restore the version it restored to and, once stored, the
 * before-restore version (`stored: false`: in the live document, recorded by
 * the next store).
 */
export const PageChangeAnswerSchema = z
    .object({
        applied: z.boolean().optional(),
        stored: z.boolean().optional(),
        version: VersionRef.nullable().optional(),
        beforeRestoreVersion: VersionRef.nullable().optional(),
    })
    .strict();
export type PageChangeAnswer = z.infer<typeof PageChangeAnswerSchema>;

function mac(timestamp: string, body: string): Buffer {
    return createHmac('sha256', deriveSubkey(PURPOSE)).update(`${timestamp}.${body}`).digest();
}

/** The two headers that sign `body` at `now`. */
export function signInternalRequest(body: string, now: number = Date.now()): Record<string, string> {
    const timestamp = String(now);
    return {
        [INTERNAL_TIMESTAMP_HEADER]: timestamp,
        [INTERNAL_SIGNATURE_HEADER]: mac(timestamp, body).toString('base64url'),
    };
}

/** Does this signature sign `body`, and is it fresh? */
export function verifyInternalRequest(body: string, timestamp: unknown, signature: unknown, now: number = Date.now()): boolean {
    if (typeof timestamp !== 'string' || !/^[1-9]\d{0,14}$/.test(timestamp)) return false;
    if (typeof signature !== 'string' || !MAC.test(signature)) return false;
    if (Math.abs(now - Number(timestamp)) > INTERNAL_MAX_AGE_MS) return false;
    const given = Buffer.from(signature, 'base64url');
    const expected = mac(timestamp, body);
    return given.length === expected.length && timingSafeEqual(given, expected);
}

/** The collaboration server is unreachable or refused: nothing was changed. */
export class CollaborationUnavailableError extends AppError {
    constructor(message = 'The page editor service is unavailable; nothing was changed. Try again shortly.') {
        super(message, 'COLLABORATION_UNAVAILABLE', 503);
    }
}

/** The collaboration server refused the change (content that does not project, operations a canvas does not take, or a version the page does not hold): nothing was changed. */
export class CollaborationRefusedError extends AppError {
    constructor(readonly refusal: 'content' | 'not_found' = 'content') {
        super('The page editor service refused the change; nothing was changed.', 'COLLABORATION_REFUSED', 409);
    }
}

/**
 * Apply a change to a page's content through the collaboration server, as
 * `change.actorUserId`. Resolves with the server's answer when it has applied
 * it; throws `CollaborationRefusedError` (409) when the content does not
 * project or the page holds no such version, and
 * `CollaborationUnavailableError` (503) for anything else that is not a 200.
 */
export async function applyPageChange(
    change: PageChange,
    fetchImpl: typeof fetch = fetch,
    base: string | undefined = env.COLLAB_INTERNAL_URL,
): Promise<PageChangeAnswer> {
    if (!base) throw new CollaborationUnavailableError();
    const body = JSON.stringify(PageChangeSchema.parse(change));
    let res: Response;
    try {
        res = await fetchImpl(new URL(`/internal/pages/${encodeURIComponent(change.pageId)}/apply`, base), {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...signInternalRequest(body) },
            body,
            signal: AbortSignal.timeout(15_000),
        });
    } catch {
        throw new CollaborationUnavailableError();
    }
    // 422: a canvas's operations that do not hold together, refused whole.
    if (res.status === 400 || res.status === 422) throw new CollaborationRefusedError('content');
    if (res.status === 404) throw new CollaborationRefusedError('not_found');
    // A signature, or the person no longer editing: unavailable to the caller, a reason in the server's metric.
    if (!res.ok) throw new CollaborationUnavailableError();
    const answer = PageChangeAnswerSchema.safeParse(await res.json().catch(() => null));
    if (!answer.success) throw new CollaborationUnavailableError();
    return answer.data;
}
