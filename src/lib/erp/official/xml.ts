/**
 * The XML of a file an authority reads (Inflect Business P32). Pure.
 *
 * A file is a tree of names and texts, in the order its schema gives. Nothing
 * is cut, padded or left out here: a text that does not fit is refused by the
 * schema check that follows, by the name of its element.
 */
import { escapeXml, hasIllegalXmlCharacter } from '@/lib/erp/saft/xml-writer';

/** One element: its name, and its text or the elements inside it. */
export type XmlNode = readonly [name: string, content: string | readonly XmlNode[]];

export const leaf = (name: string, value: string | number): XmlNode => [name, String(value)];
export const branch = (name: string, children: readonly XmlNode[]): XmlNode => [name, children];

function write([name, content]: XmlNode, path: string): string {
    if (typeof content !== 'string') return `<${name}>${content.map((c) => write(c, `${path}/${name}`)).join('')}</${name}>`;
    if (hasIllegalXmlCharacter(content)) throw new RangeError(`${path}/${name} holds a character XML does not take`);
    return content === '' ? `<${name} />` : `<${name}>${escapeXml(content)}</${name}>`;
}

/** The whole document; `encoding` is what the bytes are really written in. */
export function xmlDocument(root: XmlNode, encoding: 'utf-8' | 'windows-1251'): string {
    return `<?xml version="1.0" encoding="${encoding}"?>\r\n${write(root, '')}`;
}

/** A day in three parts, the way НОИ's files write one; all empty for no day. */
export function dayParts(name: string, day: string | null): XmlNode {
    const [year, month, date] = day === null ? ['', '', ''] : day.split('-');
    return branch(name, [leaf('Day', date), leaf('Month', month), leaf('Year', year)]);
}
