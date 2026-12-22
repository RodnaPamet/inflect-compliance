/**
 * Small edits of a valid SAF-T file. Each refuses when it does not find what it
 * changes: a case that changes nothing would pass for the wrong reason.
 */
export type Edit = (xml: string) => string;

const P = 'nsSAFT:';
const tagged = (xml: string) => xml.replace(/<(\/?)([A-Z])/g, `<$1${P}$2`);

/** The nth element of this name: from its opening tag to the end of its closing one. */
function find(xml: string, name: string, nth: number): { start: number; inner: number; close: number; end: number } {
    const [open, shut] = [`<${P}${name}>`, `</${P}${name}>`];
    let start = -1;
    for (let i = 0; i < nth; i += 1) {
        start = xml.indexOf(open, start + 1);
        if (start === -1) throw new Error(`There is no ${name} number ${nth} to change.`);
    }
    const inner = start + open.length;
    const close = xml.indexOf(shut, inner);
    return { start, inner, close, end: close + shut.length };
}

export const set = (name: string, value: string, nth = 1): Edit => (xml) => {
    const at = find(xml, name, nth);
    if (xml.slice(at.inner, at.close) === value) throw new Error(`${name} number ${nth} holds that already.`);
    return xml.slice(0, at.inner) + tagged(value) + xml.slice(at.close);
};
export const drop = (name: string, nth = 1): Edit => (xml) => {
    const at = find(xml, name, nth);
    return xml.slice(0, at.start) + xml.slice(at.end);
};
export const before = (name: string, added: string, nth = 1): Edit => (xml) => {
    const at = find(xml, name, nth);
    return xml.slice(0, at.start) + tagged(added) + xml.slice(at.start);
};
export const after = (name: string, added: string, nth = 1): Edit => (xml) => {
    const at = find(xml, name, nth);
    return xml.slice(0, at.end) + tagged(added) + xml.slice(at.end);
};
export const twice = (name: string, nth = 1): Edit => (xml) => {
    const at = find(xml, name, nth);
    return xml.slice(0, at.end) + xml.slice(at.start, at.end) + xml.slice(at.end);
};
/** Moves an element in front of another one. */
export const move = (name: string, target: string): Edit => (xml) => {
    const at = find(xml, name, 1);
    const cut = xml.slice(0, at.start) + xml.slice(at.end);
    const to = find(cut, target, 1);
    return cut.slice(0, to.start) + xml.slice(at.start, at.end) + cut.slice(to.start);
};
export const swapText = (from: string, to: string): Edit => (xml) => {
    if (!xml.includes(from)) throw new Error(`"${from}" is not in the file.`);
    return xml.split(from).join(to);
};
export const all = (...edits: Edit[]): Edit => (xml) => edits.reduce((text, edit) => edit(text), xml);
