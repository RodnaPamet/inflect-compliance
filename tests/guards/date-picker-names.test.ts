/**
 * Every date field has a name (#6851, #6690).
 *
 * A picker's trigger is a `role="combobox"`: what it shows is its VALUE, and a
 * value names nothing. While it was a plain button, a picker without a label
 * was at least called by its text ("Select date"); now a screen reader would
 * say "combobox" and no more. So each `<DatePicker>` and `<DateRangePicker>`
 * is named where it is used, in one of the ways below.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import ts from 'typescript';

const ROOT = path.resolve(__dirname, '../..');
const PICKERS = new Set(['DatePicker', 'DateRangePicker']);

/** Its id comes from the caller, whose `<FormField>` or `<PropertyRow htmlFor>` names it. */
const NAMED_BY_THE_CALLER = ['src/components/pm/work-items/fields/CustomFieldInput.tsx'];

function sources(dir: string): string[] {
    return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
        const file = `${dir}/${e.name}`;
        if (e.isDirectory()) return file === 'src/components/ui/date-picker' ? [] : sources(file);
        return e.name.endsWith('.tsx') ? [file] : [];
    });
}

const attributesOf = (el: ts.JsxOpeningLikeElement) =>
    new Map(el.attributes.properties.filter(ts.isJsxAttribute).map((a) => [a.name.getText(), a.initializer?.getText().replace(/^\{([\s\S]*)\}$/, '$1') ?? 'true']));

/** The element a picker is the child of, through `{condition && …}` and brackets. */
function parentElement(el: ts.Node): ts.JsxElement | undefined {
    let at = el.parent;
    while (at && !ts.isJsxElement(at) && !ts.isJsxFragment(at)) at = at.parent;
    return at && ts.isJsxElement(at) ? at : undefined;
}

function unnamedPickers(name: string, text: string): string[] {
    const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const labelled = new Set<string>();
    const pickers: ts.JsxOpeningLikeElement[] = [];
    const visit = (node: ts.Node): void => {
        if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
            const target = attributesOf(node).get('htmlFor');
            if (target) labelled.add(target);
            if (PICKERS.has(node.tagName.getText())) pickers.push(node);
        }
        ts.forEachChild(node, visit);
    };
    visit(file);
    return pickers
        .filter((picker) => {
            const own = attributesOf(picker);
            if (own.has('aria-label') || own.has('aria-labelledby')) return false;
            if (own.has('id') && labelled.has(own.get('id')!)) return false;
            // A `FormField` gives its one child the id its label points at.
            const parent = parentElement(picker)?.openingElement;
            const fields = parent?.tagName.getText() === 'FormField' ? parent.attributes.properties : [];
            return !fields.some((a) => ts.isJsxSpreadAttribute(a) || a.name.getText() === 'label');
        })
        .map((picker) => `${name}:${file.getLineAndCharacterOfPosition(picker.getStart()).line + 1}`);
}

describe('a date field has a name', () => {
    const files = [...sources('src/app'), ...sources('src/components'), ...sources('packages/ui/src')].filter((f) => /<Date(Range)?Picker\b/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));

    it('finds the pickers of the product', () => {
        expect(files.length).toBeGreaterThan(60);
        expect(files).toEqual(expect.arrayContaining(NAMED_BY_THE_CALLER));
    });

    it('names each: a FormField, a label for its id, or its own aria-label', () => {
        const unnamed = files.filter((f) => !NAMED_BY_THE_CALLER.includes(f)).flatMap((f) => unnamedPickers(f, fs.readFileSync(path.join(ROOT, f), 'utf8')));
        expect(unnamed).toEqual([]);
    });

    it.each([
        ['nothing', '<div><DatePicker value={d} /></div>', 1],
        ['a label that points nowhere', '<div><label>Due</label><DatePicker id="due" /></div>', 1],
        ['a FormField round a box round it', '<FormField label="Due"><div><DatePicker /></div></FormField>', 1],
        ['a FormField', '<FormField label="Due">{may && <DatePicker />}</FormField>', 0],
        ['a label for it', '<div><label htmlFor="due">Due</label><DateRangePicker id="due" /></div>', 0],
        ['a label for a computed id', '<div><label htmlFor={`${p}-due`}>Due</label><DatePicker id={`${p}-due`} /></div>', 0],
        ['its own', '<DatePicker aria-label={t("due")} />', 0],
    ])('is shown %s', (_what, jsx, unnamed) => {
        expect(unnamedPickers('x.tsx', `const x = ${jsx};`)).toHaveLength(unnamed);
    });
});
