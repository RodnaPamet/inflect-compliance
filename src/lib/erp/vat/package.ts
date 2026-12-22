/**
 * One period's package, built from frozen facts (Inflect Business P17.2,
 * P17.3): the registers, the return, the VIES statement, the files, the bridge
 * and everything that stops it from being approved.
 *
 * Pure and deterministic: the same facts always give the same bytes and the
 * same hashes, and nothing here reads a clock. When the facts change, the
 * hashes change, and a package approved on the earlier facts is no longer the
 * one a person approved.
 */
import { buildBridge, type BridgeEntryFact, type LedgerVatFact, type VatBridge } from './bridge';
import { encodeCp1251, unencodable } from './cp1251';
import { contentHashOf, rulesetHash, sha256Hex } from './hash';
import {
    TAX_FILE_NAMES, TaxFieldError, renderDeklar, renderPokupki, renderProdagbi, renderVies, type ErpTaxFileKind, type TaxFiler,
} from './layouts';
import {
    DEFAULT_SETTLEMENT, buildBoxes, buildRegisters, oneSign, partialCreditOf, sortEntries, taxLineProblems,
    type Registers, type TaxEntryFacts, type TaxSettlement,
} from './registers';
import { taxCodeOn, type ErpTaxRuleset, type ReturnBoxes } from './ruleset';
import { validateVatFiles, validateViesFile } from './validate';
import { buildVies, viesNumberProblem, type ViesStatement } from './vies';

/** The contract the next phase reads an approved package through. */
export const VAT_PACKAGE_CONTRACT = 'inflect-erp-vat-package/1';

export type TaxPackageService = 'VAT_RETURN' | 'VIES_RETURN';

export interface PackageFinding {
    readonly code: string;
    /** A blocker stops approval; a warning is shown to whoever approves. */
    readonly severity: 'BLOCKER' | 'WARNING';
    /** The entry, document or file the finding is about. */
    readonly subject: string | null;
    readonly detail: string | null;
}

/** What the period holds besides the entries it reports. */
export interface PeriodCounts {
    readonly unresolved: readonly { readonly kind: string; readonly id: string; readonly why: 'NO_DECISION' | 'SOURCE_CHANGED' }[];
    readonly held: readonly string[];
    readonly blocked: readonly { readonly id: string; readonly why: string }[];
    readonly excluded: readonly string[];
}

export interface PackageInput {
    readonly service: TaxPackageService;
    readonly ruleset: ErpTaxRuleset;
    readonly bookId: string;
    readonly periodCode: string;
    readonly currency: string;
    readonly filer: TaxFiler;
    readonly filerRevision: number;
    readonly entries: readonly TaxEntryFacts[];
    readonly counts: PeriodCounts;
    readonly ledger: readonly LedgerVatFact[];
    readonly reportedElsewhere: readonly string[];
    /** The year's provisional coefficient, or null when none is recorded. */
    readonly coefficientBp: number | null;
    /** Partial credit was claimed in this calendar year. */
    readonly yearHasPartialCredit: boolean;
    readonly settlement: TaxSettlement;
}

export interface PackageFile {
    readonly kind: ErpTaxFileKind;
    readonly fileName: string;
    readonly bytes: Uint8Array;
    readonly sha256: string;
    readonly recordCount: number;
}

export interface BuiltPackage {
    readonly inputHash: string;
    readonly manifestHash: string;
    readonly manifest: PackageManifest;
    readonly boxes: ReturnBoxes;
    readonly registers: Registers;
    readonly vies: ViesStatement;
    readonly bridge: VatBridge;
    readonly files: readonly PackageFile[];
    readonly findings: readonly PackageFinding[];
}

export interface PackageManifest {
    readonly contract: typeof VAT_PACKAGE_CONTRACT;
    readonly service: TaxPackageService;
    readonly bookId: string;
    readonly vatNumber: string;
    readonly periodCode: string;
    readonly currency: string;
    readonly ruleset: { readonly version: string; readonly hash: string };
    readonly inputHash: string;
    readonly filerRevision: number;
    readonly settlement: TaxSettlement;
    readonly boxes: ReturnBoxes;
    readonly vies: { readonly required: boolean; readonly rows: number; readonly goodsMinor: number; readonly servicesMinor: number };
    readonly counts: { readonly included: number; readonly excluded: number; readonly held: number; readonly blocked: number; readonly unresolved: number };
    readonly bridge: { readonly ledgerMinor: number; readonly returnMinor: number; readonly differenceMinor: number };
    readonly files: readonly { readonly kind: string; readonly fileName: string; readonly sha256: string; readonly byteLength: number; readonly recordCount: number }[];
}

function sourceOf(entry: TaxEntryFacts): BridgeEntryFact['source'] {
    return entry.sourceKind === 'MANUAL' ? null : { kind: entry.sourceKind, id: entry.sourceId };
}

