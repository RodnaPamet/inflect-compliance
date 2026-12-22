/**
 * The name of a PM page's Markdown file (Islestone module A27c). The download
 * header carries ASCII only, so a title in another alphabet is `page.md`, never
 * a row of underscores or the few letters that were left of it.
 */
import { markdownFilename } from '@/app-layer/usecases/pm/page-export';

it.each([
    ['Launch plan', 'Launch plan.md'],
    ['Résumé, Q3 (final)', 'Resume Q3 final.md'],
    ['../etc/passwd', 'etcpasswd.md'],
    ['  a\t b  ', 'a b.md'],
    ['План за Q3', 'page.md'],
    ['Straße', 'page.md'],
    ['“…”', 'page.md'],
    ['', 'page.md'],
    ['x'.repeat(200), `${'x'.repeat(80)}.md`],
])('%j gives %j', (title, name) => {
    expect(markdownFilename(title)).toBe(name);
});
