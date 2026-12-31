/**
 * What somebody does on a page before React has taken it over is not lost.
 *
 * The server's HTML can be seen, and tapped, before the scripts have run. React
 * listens from then on, and lets go of whatever it cannot answer yet: a tap on "New
 * risk" does nothing, and what is typed into a field never reaches the form. How long
 * that lasts depends on the phone, not on us, so the root layout keeps it:
 *
 *   KEEP_EARLY_INPUT   an inline script in the head, before anything can be tapped.
 *                      It keeps the last tap and what was typed, and keeps React out
 *                      of it: see below.
 *   playEarlyInput()   called when the page is React's (`<Providers>`). It does what
 *                      was kept again, as the browser would have, and once more until
 *                      the part of the page it belongs to is React's too.
 *
 * Left alone, because the browser does them without any script: links, the button that
 * submits a form, and a tap on a field, a checkbox or a list.
 *
 * An event that React cannot answer yet makes it try to take the page over there and
 * then. When that fails, it can end up throwing the server's HTML of a part away and
 * drawing it anew, with the tapped button and the typed text in it. So until the page is
 * React's, it does not hear of a tap or a key.
 */

/** What takes a tap by a script alone. */
const TAPPED = 'button,[role="button"],[role="tab"],[role="switch"],[role="checkbox"],[role="radio"],[role="combobox"],[role="row"],tr';
/** The fields that hold a text. */
const TYPED = 'textarea,input:not([type="checkbox"]):not([type="radio"]):not([type="file"])';
/** What comes before a tap or a text, and means nothing without it. */
const BEFORE = ['pointerdown', 'mousedown', 'touchstart', 'pointerup', 'mouseup', 'touchend', 'keydown', 'keypress', 'keyup', 'compositionstart', 'compositionend'];
/** How long until something is tried again on a part of the page that is not React's yet. */
const TRY_AGAIN_MS = 100;
/** How long a button that has gone from the page is waited for. */
const COMES_BACK_MS = 10_000;

type Field = HTMLInputElement | HTMLTextAreaElement;
/** The way to an element from the root of the page: which child, of which child. */
type Path = number[];

interface EarlyTap {
    target: Element;
    path: Path;
    x: number;
    y: number;
    pointerType: string;
}

interface EarlyInput {
    tap: EarlyTap | null;
    typed: Map<Field, { path: Path; text: string }>;
    /** Keeps the event's tap or text, and says if it was one to keep. */
    keep: (event: Event) => boolean;
    /** From now on React hears everything. */
    stop: () => void;
}

declare global {
    interface Window {
        __earlyInput?: EarlyInput;
    }
}

export const KEEP_EARLY_INPUT = `(function(){
var early=window.__earlyInput={tap:null,typed:new Map(),keep:keep,stop:function(){on(removeEventListener);}};
function path(e){for(var p=[];e.parentElement;e=e.parentElement)p.unshift([].indexOf.call(e.parentElement.children,e));return p;}
function keep(e){
var t=e.target;
if(!t||!t.closest)return false;
if(e.type==='input'){if(!t.matches('${TYPED}'))return false;early.typed.set(t,{path:path(t),text:t.value});return true;}
var b=t.closest('${TAPPED}');
if(e.button||!b||t.closest('a[href],input,select,textarea,label')||(b.form&&b.type==='submit'))return false;
early.tap={target:t,path:path(t),x:e.clientX,y:e.clientY,pointerType:e.pointerType||'mouse'};
return true;
}
function hold(e){e.stopImmediatePropagation();}
function take(e){if(keep(e))hold(e);}
function on(change){'${BEFORE.join(' ')}'.split(' ').forEach(function(type){change(type,hold,true);});change('click',take,true);change('input',take,true);}
on(addEventListener);
})();`;

const says = (element: Element) => {
    const control = element.closest(TAPPED) ?? element;
    return [control.tagName, ...['type', 'name', 'aria-label'].map((name) => control.getAttribute(name)), control.textContent].join('\n');
};

/**
 * Where the element is now. If React has drawn its part of the page anew, it is what stands
 * in the same place and says the same.
 */
function whereIs<T extends Element>(target: T, path: Path): T | null {
    if (target.isConnected) return target;
    const found = path.reduce<Element | undefined>((element, child) => element?.children[child], document.documentElement);
    return found && says(found) === says(target) ? (found as T) : null;
}

/** The text as if it were typed now. React asks what a field held last, so it is emptied first; the page's own setter is not told. */
function typeAgain(field: Field, text: string): void {
    const own = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const set = Object.getOwnPropertyDescriptor(own, 'value')!.set!;
    for (const value of ['', text]) {
        set.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
    }
}

/** A menu opens on the pointer and a dialog on the click, so all of a tap is repeated. */
function tapAgain(target: Element, { x, y, pointerType }: EarlyTap): void {
    const at = { bubbles: true, cancelable: true, composed: true, view: window, detail: 1, clientX: x, clientY: y };
    const pointer = { ...at, pointerType, pointerId: 1, isPrimary: true };
    target.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, buttons: 1 }));
    target.dispatchEvent(new MouseEvent('mousedown', { ...at, buttons: 1 }));
    target.dispatchEvent(new PointerEvent('pointerup', pointer));
    target.dispatchEvent(new MouseEvent('mouseup', at));
    target.dispatchEvent(new PointerEvent('click', pointer));
}

/** Called once React has the page, though not every part of it: those follow one after the other. */
export function playEarlyInput(): void {
    const early = window.__earlyInput;
    if (!early) return;
    delete window.__earlyInput;
    early.stop();

    const gone = new Map<Element, number>();
    /** Has the element left the page, and not for long? React may be drawing it anew. */
    const mayComeBack = (target: Element) => {
        const since = gone.get(target) ?? Date.now();
        gone.set(target, since);
        return Date.now() - since < COMES_BACK_MS;
    };
    /** Does it all again. What React stops, because that part of the page is not its own yet, is kept again and comes back here. */
    const play = () => {
        const { tap, typed } = early;
        early.tap = null;
        early.typed = new Map();
        for (const [field, kept] of typed) {
            const now = whereIs(field, kept.path);
            if (now) typeAgain(now, kept.text);
            else if (mayComeBack(field)) early.typed.set(field, kept);
        }
        if (tap) {
            const now = whereIs(tap.target, tap.path);
            if (now) tapAgain(now, tap);
            else if (mayComeBack(tap.target)) early.tap = tap;
        }
        if (early.tap || early.typed.size > 0) playSoon();
    };
    let next: number | undefined;
    const playSoon = () => {
        window.clearTimeout(next);
        next = window.setTimeout(play, TRY_AGAIN_MS);
    };

    // React's own listener comes before this one, and stops what it cannot answer yet.
    const keepWhatReactStops = (event: Event) => {
        if (event.cancelBubble && early.keep(event)) playSoon();
    };
    document.addEventListener('click', keepWhatReactStops, true);
    document.addEventListener('input', keepWhatReactStops, true);
    // Only what React lets through comes this far. It is done, and what was kept before it
    // is no longer what the person wants.
    document.documentElement.addEventListener('click', () => (early.tap = null), true);
    document.documentElement.addEventListener('input', (event) => early.typed.delete(event.target as Field), true);
    // After this commit, so every handler and effect of it is in place.
    next = window.setTimeout(play, 0);
}
