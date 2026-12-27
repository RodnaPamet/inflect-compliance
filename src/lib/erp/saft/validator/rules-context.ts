/** What the business rules share: where they are, what the file has shown so far, and how to report. */
import type { FindingLog } from './findings';
import type { Period, SaftExpected } from './expected';
import type { SaftNode } from './records';

export type AccountRow = { readonly accountId: string; opening: bigint; closing: bigint; moved: bigint; readonly path: string; readonly offset: number };

export class RuleContext {
    readonly counts: Record<string, number> = {};
    readonly totals: Record<string, string> = {};

    /** What the master files declare. Schema order puts them before everything that refers to them. */
    readonly accounts = new Set<string>();
    readonly ownAccounts = new Map<string, AccountRow>();
    readonly customers = new Set<string>();
    readonly suppliers = new Set<string>();
    readonly taxes = new Set<string>();
    readonly units = new Set<string>();
    readonly analyses = new Set<string>();
    readonly movementTypes = new Set<string>();
    readonly products = new Set<string>();
    readonly assets = new Set<string>();
    readonly transactions = new Set<string>();

    /** Where the record in hand holds an empty mandatory text: told once, as that. */
    blanks: ReadonlySet<number> = new Set();

    /** The filer as a counterparty. */
    readonly ownId: string;
    private readonly told = new Set<string>();
    private recordPath = '';

    constructor(
        readonly log: FindingLog,
        readonly kind: SaftExpected['datasetKind'],
        readonly period: Period,
        readonly taxpayerId: string,
    ) {
        this.ownId = `10${taxpayerId}`;
    }

    at(path: string): void {
        this.recordPath = path;
    }

    pathOf(node: SaftNode): string {
        let inner = '';
        for (let one = node; one.parent; one = one.parent) inner = one.step() + inner;
        return this.recordPath + inner;
    }

    error(node: SaftNode, code: string, detail: string): void {
        this.log.add('ERROR', code, this.pathOf(node), node.offset, detail);
    }

    /** Something that may be right. The code says so, and a person decides. */
    doubt(node: SaftNode, code: `DOUBT_${string}`, detail: string): void {
        this.log.add('WARNING', code, this.pathOf(node), node.offset, detail);
    }

    /** True the first time only: one wrong value used on every line is one finding. */
    first(code: string, value: string): boolean {
        const key = `${code} ${value}`;
        if (this.told.has(key)) return false;
        this.told.add(key);
        return true;
    }

    count(name: string, by = 1): void {
        this.counts[name] = (this.counts[name] ?? 0) + by;
    }
}
