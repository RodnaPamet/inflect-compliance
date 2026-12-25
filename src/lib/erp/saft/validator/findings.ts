/**
 * What the validator found, kept short and kept clean.
 *
 * One mistake in an exporter repeats on every line of a large file. The log
 * keeps the first few of each kind, so one mistake cannot hide another, and
 * says when it left some out. Nothing personal is quoted: a finding is stored,
 * shown and exported long after the file itself is forgotten.
 */
import type { LineIndex } from './xml';

export type SaftFinding = { code: string; severity: 'ERROR' | 'WARNING'; path: string; line: number | null; detail: string };

const PER_CODE = 25;
const IN_ALL = 300;
const QUOTED = 60;

type Noted = Omit<SaftFinding, 'line'> & { readonly offset: number | null };

export class FindingLog {
    private readonly noted: Noted[] = [];
    private readonly seen = new Map<string, number>();
    private dropped = false;
    errors = 0;

    add(severity: SaftFinding['severity'], code: string, path: string, offset: number | null, detail: string): void {
        if (severity === 'ERROR') this.errors += 1;
        const count = (this.seen.get(code) ?? 0) + 1;
        this.seen.set(code, count);
        if (count > PER_CODE) this.dropped = true;
        else this.noted.push({ severity, code, path, offset, detail });
    }

    absorb(other: FindingLog): void {
        for (const one of other.noted) this.add(one.severity, one.code, one.path, one.offset, one.detail);
        this.dropped ||= other.dropped;
    }

    /** Errors first, each group in the order of the file. */
    result(lines: LineIndex | null): { findings: SaftFinding[]; truncated: boolean } {
        const ordered = [...this.noted.filter((one) => one.severity === 'ERROR'), ...this.noted.filter((one) => one.severity === 'WARNING')];
        const findings = ordered.slice(0, IN_ALL).map(({ offset, ...one }) => ({
            code: one.code,
            severity: one.severity,
            path: one.path,
            line: offset === null || !lines ? null : lines.lineOf(offset),
            detail: one.detail,
        }));
        return { findings, truncated: this.dropped || ordered.length > IN_ALL };
    }
}

/**
 * Hides anything that can be a person's number: an ЕГН or a foreigner's number
 * is ten digits, alone or behind a prefix, and a bank account is as private. A
 * company's own number (`10` and its ЕИК of nine digits) stays readable, or no
 * finding about a customer would say which.
 */
export function maskPersonal(text: string): string {
    return text
        .replace(/[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}/g, (iban) => `${iban.slice(0, 4)}…`)
        .replace(/[0-9]{10,}/g, (digits) => (/^10[0-9]{9}$/.test(digits) ? digits : `${digits.slice(0, 2)}${'*'.repeat(digits.length - 2)}`))
        .replace(/(^|[^0-9A-Z])13(?=[0-9]*[A-Z])[A-Z0-9*]{4,}/g, (_whole, before: string) => `${before}13…`);
}

/** A value from the file as a detail may show it: masked, on one line, cut. */
export function quote(value: string): string {
    const flat = value.length > 400 ? value.slice(0, 400) : value;
    const masked = maskPersonal(flat).replace(/\s+/g, ' ');
    return `"${masked.length > QUOTED ? `${masked.slice(0, QUOTED)}…` : masked}"`;
}
