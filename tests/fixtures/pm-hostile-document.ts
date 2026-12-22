/**
 * A page's document as no store path would write it (Islestone module HJ;
 * Islestone's `collab-export-sanitised.test.ts`, same licensor): every way a
 * stored document could carry something that runs. A row of an older release, a
 * restored backup or a planted one could hold it, so whatever reads a page out
 * must leave it inert.
 */
const words = (text: string, marks?: unknown[]) => ({ type: 'text', text, ...(marks ? { marks } : {}) });
const link = (href: string) => ({ type: 'link', attrs: { href, onclick: 'steal()' } });

export const HOSTILE_PAGE_DOCUMENT = {
    type: 'doc',
    content: [
        {
            type: 'paragraph',
            attrs: { onmouseover: 'steal()' },
            content: [words('js link', [link('javascript:alert(1)')]), words(' data link', [link('data:text/html;base64,PHNjcmlwdD4=')]), words(' vb link', [link('vbscript:msgbox(1)')])],
        },
        { type: 'script', content: [words('evil body()')] },
        { type: 'heading', attrs: { level: 1, id: '"><script>alert(2)</script>', onclick: 'steal()' }, content: [words('<img src=x onerror=alert(3)>')] },
        { type: 'rawHtml', attrs: { html: '<iframe src="https://evil.test"></iframe>' } },
        { type: 'image', attrs: { attachmentId: 'cmnotthepagesown00000001', src: 'https://evil.test/x.png', onerror: 'alert(4)' } },
        { type: 'paragraph', content: [words('[click](javascript:alert(6))')] },
    ],
};