function bridgeFact(ruleset: ErpTaxRuleset, entry: TaxEntryFacts, coefficientBp: number): BridgeEntryFact {
    const fact = { output: 0, full: 0, partial: 0, none: 0, adjustment: 0, selfCharged: false };
    for (const line of entry.lines) {
        const rule = taxCodeOn(ruleset, line.taxCode, entry.taxPointDay);
        if (!rule) continue;
        if (rule.sales?.vat) fact.output += line.vatMinor;
        if (rule.purchases && rule.sales) fact.selfCharged = true;
        if (rule.code === 'ADJ_ANNUAL_CREDIT') fact.adjustment += line.vatMinor;
        else if (line.deduction === 'FULL') fact.full += line.vatMinor;
        else if (line.deduction === 'PARTIAL') fact.partial += line.vatMinor;
        else if (line.deduction === 'NONE') fact.none += line.vatMinor;
    }
    return {
        entryId: entry.id, source: sourceOf(entry), outputMinor: fact.output, fullCreditMinor: fact.full, partialTaxMinor: fact.partial,
        partialCreditMinor: partialCreditOf(fact.partial, coefficientBp), nonDeductibleMinor: fact.none, adjustmentMinor: fact.adjustment,
        selfCharged: fact.selfCharged, corrects: entry.originPeriodCode !== entry.periodCode,
    };
}

function hasPartial(entries: readonly TaxEntryFacts[]): boolean {
    return entries.some((e) => e.lines.some((l) => l.deduction === 'PARTIAL'));
}

function factFindings(input: PackageInput, registers: Registers, vies: ViesStatement, boxes: ReturnBoxes): PackageFinding[] {
    const out: PackageFinding[] = [];
    const block = (code: string, subject: string | null = null, detail: string | null = null) => out.push({ code, severity: 'BLOCKER', subject, detail });
    for (const u of input.counts.unresolved) block(u.why === 'SOURCE_CHANGED' ? 'SOURCE_CHANGED' : 'UNRESOLVED_SOURCE', u.id, u.kind);
    for (const id of input.counts.held) block('ENTRY_HELD', id);
    for (const b of input.counts.blocked) block('ENTRY_BLOCKED', b.id, b.why);

    const seen = new Map<string, string>();
    for (const entry of sortEntries(input.entries)) {
        for (const line of entry.lines) {
            const at = { taxPointDay: entry.taxPointDay, documentCode: entry.documentCode, register: entry.register, vatNumber: entry.counterparty.vatNumber };
            for (const problem of taxLineProblems(input.ruleset, line, at)) block(problem, entry.id, line.taxCode);
        }
        const party = entry.counterparty.vatNumber ?? entry.counterparty.companyNumber ?? entry.counterparty.legalName;
        const sign = entry.lines.some((l) => l.baseMinor < 0 || l.vatMinor < 0) ? '-' : '+';
        const issuer = entry.register === 'PURCHASES' ? party : '';
        const key = [entry.register, entry.documentCode, entry.documentNumber, issuer, sign].join('\u0001');
        const first = seen.get(key);
        if (first) block('DUPLICATE_DOCUMENT', entry.id, first);
        else seen.set(key, entry.id);
        const odd = [...unencodable(entry.counterparty.legalName), ...unencodable(entry.subject), ...unencodable(entry.documentNumber)];
        if (odd.length > 0) block('TEXT_NOT_ENCODABLE', entry.id, odd.join(''));
    }
    for (const row of [...registers.sales, ...registers.purchases]) if (!oneSign(row.cells)) block('MIXED_SIGNS', row.entryId);

    if (hasPartial(input.entries) && input.coefficientBp === null) block('COEFFICIENT_MISSING');
    const isDecember = input.periodCode.endsWith('-12');
    const adjusted = input.entries.some((e) => e.lines.some((l) => l.taxCode === 'ADJ_ANNUAL_CREDIT'));
    if (isDecember && (input.yearHasPartialCredit || hasPartial(input.entries)) && !adjusted) block('ANNUAL_ADJUSTMENT_MISSING');
    if (input.settlement.offsetMinor < 0 || input.settlement.offsetMinor > boxes['50']) block('OFFSET_TOO_LARGE');
    for (const id of vies.withoutNumber) block('VIES_NUMBER_MISSING', id);
    for (const row of vies.rows) {
        const problem = viesNumberProblem(row, input.periodCode);
        if (problem) block(problem, row.entryIds[0] ?? null, row.vatNumber);
    }

    const filer = input.filer;
    const odd = [filer.legalName, filer.address, filer.submitterName, filer.submitterCity, filer.submitterAddress].flatMap(unencodable);
    if (odd.length > 0) block('TEXT_NOT_ENCODABLE', null, [...new Set(odd)].join(''));
    if (input.entries.length === 0 && input.counts.unresolved.length === 0) out.push({ code: 'NIL_PERIOD', severity: 'WARNING', subject: null, detail: null });
    if (vies.rows.some((r) => r.originPeriodCode !== null)) out.push({ code: 'VIES_CORRECTS_EARLIER_PERIOD', severity: 'WARNING', subject: null, detail: null });
    return out;
}

function fileOf(kind: ErpTaxFileKind, text: string, recordCount: number): PackageFile {
    const bytes = encodeCp1251(text);
    return { kind, fileName: TAX_FILE_NAMES[kind], bytes, sha256: sha256Hex(bytes), recordCount };
}

