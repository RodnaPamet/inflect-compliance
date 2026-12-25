/**
 * A list's cursor as an agent's tool gives it and takes it back.
 *
 * The lists' own cursor (`pagination.ts`) is base64url: some hundred characters
 * of upper case, lower case and digits. That is what the guard on the way to a
 * model knows a secret by (`egr.high_entropy_secret.token`), so an answer that
 * had a further page stopped the assistant and the run that asked for it, and the
 * cursor handed back was refused at every door (issue #6805). In hex it has no
 * upper case, and it is still opaque: nothing in it is for a model to read.
 *
 * Pure.
 */

/** Of a list's page, what a tool says of the page after it. */
export function toolPageInfo(page: { hasNextPage: boolean; nextCursor?: string | null }): { hasNextPage: boolean; nextCursor?: string } {
    if (!page.hasNextPage || !page.nextCursor) return { hasNextPage: false };
    return { hasNextPage: true, nextCursor: Buffer.from(page.nextCursor, 'base64url').toString('hex') };
}

/** The list's cursor of the one a tool was given. One that is not hex goes to the list as it came, which refuses it. */
export function listCursorOf(given: string): string {
    return /^(?:[0-9a-f]{2})+$/.test(given) ? Buffer.from(given, 'hex').toString('base64url') : given;
}
