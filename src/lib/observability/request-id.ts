/**
 * The request id a caller may bring with it (`x-request-id`).
 *
 * It ties a caller's own logs to ours, and it is written into log lines and
 * audit rows, which are never deleted. So a value is taken only when it looks
 * like an id: at most 128 characters of the ones ids are made of (a UUID, a
 * trace id, a gateway's `host/abc-000123` form). Anything else gets a new id.
 *
 * Pure, and safe on the Edge runtime: the middleware reads it.
 */
const REQUEST_ID_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._:/+=@-]{0,127}$/;

export function requestIdOrNew(value: string | null | undefined): string {
    return value && REQUEST_ID_SHAPE.test(value) ? value : crypto.randomUUID();
}
