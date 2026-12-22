/**
 * A stored notification sentence and its template: filling the
 * `{placeholders}` when a row is written, and reading them back when it is
 * shown. Shared by the product's stock sentences
 * (`./stock-notifications.ts`) and each module's own
 * (`src/lib/modules/<m>/notification-sentences.ts`, reached through
 * `src/lib/modules/notification-sentences.ts`), so both read a row back the
 * same way. Client-safe, no imports.
 */

/** A translator rooted at `notificationTitles` or `notificationBodies`. */
export type StockTranslator = (key: string, values?: Record<string, string>) => string;

/** The template with its placeholders filled. */
export const fillSentence = (template: string, params: Readonly<Record<string, string | number>>): string =>
    template.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name]));

/** The placeholders of a stored text, or null when it is not the template. */
export function parseSentence(template: string, text: string): Record<string, string> | null {
    const names: string[] = [];
    const source = template
        .split(/\{(\w+)\}/)
        .map((part, i) => (i % 2 ? (names.push(part), '(.+)') : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
        .join('');
    const m = new RegExp(`^${source}$`, 's').exec(text);
    return m ? Object.fromEntries(names.map((name, i) => [name, m[i + 1]])) : null;
}
