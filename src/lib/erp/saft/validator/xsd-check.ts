/**
 * Holds a file against the compiled schema while it is being read.
 *
 * After a wrong element the rest of that parent is still checked by name, so
 * one missing element does not report every element after it.
 */
import { quote } from './findings';
import type { FindingLog } from './findings';
import type { XmlAttribute, XmlHandler, XmlName } from './xml';
import { valueFault } from './xsd-values';
import type { CompiledSchema, ComplexType, SchemaType } from './xsd-model';

const XSI = 'http://www.w3.org/2001/XMLSchema-instance';
const ROOT = 'AuditFile';
/** The state of a parent whose order is already known to be wrong. */
const LOST = -1;

type Frame = {
    readonly name: string;
    readonly index: number;
    readonly offset: number;
    readonly type: SchemaType;
    state: number;
    text: string;
    counts: Map<string, number> | null;
    strayReported: boolean;
};

export class SchemaChecker implements XmlHandler {
    private readonly frames: Frame[] = [];
    private skipped = 0;
    /** Set when the file uses a feature of XML Schema this validator does not know. */
    unsupported: string | null = null;

    /**
     * Told of every mandatory text that is empty. The schema lets it pass; the
     * format does not, except in the records НАП publishes for an empty section.
     */
    onBlank: ((path: string, name: string, offset: number) => void) | null = null;

    constructor(private readonly schema: CompiledSchema, private readonly log: FindingLog) {}

    /** Where the reader is now, for the faults of the XML itself. */
    path(): string {
        return this.frames.map((frame) => `/${frame.name}${frame.index > 0 ? `[${frame.index}]` : ''}`).join('') || '/';
    }

    open(name: XmlName, attributes: readonly XmlAttribute[], _declared: unknown, offset: number): boolean {
        if (this.skipped > 0) {
            this.skipped += 1;
            return true;
        }
        const parent = this.frames[this.frames.length - 1];
        if (!parent) return this.openRoot(name, attributes, offset);
        const type = this.childType(parent, name, offset);
        if (!type) {
            this.skipped = 1;
            return true;
        }
        let index = 0;
        if (this.schema.repeated.has(name.local)) {
            parent.counts ??= new Map();
            index = (parent.counts.get(name.local) ?? 0) + 1;
            parent.counts.set(name.local, index);
        }
        return this.push(name.local, index, type, attributes, offset);
    }

    text(value: string, offset: number): void {
        const frame = this.frames[this.frames.length - 1];
        if (this.skipped > 0 || !frame || frame.type.kind === 'any') return;
        if (frame.type.kind === 'simple') {
            frame.text += value;
        } else if (!frame.strayReported && /[^ \t\n\r]/.test(value)) {
            frame.strayReported = true;
            this.error('SCHEMA_LOOSE_TEXT', offset, `There is loose text ${quote(value.trim())} between the elements of ${frame.name}.`);
        }
    }

    close(offset: number): void {
        if (this.skipped > 0) {
            this.skipped -= 1;
            return;
        }
        const frame = this.frames[this.frames.length - 1];
        if (frame.type.kind === 'simple') {
            const fault = valueFault(frame.text, frame.type);
            if (fault) this.error(fault.code, frame.offset, fault.detail);
            else if (this.onBlank && !/[^ \t\n\r]/.test(frame.text) && this.isMandatory(frame.name)) this.onBlank(this.path(), frame.name, frame.offset);
        } else if (frame.type.kind === 'complex' && frame.state !== LOST && !frame.type.model.complete[frame.state]) {
            this.error('SCHEMA_MISSING_ELEMENT', offset, `${frame.name} ends too early. Expected next: ${expected(frame.type, frame.state)}.`);
        }
        this.frames.pop();
    }

    private isMandatory(name: string): boolean {
        const parent = this.frames[this.frames.length - 2];
        return parent?.type.kind === 'complex' && parent.type.model.mandatory.has(name);
    }

    private error(code: string, offset: number, detail: string): void {
        this.log.add('ERROR', code, this.path(), offset, detail);
    }

    private openRoot(name: XmlName, attributes: readonly XmlAttribute[], offset: number): boolean {
        const root = this.schema.globals.get(ROOT);
        if (name.local !== ROOT || !root) {
            this.error('SCHEMA_WRONG_ROOT', offset, `The root element is ${name.local}; it must be ${ROOT}.`);
            return false;
        }
        if (name.ns !== this.schema.namespace) {
            this.error('SCHEMA_WRONG_NAMESPACE', offset, `${ROOT} is in the namespace ${quote(name.ns)}; it must be in "${this.schema.namespace}".`);
            return false;
        }
        return this.push(ROOT, 0, root.type, attributes, offset);
    }

    private push(name: string, index: number, type: SchemaType, attributes: readonly XmlAttribute[], offset: number): boolean {
        this.frames.push({ name, index, offset, type, state: 0, text: '', counts: null, strayReported: false });
        for (const one of attributes) {
            const located = one.ns === XSI && (one.local === 'schemaLocation' || one.local === 'noNamespaceSchemaLocation');
            if (one.ns === XSI && one.local === 'type') {
                this.unsupported = 'An element names its own type (xsi:type), which this validator does not follow.';
                return false;
            }
            if (located) {
                this.log.add('WARNING', 'DOUBT_SCHEMA_LOCATION', this.path(), offset, 'The file names a place to fetch the schema from. It was not followed; the published examples have none.');
            } else if (type.kind !== 'any') {
                this.error('SCHEMA_ATTRIBUTE', offset, `${name} carries the attribute ${one.prefix ? `${one.prefix}:` : ''}${one.local}; the format has no attributes.`);
            }
        }
        return true;
    }

    /** The type to hold a child against, or null when nothing is known about it. */
    private childType(parent: Frame, name: XmlName, offset: number): SchemaType | null {
        const ours = name.ns === this.schema.namespace;
        if (parent.type.kind === 'any') return (ours ? this.schema.globals.get(name.local)?.type : undefined) ?? { kind: 'any' };
        if (parent.type.kind === 'simple') {
            this.error('SCHEMA_UNKNOWN_ELEMENT', offset, `${parent.name} holds a value, so it cannot hold the element ${name.local}.`);
            return null;
        }
        const { model } = parent.type;
        const declared = ours ? model.byName.get(name.local) : undefined;
        if (!declared) {
            const why = ours ? `${name.local} has no place in ${parent.name}.` : `${name.local} is not in the namespace of the format.`;
            this.error(ours ? 'SCHEMA_UNKNOWN_ELEMENT' : 'SCHEMA_WRONG_NAMESPACE', offset, why);
            parent.state = LOST;
            return null;
        }
        if (parent.state === LOST) return declared.type;
        const next = model.next[parent.state].get(name.local);
        if (next === undefined) {
            this.error('SCHEMA_ORDER', offset, `${name.local} cannot come here in ${parent.name}. Expected next: ${expected(parent.type, parent.state)}.`);
            parent.state = LOST;
            return declared.type;
        }
        parent.state = next;
        return model.elements[next]?.type ?? null;
    }
}

function expected(type: ComplexType, state: number): string {
    const names = [...type.model.next[state].keys()];
    if (type.model.complete[state]) names.push(`the end of the element`);
    return names.length > 12 ? `${names.slice(0, 12).join(', ')} …` : names.join(', ');
}
