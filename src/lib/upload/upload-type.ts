/**
 * The media type an uploaded file is judged and stored under.
 *
 * Windows browsers report a `.zip` as `application/x-zip-compressed`, while the
 * allowlist and every page name it `application/zip`. The server's checks and
 * the page's own both read the type through here, so they give one answer.
 *
 * It imports nothing, because browser code reads it too.
 */
const ALIASES: ReadonlyMap<string, string> = new Map([['application/x-zip-compressed', 'application/zip']]);

export function normaliseUploadType(type: string): string {
    return ALIASES.get(type) ?? type;
}
