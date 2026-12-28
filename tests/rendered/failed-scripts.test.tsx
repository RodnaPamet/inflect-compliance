/** @jest-environment jsdom */
/**
 * The script the root layout inlines in the head takes a script of the app that did
 * not arrive out of the page (`src/lib/failed-scripts.ts`). Executed here as a
 * browser would, so what is asserted is what it does.
 */
import { DROP_FAILED_SCRIPTS } from '@/lib/failed-scripts';

const TEXTS = '/_next/static/chunks/99373.d1bb6637d56.js';

/** An element on the page whose file did not arrive: whether it is still there. */
function stillThere(html: string): boolean {
    document.body.innerHTML = html;
    const element = document.body.firstElementChild!;
    element.dispatchEvent(new Event('error'));
    return document.contains(element);
}

describe('DROP_FAILED_SCRIPTS', () => {
    it('without it a script that failed stays, and webpack waits for it', () => {
        expect(stillThere(`<script async src="${TEXTS}"></script>`)).toBe(true);
    });

    it('takes a failed script of the app out of the page, wherever its files are served from', () => {
        new Function(DROP_FAILED_SCRIPTS)();
        expect(stillThere(`<script async src="${TEXTS}"></script>`)).toBe(false);
        expect(stillThere(`<script async src="https://files.example.com${TEXTS}"></script>`)).toBe(false);
    });

    it('leaves everything else that fails', () => {
        expect(stillThere('<script src="https://js.example.com/checkout.js"></script>')).toBe(true);
        expect(stillThere('<img src="/_next/static/media/logo.png" />')).toBe(true);
        window.dispatchEvent(new ErrorEvent('error', { message: 'an error of a script that runs' }));
        expect(document.body.firstElementChild).not.toBeNull();
    });
});
