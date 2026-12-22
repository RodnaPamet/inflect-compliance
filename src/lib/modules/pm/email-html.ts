/** What the PM module's email templates share (Islestone modules A9 and A12e): reading a payload's fields, and the few pieces of HTML every one is made of. */
import type { ModuleEmailFields, ModuleEmailLine } from '@/lib/modules/email-templates';

/** One line, for a subject: no CR, LF or other control character can reach a header. */
export function oneLine(s: string): string {
    return s
        .replace(/[\u0000-\u001f\u007f]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 120);
}

export function escapeHtml(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** A plain field, or null when it is absent. */
export function text(fields: ModuleEmailFields, key: string): string | null {
    const v = fields[key];
    return typeof v === 'string' && v.length > 0 ? v : null;
}

/** A plain field the template cannot do without. */
export function field(fields: ModuleEmailFields, key: string): string {
    const v = text(fields, key);
    if (v === null) throw new Error(`PM email needs ${key}`);
    return v;
}

/** A field that is a list of lines; absent reads as none. */
export function lines(fields: ModuleEmailFields, key: string): readonly ModuleEmailLine[] {
    const v = fields[key];
    return Array.isArray(v) ? (v as readonly ModuleEmailLine[]) : [];
}

export const paragraph = (s: string, style = '') => `<p style="color: #444; line-height: 1.5; white-space: pre-wrap;${style}">${escapeHtml(s)}</p>`;

export const button = (href: string, label: string) =>
    `<a href="${escapeHtml(href)}" style="display: inline-block; background: #4f46e5; color: #fff; padding: 10px 20px; border-radius: 6px; text-decoration: none; font-weight: 500;">${escapeHtml(label)}</a>`;

/** The email's frame around its parts, which are HTML already. */
export const htmlEmail = (heading: string, parts: readonly string[]) =>
    `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px;">
  <h2 style="color: #1a1a2e; font-size: 18px; margin-bottom: 16px;">${escapeHtml(heading)}</h2>
  ${parts.join('\n  ')}
</div>`.trim();
