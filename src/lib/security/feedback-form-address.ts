/**
 * What `PM_FEEDBACK_FORM_URL` may hold (Islestone module 9.1): the address "Send feedback"
 * opens. Pure, because `src/env.ts` asks it while the environment is read.
 *
 * The button promises that nothing but the person's own words is sent. So the address may
 * carry nothing either: no account, no query and no fragment, which would tell the form
 * something the person was not told of. It is https; plain http is for this machine alone.
 */
const THIS_MACHINE: ReadonlySet<string> = new Set(['localhost', '127.0.0.1']);

export function isFeedbackAddress(value: string): boolean {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return false;
    }
    // Looked for in the text: `new URL` answers '' for a bare `?` or `#` at the end.
    if (/[?#]/.test(value) || url.username || url.password) return false;
    return url.protocol === 'https:' || (url.protocol === 'http:' && THIS_MACHINE.has(url.hostname));
}
