/** @jest-environment jsdom */
/**
 * What somebody taps and types before React has taken the page over
 * (`src/lib/early-input.ts`), against the real React: the server's HTML is on the page,
 * the script of the head has run, and the page waits for its texts as the root's
 * `MessagesProvider` does.
 */
import { act } from '@testing-library/react';
import { Suspense, use, useEffect, useLayoutEffect, useState } from 'react';
import { hydrateRoot, type Root } from 'react-dom/client';

import { KEEP_EARLY_INPUT, playEarlyInput } from '@/lib/early-input';

const MAIN =
    '<main><button type="button" id="new"><span>New risk</span></button><button type="button" id="menu">More</button>' +
    '<a href="#risk-1" id="link">Risk 1</a><form><button type="submit" id="save">Save</button></form>' +
    '<input id="name" value=""><p>name: </p></main>';
/** A part that React takes over by itself, as the server marks it. */
const HTML = `<header><button type="button" id="account">Account</button></header><!--$-->${MAIN}<!--/$-->`;

interface Arrival {
    promise: Promise<string>;
    arrive: () => Promise<void>;
}
let done: string[];
/** What the whole page waits for, and what its main part waits for after that. */
let texts: Arrival, script: Arrival;
let changeAbove: () => void;

function Main() {
    use(script.promise);
    const [name, setName] = useState('');
    return (
        <main>
            <button type="button" id="new" onClick={() => done.push('new')}>
                <span>New risk</span>
            </button>
            <button type="button" id="menu" onPointerDown={(e) => done.push(`menu by ${e.pointerType}`)}>
                More
            </button>
            <a href="#risk-1" id="link" onClick={() => done.push('link')}>
                Risk 1
            </a>
            <form onSubmit={(e) => (e.preventDefault(), done.push('save'))}>
                <button type="submit" id="save">
                    Save
                </button>
            </form>
            <input id="name" value={name} onChange={(e) => setName(e.target.value)} />
            <p>{`name: ${name}`}</p>
        </main>
    );
}

function Page() {
    use(texts.promise);
    const [key, setKey] = useState(0);
    useLayoutEffect(() => {
        changeAbove = () => setKey(1);
    }, []);
    useEffect(playEarlyInput, []);
    return (
        <html>
            <body>
                <header>
                    <button type="button" id="account" onClick={() => done.push('account')}>
                        Account
                    </button>
                </header>
                <Suspense key={key}>
                    <Main />
                </Suspense>
            </body>
        </html>
    );
}

function arrival(): Arrival {
    let settle!: () => void;
    const promise = new Promise<string>((r) => (settle = () => r('here')));
    return {
        promise,
        arrive: () =>
            act(async () => {
                settle();
                await promise;
            }),
    };
}

const at = (id: string) => document.getElementById(id)!;
function tap(el: Element, pointerType = 'touch') {
    for (const type of ['pointerdown', 'pointerup', 'click']) el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType }));
}
function typeInto(id: string, text: string) {
    const field = at(id);
    // As a key press sets it: React does not hear of it before the event.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text);
    field.dispatchEvent(new Event('input', { bubbles: true }));
}
/** Long enough for something to be tried again. */
const settle = () => act(() => new Promise((r) => setTimeout(r, 150)));

let root: Root | undefined;
const takeOver = () =>
    act(async () => {
        root = hydrateRoot(document, <Page />, { onRecoverableError: () => undefined });
    });

beforeEach(() => {
    done = [];
    texts = arrival();
    script = arrival();
    document.documentElement.innerHTML = `<head></head><body>${HTML}</body>`;
    new Function(KEEP_EARLY_INPUT)();
});

afterEach(async () => {
    // Its listeners stay with the document, so nothing may be left for them to play.
    const { __earlyInput: early } = window;
    early?.stop();
    delete window.__earlyInput;
    await act(async () => root?.unmount());
    root = undefined;
});

