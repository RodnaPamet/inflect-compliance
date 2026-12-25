/**
 * Cuts a file into its records while it is read.
 *
 * A record (one invoice, one transaction, one customer) is small enough to hold
 * as a tree; the file is not. Each is handed over when it closes and then
 * forgotten, so memory grows with the largest record, not with the file.
 */
import type { XmlHandler, XmlName } from './xml';

const NONE: readonly SaftNode[] = [];

export class SaftNode {
    text = '';
    private kept: SaftNode[] | null = null;
    private lastIndex = 0;

    constructor(readonly name: string, readonly index: number, readonly offset: number, readonly parent: SaftNode | null) {}

    get children(): readonly SaftNode[] {
        return this.kept ?? NONE;
    }

    append(name: string, numbered: boolean, offset: number): SaftNode {
        this.kept ??= [];
        const before = this.kept[this.kept.length - 1];
        this.lastIndex = numbered ? (before?.name === name ? this.lastIndex + 1 : 1) : 0;
        const child = new SaftNode(name, this.lastIndex, offset, this);
        this.kept.push(child);
        return child;
    }

    child(name: string): SaftNode | null {
        return this.kept?.find((one) => one.name === name) ?? null;
    }

    all(name: string): readonly SaftNode[] {
        return this.kept?.filter((one) => one.name === name) ?? NONE;
    }

    /** The text of a child, or of a child's child; null when it is not there. */
    value(name: string, inner?: string): string | null {
        const child = this.child(name);
        return inner === undefined ? (child?.text ?? null) : (child?.child(inner)?.text ?? null);
    }

    step(): string {
        return `/${this.name}${this.index > 0 ? `[${this.index}]` : ''}`;
    }
}

export interface RecordSink {
    enter(section: SaftNode, path: string): void;
    record(record: SaftNode, path: string, end: number): void;
    leave(section: SaftNode, path: string): void;
}

/** Elements handed over whole; everything above them is a section. */
const RECORDS: ReadonlySet<string> = new Set([
    'Header', 'Account', 'Taxonomy', 'Customer', 'Supplier', 'TaxTableEntry', 'UOMTableEntry', 'AnalysisTypeTableEntry', 'MovementTypeTableEntry',
    'Product', 'PhysicalStockEntry', 'Owner', 'Asset', 'CorrespondingAccountReport', 'Transaction', 'Invoice', 'Payment', 'StockMovement', 'AssetTransaction',
    'NumberOfEntries', 'TotalDebit', 'TotalCredit', 'NumberOfMovementLines', 'TotalQuantityReceived', 'TotalQuantityIssued', 'NumberOfAssetTransactions',
]);

export class RecordCutter implements XmlHandler {
    private readonly sections: SaftNode[] = [];
    private readonly counts: Map<string, number>[] = [];
    private current: SaftNode | null = null;
    private path = '';

    constructor(private readonly repeated: ReadonlySet<string>, private readonly sink: RecordSink) {}

    open(name: XmlName, _attributes: unknown, _declared: unknown, offset: number): boolean {
        const { local } = name;
        const numbered = this.repeated.has(local);
        if (this.current) {
            this.current = this.current.append(local, numbered, offset);
            return true;
        }
        let index = 0;
        const counts = this.counts[this.counts.length - 1];
        if (numbered && counts) {
            index = (counts.get(local) ?? 0) + 1;
            counts.set(local, index);
        }
        const node = new SaftNode(local, index, offset, null);
        if (RECORDS.has(local)) {
            this.current = node;
            return true;
        }
        this.sections.push(node);
        this.counts.push(new Map());
        this.path += node.step();
        this.sink.enter(node, this.path);
        return true;
    }

    text(value: string): void {
        if (this.current && this.current.children.length === 0) this.current.text += value;
    }

    close(offset: number): void {
        const node = this.current;
        if (node) {
            this.current = node.parent;
            if (!node.parent) this.sink.record(node, this.path + node.step(), offset);
            return;
        }
        const section = this.sections.pop();
        this.counts.pop();
        if (!section) return;
        this.sink.leave(section, this.path);
        this.path = this.path.slice(0, this.path.length - section.step().length);
    }
}
