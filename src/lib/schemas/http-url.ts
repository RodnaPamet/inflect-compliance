import { z } from 'zod';

/**
 * A link somebody saves for other people to open, or for the server to use:
 * an http(s) address that carries no password.
 *
 * `z.string().url()` accepts every scheme `new URL()` parses. Zod's own
 * `z.httpUrl()` is too narrow the other way: it refuses `localhost`, an IP
 * address and a single-label intranet host. A username alone is accepted
 * (`https://acme@dev.azure.com/…` is a normal address); a password is not,
 * because everybody who can see the link would read it.
 *
 * For INPUT only. A stored value is read as it is: rows saved before this rule
 * must still load.
 */
export function httpUrl() {
    return z
        .string()
        .url({ protocol: /^https?$/, error: 'Must be a web address starting with http:// or https://' })
        .refine((value) => !hasPassword(value), { error: 'Must not contain a password' });
}

// Not `URL.canParse`: a form in the browser uses this too, and Safari gained
// it only in 17.
function hasPassword(value: string): boolean {
    try {
        return new URL(value).password !== '';
    } catch {
        return false;
    }
}
