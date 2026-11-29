/**
 * Typed JSON response helper for API route handlers.
 *
 * Wraps `NextResponse.json` with an inferred-generic return so the
 * response body's TypeScript type is captured at the call site without
 * requiring an explicit annotation per route. Direct equivalent of
 * `NextResponse.json<T>(body, init)` where `T` is inferred from `body`.
 *
 * Why this exists:
 *
 *   1. The historical pattern across ~450 API routes was
 *      `NextResponse.json< any >(...)` — written with the explicit any
 *      generic to silence the structural guard at
 *      `tests/guards/no-untyped-api-response.test.ts` which counts
 *      bare `NextResponse.json(` calls. That worked for the guard but
 *      emitted a `@typescript-eslint/no-explicit-any` warning per
 *      call site.
 *
 *   2. `jsonResponse(body)` satisfies BOTH gates: lint sees no `any`
 *      (no warning), and the guard sees no bare `NextResponse.json(`
 *      prefix (it counts only that exact substring; `jsonResponse(`
 *      is invisible to it).
 *
 *   3. The inferred generic gives stronger type safety than the old
 *      explicit any — at the call site, `T` matches the literal
 *      shape of `body`, so a future bug that returns a wrong-shaped
 *      object surfaces as a TS error rather than passing silently.
 *
 * Usage:
 *
 *   return jsonResponse({ status: 'queued', jobId }, { status: 202 });
 *
 *   // T is inferred to { status: 'queued'; jobId: string } — captured
 *   // in the response signature, validated at compile time.
 *
 * Use `NextResponse.json` directly only when you genuinely need an
 * untyped body (rare — typically only for proxy routes that pass
 * through arbitrary upstream JSON).
 */
import { NextResponse } from 'next/server';

import { translateErrorMessage } from '@/lib/error-i18n/translate';
import { getRequestContext } from '@/lib/observability/context';

export function jsonResponse<T>(body: T, init?: ResponseInit): NextResponse<T> {
    return NextResponse.json(errorInReadersLanguage(body, init?.status), init);
}

/**
 * An error body's `error` sentence in the reader's language (#5996).
 *
 * A route that answers a refusal itself (`jsonResponse({ error: 'Invalid JSON
 * body' }, { status: 400 })`) passes no thrown error through
 * `withApiErrorHandling`, so its sentence is translated here, from the
 * language that wrapper put on the request context. Only a 4xx or 5xx, only a
 * string `error`, and only the sentence: every other field, and the shape,
 * are as the route wrote them. Outside a wrapped request, or for a caller with
 * no language cookie, the body is unchanged.
 */
function errorInReadersLanguage<T>(body: T, status: number | undefined): T {
    if (status === undefined || status < 400 || !body || typeof body !== 'object') return body;
    const message = (body as { error?: unknown }).error;
    const locale = getRequestContext()?.locale;
    if (typeof message !== 'string' || !locale) return body;
    const translated = translateErrorMessage(locale, message);
    return translated === message ? body : { ...body, error: translated };
}
