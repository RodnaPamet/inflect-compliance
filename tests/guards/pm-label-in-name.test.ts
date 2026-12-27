/**
 * A control's accessible name holds the label a person sees on it (Islestone
 * module HG; WCAG 2.5.3, Label in Name).
 *
 * Someone who speaks to their computer says what the button shows: "click Move
 * up". When the button's `aria-label` is "Move Backlog up", nothing answers.
 * So a name that says more than its label says the label first, then what it
 * acts on: "Move up: Backlog".
 *
 * Every element of the module that carries both an `aria-label` and a text
 * taken from the message catalogue is read from the source, and the two
 * messages are compared in English and in Bulgarian. An element whose label or
 * name is no message (a title, an icon) is not judged here. An entry of a row's
 * menu says the two as `label` and `named`.
 *
 * Whole words are compared: a Bulgarian noun with its article holds the noun
 * without it, and „Време“ passed as a part of „Настройки за времето на …“,
 * which a person who says "време" does not reach.
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import bg from '../../messages/bg.json';
import en from '../../messages/en.json';

const ROOT = path.resolve(__dirname, '../..');
const CATALOGUES: Array<[string, unknown]> = [
    ['en', en],
    ['bg', bg],
];

function tsxUnder(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? tsxUnder(path.join(dir, e.name)) : e.name.endsWith('.tsx') ? [path.join(dir, e.name)] : []));
}

const messageAt = (catalogue: unknown, key: string): string | null => {
    const found = key.split('.').reduce<unknown>((at, part) => (at as Record<string, unknown> | undefined)?.[part], catalogue);
    return typeof found === 'string' ? found : null;
};

/** What a person would say: no case, no punctuation, single spaces. */
const spoken = (message: string): string =>
    message
        .toLowerCase()
        .replace(/[.…:,“”„"]/g, '')
        .replace(/\s+/g, ' ')
        .trim();

/** Whether a name holds a label, word for word. */
const holds = (name: string, label: string): boolean => ` ${spoken(name)} `.includes(` ${spoken(label)} `);

/** Each `const t = useTranslations('a.b')` of a file: the name to its namespace. */
function namespacesOf(source: ts.SourceFile): Map<string, string> {
    const out = new Map<string, string>();
    const visit = (node: ts.Node): void => {
        if (ts.isVariableDeclaration(node) && node.initializer && ts.isCallExpression(node.initializer) && node.initializer.expression.getText() === 'useTranslations') {
            const [ns] = node.initializer.arguments;
            out.set(node.name.getText(), ns && ts.isStringLiteral(ns) ? ns.text : '');
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return out;
}

/** The message keys an expression can show, or null when it is not a message (or a choice between messages). */
function keysOf(node: ts.Expression | undefined, namespaces: Map<string, string>): string[] | null {
    if (!node) return null;
    if (ts.isParenthesizedExpression(node)) return keysOf(node.expression, namespaces);
    if (ts.isConditionalExpression(node)) {
        const [yes, no] = [keysOf(node.whenTrue, namespaces), keysOf(node.whenFalse, namespaces)];
        return yes && no ? [...yes, ...no] : null;
    }
    if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) return null;
    const ns = namespaces.get(node.expression.text);
    const [key] = node.arguments;
    if (ns === undefined || !key) return null;
    const literals = ts.isConditionalExpression(key) ? [key.whenTrue, key.whenFalse] : [key];
    return literals.every(ts.isStringLiteral) ? literals.map((l) => [ns, (l as ts.StringLiteral).text].filter(Boolean).join('.')) : null;
}

interface Labelled {
    where: string;
    /** The label's message and the name's, side by side; a choice on one side is paired with each of the other's. */
    pairs: Array<{ label: string; name: string }>;
}

function labelledIn(where: string, text: string): Labelled[] {
    const source = ts.createSourceFile(where, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const namespaces = namespacesOf(source);
    const out: Labelled[] = [];
    const visit = (node: ts.Node): void => {
        if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
            const attribute = (name: string): ts.Expression | undefined => {
                const found = node.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === name);
                return found?.initializer && ts.isJsxExpression(found.initializer) ? found.initializer.expression : undefined;
            };
            const children = ts.isJsxOpeningElement(node) ? (node.parent as ts.JsxElement).children.filter((c) => !(ts.isJsxText(c) && c.text.trim() === '')) : [];
            const only = children.length === 1 && ts.isJsxExpression(children[0]!) ? children[0].expression : undefined;
            const entry = attribute('named');
            const labels = keysOf(entry ? attribute('label') : (attribute('text') ?? only), namespaces);
            const names = keysOf(entry ?? attribute('aria-label'), namespaces);
            if (labels && names) {
                const pairs = labels.length === names.length ? labels.map((label, i) => ({ label, name: names[i]! })) : labels.flatMap((label) => names.map((name) => ({ label, name })));
                out.push({ where: `${where}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`, pairs });
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return out;
}

function mismatches(found: Labelled[]): string[] {
    return found.flatMap(({ where, pairs }) =>
        pairs.flatMap(({ label, name }) =>
            CATALOGUES.flatMap(([locale, catalogue]) => {
                const [shown, named] = [messageAt(catalogue, label), messageAt(catalogue, name)];
                if (shown === null || named === null) return [`${where} ${locale}: no message ${shown === null ? label : name}`];
                return holds(named, shown) ? [] : [`${where} ${locale}: "${shown}" is not in the name "${named}" (${name})`];
            }),
        ),
    );
}

/** The module's components, and the shared package's: one that moves there stays judged. */
const FOUND = ['src/components/pm', 'packages/ui/src'].flatMap((dir) => tsxUnder(path.join(ROOT, dir))).flatMap((file) => labelledIn(path.relative(ROOT, file), fs.readFileSync(file, 'utf8')));

describe('a control of the PM module is named by the label it shows', () => {
    it('finds the controls it judges', () => {
        expect(FOUND.length).toBeGreaterThan(100);
    });

    it('says the label within the name, in English and in Bulgarian', () => {
        expect(mismatches(FOUND)).toEqual([]);
    });

    it('sees a name that says it in other words, in a prop, in a child and in a choice', () => {
        const source = `
            function Row({ first }) {
                const t = useTranslations('modules.pm.milestones');
                const tStates = useTranslations('modules.pm.settings.states');
                return <><Button text={t('moveUp')} aria-label={t('moveDownNamed', { name })} /><button aria-label={tStates('moveUpNamed', { name })}>{tStates('moveDown')}</button><Button text={first ? t('moveUp') : t('moveDown')} aria-label={first ? t('moveUpNamed', { name }) : t('moveUpNamed', { name })} /></>;
            }`;
        expect(mismatches(labelledIn('row.tsx', source)).filter((m) => m.includes(' en: '))).toHaveLength(3);
        expect(mismatches(labelledIn('row.tsx', source.replaceAll('moveDownNamed', 'moveUpNamed').replace("tStates('moveDown')", "tStates('moveUp')").replace(": t('moveDown')}", ": t('moveUp')}")))).toEqual([]);
    });

    it('compares whole words, and reads the entry of a menu', () => {
        expect(holds('Настройки за времето на {name}', 'Време')).toBe(false);
        expect(holds('Време: настройки на {name}', 'Време')).toBe(true);
        const source = `
            function Row() {
                const t = useTranslations('modules.pm.time.projectTime');
                return <MoreRowAction label={t('open')} named={t('openNamed', { name })} />;
            }`;
        expect(mismatches(labelledIn('row.tsx', source))).toEqual([]);
        expect(mismatches(labelledIn('row.tsx', source.replace("t('open')", "t('rates')")))).toHaveLength(2);
    });
});
