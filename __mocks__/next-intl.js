/**
 * Global manual mock for `next-intl` (client entrypoint).
 *
 * `next-intl` ships ESM-only; Jest's node_modules transform does not parse it,
 * so ANY test that renders a component importing `next-intl` fails to run with
 * `SyntaxError: Unexpected token 'export'`. This CJS mock replaces the module
 * across every Jest project, so components that call `useTranslations()` render
 * cleanly in jsdom.
 *
 * Keys resolve against the REAL English catalog (`messages/en.json`) with
 * `{param}` interpolation, so assertions on visible English text keep holding
 * without per-test message wiring. A test that needs bespoke translation
 * behaviour can still declare its own `jest.mock('next-intl', …)` — a local
 * factory overrides this manual mock.
 *
 * Auto-applied because it sits in `<rootDir>/__mocks__/` adjacent to
 * `node_modules` (Jest auto-mocks node_modules packages from that folder with
 * no `jest.mock()` call required).
 */
const React = require('react');
const en = require('../messages/en.json');

function lookup(namespace, key) {
    const path = namespace ? `${namespace}.${key}` : key;
    return path
        .split('.')
        .reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), en);
}

function interpolate(str, params) {
    if (typeof str !== 'string' || !params) return str;
    return str.replace(/\{(\w+)\}/g, (m, name) =>
        Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : m,
    );
}

/** Strip HTML tags to a fixed point (safe against crafted nesting like `<<b>x>`). */
function stripTags(value) {
    let s = String(value);
    let prev;
    do {
        prev = s;
        s = s.replace(/<[^<>]*>/g, '');
    } while (s !== prev);
    return s;
}

function makeT(namespace) {
    const t = (key, params) => {
        const val = lookup(namespace, key);
        return interpolate(typeof val === 'string' ? val : key, params);
    };
    // `.rich` resolves the string and strips tag placeholders — structural
    // tests only need the text content, not the wrapped elements.
    t.rich = (key) => {
        const val = lookup(namespace, key);
        return stripTags(typeof val === 'string' ? val : key);
    };
    t.markup = (key, params) => interpolate(
        typeof lookup(namespace, key) === 'string' ? lookup(namespace, key) : key,
        params,
    );
    t.raw = (key) => lookup(namespace, key);
    t.has = (key) => lookup(namespace, key) !== undefined;
    return t;
}

const useTranslations = (namespace) => makeT(namespace);
const useLocale = () => 'en';
const useMessages = () => en;
const useNow = () => new Date(0);
const useTimeZone = () => 'UTC';
const useFormatter = () => ({
    dateTime: (d) => String(d),
    number: (n) => String(n),
    relativeTime: (d) => String(d),
    list: (l) => Array.from(l).join(', '),
});
const NextIntlClientProvider = ({ children }) =>
    React.createElement(React.Fragment, null, children);
const IntlProvider = NextIntlClientProvider;

/**
 * The ICU `plural` and `select` arguments, enough for a server module's own
 * catalogue: `{n, plural, =0 {…} one {# day} other {# days}}` and
 * `{kind, select, a {…} other {…}}`, nested, with `#` as the number. Plural
 * categories come from `Intl.PluralRules` for the translator's locale, so a
 * test sees the form a Bulgarian or English reader is sent. `{n, number}` is
 * the number in that locale's own writing. Anything else in braces is a plain
 * `{param}`, interpolated as before.
 */
function formatIcu(message, params, locale) {
    let out = '';
    let i = 0;
    while (i < message.length) {
        const ch = message[i];
        if (ch !== '{') {
            out += ch;
            i += 1;
            continue;
        }
        const end = matchingBrace(message, i);
        if (end === -1) {
            out += message.slice(i);
            break;
        }
        out += formatArgument(message.slice(i + 1, end), params, locale, message.slice(i, end + 1));
        i = end + 1;
    }
    return out;
}

function matchingBrace(text, open) {
    let depth = 0;
    for (let j = open; j < text.length; j += 1) {
        if (text[j] === '{') depth += 1;
        else if (text[j] === '}') {
            depth -= 1;
            if (depth === 0) return j;
        }
    }
    return -1;
}

function formatArgument(body, params, locale, raw) {
    const number = /^\s*(\w+)\s*,\s*number\s*$/.exec(body);
    if (number) {
        const given = params ? params[number[1]] : undefined;
        return typeof given === 'number' ? new Intl.NumberFormat(locale).format(given) : raw;
    }
    const m = /^\s*(\w+)\s*,\s*(plural|select)\s*,([\s\S]*)$/.exec(body);
    if (!m) {
        const name = body.trim();
        return params && Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : raw;
    }
    const [, name, kind, rest] = m;
    const options = {};
    let j = 0;
    while (j < rest.length) {
        const sel = /^\s*(=?[\w]+)\s*\{/.exec(rest.slice(j));
        if (!sel) break;
        const open = j + sel[0].length - 1;
        const close = matchingBrace(rest, open);
        if (close === -1) break;
        options[sel[1]] = rest.slice(open + 1, close);
        j = close + 1;
    }
    const value = params ? params[name] : undefined;
    if (kind === 'select') {
        const chosen = options[String(value)] ?? options.other ?? raw;
        return formatIcu(chosen, params, locale);
    }
    const n = Number(value);
    const chosen = options[`=${n}`] ?? options[new Intl.PluralRules(locale).select(n)] ?? options.other;
    if (chosen === undefined) return raw;
    return formatIcu(chosen, params, locale).split('#').join(String(n));
}

/**
 * `createTranslator` over the catalogue the CALLER passes (a server module
 * wording a record in a workspace's language loads `messages/<locale>.json`
 * itself), so a test of such a module sees the real language it chose, not
 * this mock's English. `{param}` interpolation plus `plural` and `select`
 * (`formatIcu` above), so a count reads as the real translator renders it.
 */
function createTranslator({ locale, messages, namespace }) {
    const pathOf = (key) => (namespace ? `${namespace}.${key}` : key);
    const at = (key) => pathOf(key)
        .split('.')
        .reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), messages);
    const t = (key, params) => {
        const val = at(key);
        return typeof val === 'string' ? formatIcu(val, params, locale || 'en') : pathOf(key);
    };
    // The real translator's `has`: is there copy under this key?
    t.has = (key) => at(key) !== undefined;
    return t;
}

module.exports = {
    useTranslations,
    useLocale,
    useMessages,
    useNow,
    useTimeZone,
    useFormatter,
    NextIntlClientProvider,
    IntlProvider,
    createTranslator,
};
