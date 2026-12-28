/**
 * The page's head names the chunk of the app's texts (`TextsScript`), so that it
 * loads beside the other scripts: React takes no tap before it is there.
 *
 * Rendered with React's own server renderer inside Next's own request store, whose
 * list of chunks is the one thing this reads. That a real build has the texts in that
 * list, and that the tag names the file the app loads: `tests/e2e/page-weight.spec.ts`.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

// Next's stores are made at import, from a global that its server sets.
(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage ??= AsyncLocalStorage;

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

type Store = { reactLoadableManifest?: Record<string, { id: number; files: string[] }>; assetPrefix?: string };

const { workAsyncStorage } = jest.requireActual<{ workAsyncStorage: { run<R>(store: Store, fn: () => R): R } }>('next/dist/server/app-render/work-async-storage.external');
const { TextsScript } = jest.requireActual<typeof import('@/components/i18n/TextsScript')>('@/components/i18n/TextsScript');

const CHUNKS: Store['reactLoadableManifest'] = {
    'components/ui/charts.tsx -> ./chart': { id: 1, files: ['static/css/chart.css', 'static/chunks/1.aa.js'] },
    'components/i18n/MessagesProvider.tsx -> ../../../messages/bg.json': { id: 2, files: ['static/chunks/2.bb.js'] },
    'components/i18n/MessagesProvider.tsx -> ../../../messages/en.json': { id: 3, files: ['static/chunks/3.cc.js'] },
};
const head = (store: Store, locale: 'en' | 'bg', nonce?: string) =>
    workAsyncStorage.run(store, () => renderToStaticMarkup(createElement(TextsScript, { locale, nonce })));

describe('TextsScript', () => {
    it('names the chunk of the reader’s language, and no other', () => {
        expect(head({ reactLoadableManifest: CHUNKS }, 'en')).toBe('<script src="/_next/static/chunks/3.cc.js" async=""></script>');
        expect(head({ reactLoadableManifest: CHUNKS }, 'bg')).toBe('<script src="/_next/static/chunks/2.bb.js" async=""></script>');
    });

    it('carries the nonce the content policy asks for, and the host the files are served from', () => {
        expect(head({ reactLoadableManifest: CHUNKS, assetPrefix: 'https://files.example.com' }, 'en', 'n0nce')).toBe(
            '<script src="https://files.example.com/_next/static/chunks/3.cc.js" async="" nonce="n0nce"></script>',
        );
    });

    it('leaves the page as it is where Next knows no such chunk', () => {
        expect(head({ reactLoadableManifest: {} }, 'en')).toBe('');
        expect(head({}, 'en')).toBe('');
        expect(renderToStaticMarkup(createElement(TextsScript, { locale: 'en', nonce: undefined }))).toBe('');
    });
});
