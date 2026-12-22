/**
 * What an export found while it was built (Inflect Business P19). Kept
 * between steps as ids, codes and figures only: a packet's working state and
 * its findings are plain JSON, so no name and no number of a person goes in.
 */
import type { FilingFinding } from '@/lib/erp/filing/contract';

/** Of one code, this many records are named in a packet and the rest are counted. */
const NAMED_IN_PACKET = 15;

type Severity = FilingFinding['severity'];
interface Group { severity: Severity; subjects: Array<{ subject: string | null; values?: Record<string, string> }>; more: number }
export type SaftFindingState = Record<string, Group>;

export class SaftFindings {
    constructor(private readonly groups: SaftFindingState = {}, private readonly named = NAMED_IN_PACKET) {}

    private add(severity: Severity, code: string, subject: string | null, values?: Record<string, string>): void {
        const group = (this.groups[code] ??= { severity, subjects: [], more: 0 });
        if (group.subjects.some((s) => s.subject === subject && JSON.stringify(s.values) === JSON.stringify(values))) return;
        if (group.subjects.length < this.named) group.subjects.push({ subject, ...(values ? { values } : {}) });
        else group.more += 1;
    }

    block(code: string, subject: string | null = null, values?: Record<string, string>): void {
        this.add('BLOCKER', code, subject, values);
    }

    warn(code: string, subject: string | null = null, values?: Record<string, string>): void {
        this.add('WARNING', code, subject, values);
    }

    has(code: string): boolean {
        return code in this.groups;
    }

    blocked(): boolean {
        return Object.values(this.groups).some((g) => g.severity === 'BLOCKER');
    }

    state(): SaftFindingState {
        return this.groups;
    }

    list(): FilingFinding[] {
        return Object.entries(this.groups).flatMap(([code, g]) => [
            ...g.subjects.map((s) => ({ code, severity: g.severity, ...(s.subject === null ? {} : { subject: s.subject }), ...(s.values ? { values: s.values } : {}) })),
            ...(g.more > 0 ? [{ code, severity: g.severity, values: { more: String(g.more) } }] : []),
        ]);
    }
}