function renderFiles(input: PackageInput, registers: Registers, boxes: ReturnBoxes, vies: ViesStatement): PackageFile[] {
    const { filer, periodCode } = input;
    if (input.service === 'VIES_RETURN') return [fileOf('VIES', renderVies(filer, periodCode, vies), 4 + vies.rows.length)];
    return [
        fileOf('DEKLAR', renderDeklar(filer, periodCode, registers, boxes), 1),
        fileOf('PRODAGBI', renderProdagbi(filer, periodCode, registers), registers.sales.length),
        fileOf('POKUPKI', renderPokupki(filer, periodCode, registers), registers.purchases.length),
    ];
}

function readBack(input: PackageInput, files: readonly PackageFile[]): PackageFinding[] {
    const expect = { vatNumber: input.filer.vatNumber, periodCode: input.periodCode };
    const bytesOf = (kind: ErpTaxFileKind) => files.find((f) => f.kind === kind)?.bytes ?? null;
    const found = input.service === 'VIES_RETURN'
        ? validateViesFile(bytesOf('VIES'), expect)
        : validateVatFiles({ DEKLAR: bytesOf('DEKLAR'), PRODAGBI: bytesOf('PRODAGBI'), POKUPKI: bytesOf('POKUPKI') }, expect);
    return found.map((f) => ({
        code: f.code, severity: 'BLOCKER', subject: f.file, detail: [f.record, f.field].filter((v) => v !== null).join(' ') || null,
    }));
}

/** The facts a package was built from, as one hash. */
export function packageInputHash(input: PackageInput): string {
    return contentHashOf({
        service: input.service, bookId: input.bookId, periodCode: input.periodCode, currency: input.currency,
        ruleset: { version: input.ruleset.version, hash: rulesetHash(input.ruleset) }, filer: input.filer, filerRevision: input.filerRevision,
        entries: sortEntries(input.entries),
        unresolved: [...input.counts.unresolved].map((u) => `${u.kind}:${u.id}:${u.why}`).sort(),
        held: [...input.counts.held].sort(), blocked: [...input.counts.blocked].map((b) => `${b.id}:${b.why}`).sort(),
        excluded: [...input.counts.excluded].sort(),
        ledger: [...input.ledger].sort((a, b) => (a.journalId < b.journalId ? -1 : 1)),
        reportedElsewhere: [...input.reportedElsewhere].sort(),
        coefficientBp: input.coefficientBp, yearHasPartialCredit: input.yearHasPartialCredit, settlement: input.settlement,
    });
}

/** Builds the package. A value no field can hold is a finding, and then there are no files. */
export function buildPackage(input: PackageInput): BuiltPackage {
    const coefficientBp = input.coefficientBp ?? 0;
    const registers = buildRegisters(input.ruleset, input.entries);
    const boxes = buildBoxes(registers, coefficientBp, input.settlement);
    const vies = buildVies(input.ruleset, input.periodCode, input.entries);
    const bridge = buildBridge({
        ledger: input.ledger, entries: sortEntries(input.entries).map((e) => bridgeFact(input.ruleset, e, coefficientBp)),
        reportedElsewhere: new Set(input.reportedElsewhere), netReturnMinor: boxes['20'] - boxes['40'],
    });
    const findings = factFindings(input, registers, vies, boxes);
    let files: PackageFile[] = [];
    try {
        files = renderFiles(input, registers, boxes, vies);
        findings.push(...readBack(input, files));
    } catch (err) {
        if (!(err instanceof TaxFieldError)) throw err;
        findings.push({ code: 'FIELD_TOO_LONG', severity: 'BLOCKER', subject: null, detail: err.fieldCode });
    }
    const inputHash = packageInputHash(input);
    const manifest: PackageManifest = {
        contract: VAT_PACKAGE_CONTRACT, service: input.service, bookId: input.bookId, vatNumber: input.filer.vatNumber,
        periodCode: input.periodCode, currency: input.currency,
        ruleset: { version: input.ruleset.version, hash: rulesetHash(input.ruleset) }, inputHash, filerRevision: input.filerRevision,
        settlement: input.settlement, boxes,
        vies: { required: vies.rows.length > 0, rows: vies.rows.length, goodsMinor: vies.goodsMinor, servicesMinor: vies.servicesMinor },
        counts: {
            included: input.entries.length, excluded: input.counts.excluded.length, held: input.counts.held.length,
            blocked: input.counts.blocked.length, unresolved: input.counts.unresolved.length,
        },
        bridge: { ledgerMinor: bridge.ledgerMinor, returnMinor: bridge.returnMinor, differenceMinor: bridge.differenceMinor },
        files: files.map((f) => ({ kind: f.kind, fileName: f.fileName, sha256: f.sha256, byteLength: f.bytes.length, recordCount: f.recordCount })),
    };
    return { inputHash, manifestHash: contentHashOf(manifest), manifest, boxes, registers, vies, bridge, files, findings };
}

export { DEFAULT_SETTLEMENT };
