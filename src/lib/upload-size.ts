/**
 * The largest file one upload request may carry, in one place.
 *
 * Three limits meet here, and the lowest one is what a person really gets:
 *
 *   - Next hands a route only the first `experimental.proxyClientMaxBodySize`
 *     bytes of a body that passed the middleware, and every `/api` request
 *     does. Unset, that is 10 MB: the rest is cut off without an error, and the
 *     cut multipart body then fails to parse. `next.config.js` sets it to
 *     `PROXY_BODY_BYTES`.
 *   - The virus scan reads at most `AV_SCAN_MAX_BYTES`. A larger file would be
 *     kept unchecked, so a file is never accepted past it.
 *   - `FILE_MAX_SIZE_BYTES` is the deployment's own ceiling, which can only
 *     lower this one.
 *
 * `next.config.js` is plain JavaScript and cannot import this file, so
 * `tests/unit/upload-size.test.ts` holds the two to the same number.
 *
 * It imports nothing, because browser code reads it too.
 */
const MB = 1024 * 1024;

export const MAX_UPLOAD_FILE_MB = 25;
export const MAX_UPLOAD_FILE_BYTES = MAX_UPLOAD_FILE_MB * MB;

/** The file and what travels with it: part headers and the form's text fields. */
export const MAX_UPLOAD_REQUEST_BYTES = MAX_UPLOAD_FILE_BYTES + MB;

/**
 * What the framework passes on to a route. Above the request limit, so a body
 * the route is about to refuse arrives whole and is refused by name.
 */
export const PROXY_BODY_BYTES = MAX_UPLOAD_REQUEST_BYTES + MB;
