/**
 * Writes values into НАП's layout (Inflect Business P35.2). Pure. The layout
 * tree decides the order, so a value cannot land in the wrong place, and what
 * the layout does not hold, asks for or allows is a problem told by its path.
 *
 * It writes what НАП's schema can check. Whether the portal takes the file is
 * known only once a person has uploaded one.
 */
import { escapeXml, hasIllegalXmlCharacter } from '../../saft/xml-writer';
import type { Dec92Node } from './xsd-tree';

export type Dec92Value = string | boolean | { readonly [name: string]: Dec92Value | undefined } | readonly { readonly [name: string]: Dec92Value | undefined }[];
export type Dec92Values = { readonly [name: string]: Dec92Value | undefined };

export interface Dec92Problem {
    readonly path: string;
    readonly code: 'UNKNOWN' | 'MISSING' | 'SHAPE' | 'TOO_SHORT' | 'TOO_LONG' | 'NOT_VALID';
}

const TEXT_OK = {
    text: () => true, money: (v: string) => /^-?\d{1,15}\.\d{2}$/.test(v), whole: (v: string) => /^\d{1,9}$/.test(v),
    yesno: (v: string) => v === 'true' || v === 'false', day: (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v),
} as const;

const isGroup = (v: Dec92Value): v is Dec92Values => typeof v === 'object' && !Array.isArray(v);

export function writeDec92(tree: readonly Dec92Node[], values: Dec92Values, notice: string): { readonly xml: string; readonly problems: readonly Dec92Problem[] } {
    const problems: Dec92Problem[] = [];
    const lines: string[] = [];

    function text(node: Dec92Node, value: Dec92Value, path: string, pad: string): void {
        const v = typeof value === 'boolean' ? String(value) : value;
        if (typeof v !== 'string' || !node.text) { problems.push({ path, code: 'SHAPE' }); return; }
        const length = [...v].length;
        if (length < (node.min ?? 0)) problems.push({ path, code: 'TOO_SHORT' });
        else if (node.max !== undefined && length > node.max) problems.push({ path, code: 'TOO_LONG' });
        else if (!TEXT_OK[node.text](v) || hasIllegalXmlCharacter(v)) problems.push({ path, code: 'NOT_VALID' });
        lines.push(`${pad}<${node.name}>${escapeXml(v)}</${node.name}>`);
    }

    function group(nodes: readonly Dec92Node[], given: Dec92Values, path: string, depth: number): void {
        const pad = '  '.repeat(depth);
        for (const name of Object.keys(given)) if (given[name] !== undefined && !nodes.some((n) => n.name === name)) problems.push({ path: `${path}${name}`, code: 'UNKNOWN' });
        for (const node of nodes) {
            const value = given[node.name];
            const at = `${path}${node.name}`;
            if (value === undefined) {
                if (!node.optional) problems.push({ path: at, code: 'MISSING' });
                continue;
            }
            if (!node.children) { text(node, value, at, pad); continue; }
            const each: readonly Dec92Value[] = node.repeats && Array.isArray(value) ? value : [value];
            each.forEach((one, i) => {
                if (!isGroup(one)) { problems.push({ path: at, code: 'SHAPE' }); return; }
                lines.push(`${pad}<${node.name}>`);
                group(node.children as readonly Dec92Node[], one, node.repeats ? `${at}.${i}.` : `${at}.`, depth + 1);
                lines.push(`${pad}</${node.name}>`);
            });
        }
    }

    group(tree, values, '', 1);
    return { xml: `<?xml version="1.0" encoding="UTF-8"?>\n<!-- ${escapeXml(notice).replace(/--+/g, '-')} -->\n<dec92>\n${lines.join('\n')}\n</dec92>\n`, problems };
}
