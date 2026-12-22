/**
 * Which catalogue sentence a refused request field reads as (Islestone module
 * A9b2). The request schemas (`form-definition.ts`) carry Islestone's English
 * sentences, and zod's own for a missing or oversized answer; the browser
 * shows neither, because a public form's page is read in its workspace's
 * language: it shows `modules.pm.intake.form.refusal.<key>`. The public
 * submit's API keeps the English, as every API caller with no language
 * cookie gets. Client-safe.
 */

/** The request schemas' sentences, each with its catalogue key. */
export const REQUEST_FIELD_REFUSALS = {
    'Give a title.': 'title',
    'Choose one of the options.': 'option',
    'Choose from the options.': 'options',
    'Give a real date.': 'date',
    'The number is too large.': 'numberTooLarge',
    'Give a web address starting with http:// or https://.': 'url',
    'Give your name.': 'name',
    'Give your email address.': 'email',
    'Give an email address.': 'emailShape',
    'Give an email address to get updates.': 'emailForUpdates',
} as const;

export type FieldRefusalKey = (typeof REQUEST_FIELD_REFUSALS)[keyof typeof REQUEST_FIELD_REFUSALS] | 'required' | 'number' | 'answer';

/** The key for a field's error, or `null` when it has none. */
export function fieldRefusalKey(error: { message?: string; type?: unknown } | undefined): FieldRefusalKey | null {
    if (!error) return null;
    const message = error.message ?? '';
    const own = (REQUEST_FIELD_REFUSALS as Record<string, FieldRefusalKey>)[message];
    if (own) return own;
    // zod's own: an untouched required answer reaches it as `undefined` (a
    // required checkbox as anything but `true`), and text in a number as NaN.
    if (/received NaN/.test(message)) return 'number';
    if (/received undefined|expected true/.test(message)) return 'required';
    return 'answer';
}