describe('a page that waits for its texts', () => {
    beforeEach(() => script.arrive());

    it('does what was tapped in the meantime, once, when it can', async () => {
        tap(at('new').firstElementChild!);
        await settle();
        await takeOver();
        tap(at('new').firstElementChild!);
        await settle();
        expect(done).toEqual([]);
        await texts.arrive();
        await settle();
        expect(done).toEqual(['new']);
        // From now on React has every tap by itself.
        tap(at('new'));
        await settle();
        expect(done).toEqual(['new', 'new']);
    });

    it('does the last tap only, and opens what opens on the pointer', async () => {
        await takeOver();
        tap(at('new'));
        await settle();
        tap(at('menu'));
        await settle();
        await texts.arrive();
        await settle();
        expect(done).toEqual(['menu by touch']);
    });

    it('leaves links and the button that submits a form to the browser', async () => {
        await takeOver();
        at('save').closest('form')!.addEventListener('submit', (e) => e.preventDefault());
        tap(at('link'));
        tap(at('save'));
        await settle();
        await texts.arrive();
        await settle();
        expect(done).toEqual([]);
    });

    it('hands on what was typed in the meantime', async () => {
        typeInto('name', 'Ledger');
        await takeOver();
        typeInto('name', 'Ledger access');
        await settle();
        await texts.arrive();
        await settle();
        expect(at('name')).toHaveValue('Ledger access');
        expect(document.querySelector('p')).toHaveTextContent('name: Ledger access');
    });
});

describe('a page of which one part comes later than the rest', () => {
    beforeEach(() => texts.arrive());

    it('does what was tapped and typed in that part, before and after React had the rest', async () => {
        typeInto('name', 'Ledger');
        tap(at('menu'));
        await takeOver();
        await settle();
        tap(at('new'));
        await settle();
        expect(done).toEqual([]);
        await script.arrive();
        await settle();
        expect(done).toEqual(['new']);
        expect(document.querySelector('p')).toHaveTextContent('name: Ledger');
    });

    it('forgets the tap once another one has been answered', async () => {
        await takeOver();
        tap(at('new'));
        tap(at('account'));
        await settle();
        await script.arrive();
        await settle();
        expect(done).toEqual(['account']);
    });

    it('leaves the text alone that was typed once React had the field', async () => {
        await takeOver();
        typeInto('name', 'Led');
        await script.arrive();
        typeInto('name', 'Ledger access');
        await settle();
        expect(at('name')).toHaveValue('Ledger access');
        expect(document.querySelector('p')).toHaveTextContent('name: Ledger access');
    });

    it('finds the button and the field again when React draws that part anew', async () => {
        const before = at('new');
        await takeOver();
        typeInto('name', 'Ledger');
        tap(before.firstElementChild!);
        await act(async () => changeAbove());
        // Nothing stands there until the part can be drawn.
        await settle();
        expect(before.isConnected).toBe(false);
        await script.arrive();
        await settle();
        expect(done).toEqual(['new']);
        expect(document.querySelector('p')).toHaveTextContent('name: Ledger');
    });

    it('taps nothing when something else stands there now', async () => {
        await takeOver();
        tap(at('new'));
        at('new').querySelector('span')!.textContent = 'Import risks';
        await act(async () => changeAbove());
        await script.arrive();
        await settle();
        expect(done).toEqual([]);
    });
});

describe('a page that React can take over at once', () => {
    it('does a tap once that is made in that very moment, and hears nothing of it before', async () => {
        for (const { promise, arrive } of [texts, script]) {
            await arrive();
            // React has read them once, so nothing is left to wait for.
            Object.assign(promise, { status: 'fulfilled', value: 'here' });
        }
        const heard = jest.fn();
        document.addEventListener('click', heard, true);
        await act(async () => {
            root = hydrateRoot(document, <Page />);
            tap(at('new'));
            // React's listener stands where this one does. Woken by a tap, it would take the page over at once.
            expect(heard).not.toHaveBeenCalled();
        });
        await settle();
        document.removeEventListener('click', heard, true);
        expect(done).toEqual(['new']);
        expect(heard).toHaveBeenCalledTimes(1);
        expect(window.__earlyInput).toBeUndefined();
    });
});

describe('a page nobody touched, or that has no script in its head', () => {
    it('does nothing', async () => {
        await Promise.all([texts.arrive(), script.arrive()]);
        await takeOver();
        await settle();
        expect(done).toEqual([]);
        expect(() => playEarlyInput()).not.toThrow();
    });
});
