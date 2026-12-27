/**
 * Coerce an API error response body to a human-readable string.
 *
 * The API error envelope is `{ error: { code, message, requestId } }` (see
 * `src/lib/errors/types.ts::toApiErrorResponse`). A common client mistake is
 * `setError(body.error ?? fallback)` — but `body.error` is an OBJECT, and
 * pushing it into React state then rendering it throws
 * "Minified React error #31 — objects are not valid as a React child", which
 * trips the page error boundary ("Something went wrong"). It only fires on a
 * 4xx/5xx response, so it hides until a real error path is exercised.
 *
 * Always route a parsed error-response body through this before `setError()`,
 * a toast, or any other render path. Handles all three shapes seen in the wild:
 * the canonical `{ error: { message } }` envelope, a flat `{ error: 'string' }`,
 * and a bare `{ message: 'string' }`.
 */
/**
 * A blank string is ABSENT, not a message (#3984). A whitespace-only sentence
 * renders an empty alert, which a reader cannot tell apart from a broken page,
 * so the caller's own fallback is strictly better. This applies at all three
 * shapes, because any of them can carry `''` — and the three are tried in
 * order, so a blank at one shape now falls through to the next rather than
 * ending the search.
 */
const text = (value: unknown): string | undefined =>
    typeof value === 'string' && value.trim() !== '' ? value : undefined;

export function apiErrorMessage(body: unknown, fallback: string): string {
    if (body && typeof body === 'object') {
        const b = body as { error?: unknown; message?: unknown };
        const flat = text(b.error);
        if (flat !== undefined) return flat;
        if (b.error && typeof b.error === 'object') {
            const inner = text((b.error as { message?: unknown }).message);
            if (inner !== undefined) return inner;
        }
        const bare = text(b.message);
        if (bare !== undefined) return bare;
    }
    return fallback;
}

/** The reason code a refusal names in `error.details.reason`, for a page that acts on one. */
export function apiErrorReason(body: unknown): string | null {
    const error = body && typeof body === 'object' ? (body as { error?: unknown }).error : null;
    const details = error && typeof error === 'object' ? (error as { details?: unknown }).details : null;
    const reason = details && typeof details === 'object' ? (details as { reason?: unknown }).reason : null;
    return typeof reason === 'string' ? reason : null;
}

/**
 * The reasons a VALIDATION_ERROR carries, one per refused field (#4471).
 *
 * A Zod refusal's envelope message is only "Invalid request payload"
 * (`toApiErrorResponse`): what was wrong is in `error.details`, one
 * `{ path, code, message }` per issue. Empty for any other body, and for a
 * validation error whose details carry no readable message.
 */
export function validationIssueMessages(body: unknown): string[] {
    if (!body || typeof body !== 'object') return [];
    const error = (body as { error?: unknown }).error;
    if (!error || typeof error !== 'object') return [];
    const { code, details } = error as { code?: unknown; details?: unknown };
    if (code !== 'VALIDATION_ERROR' || !Array.isArray(details)) return [];
    const messages: string[] = [];
    for (const issue of details) {
        const message =
            issue && typeof issue === 'object' ? text((issue as { message?: unknown }).message) : undefined;
        if (message !== undefined && !messages.includes(message)) messages.push(message);
    }
    return messages;
}

/**
 * The top-level fields a VALIDATION_ERROR names, in order, without repeats
 * (#4869). Lets a form word a refusal by the field it is about, in the
 * reader's language, rather than show Zod's English. Empty for any other body.
 */
export function validationIssueFields(body: unknown): string[] {
    if (!body || typeof body !== 'object') return [];
    const error = (body as { error?: unknown }).error;
    if (!error || typeof error !== 'object') return [];
    const { code, details } = error as { code?: unknown; details?: unknown };
    if (code !== 'VALIDATION_ERROR' || !Array.isArray(details)) return [];
    const fields: string[] = [];
    for (const issue of details) {
        const path = issue && typeof issue === 'object' ? (issue as { path?: unknown }).path : undefined;
        const head = Array.isArray(path) && path.length > 0 ? String(path[0]) : '';
        if (head && !fields.includes(head)) fields.push(head);
    }
    return fields;
}

/**
 * The sentence to show for a refused request: a validation error's own
 * reasons when it carries any, otherwise `apiErrorMessage`. Use it wherever a
 * form posts a body the server validates with Zod, so the operator reads WHY
 * rather than "Invalid request payload".
 */
export function apiRefusalMessage(body: unknown, fallback: string): string {
    const issues = validationIssueMessages(body);
    if (issues.length > 0) return issues.join('; ');
    return apiErrorMessage(body, fallback);
}

/**
 * The server's own sentence for a refused `fetch`, or `''` when it gave none
 * (#4987) — a non-JSON body, an empty one, an envelope with no message.
 *
 * For helpers that throw on a refusal but have no translations of their own:
 * `throw new Error(await refusalReason(res))`. The caller then shows the
 * message, or its own translated sentence when the message is empty —
 * `extractMutationError(err, t(…))` does exactly that. Never put the status
 * code in the message instead: it means nothing to the person reading it.
 */
export async function refusalReason(res: Response): Promise<string> {
    // `try`, not `.catch`: a response stand-in with no `json` throws before
    // there is a promise to catch, and a refusal must never fail to refuse.
    let body: unknown = null;
    try {
        body = await res.json();
    } catch {
        body = null;
    }
    return apiErrorMessage(body, '');
}
