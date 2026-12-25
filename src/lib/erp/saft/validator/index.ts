/**
 * The independent SAF-T validator (Inflect Business P19). Server only.
 *
 * It shares nothing with the exporter: neither imports the other's parts, so a
 * mistake in one is not a mistake in both. `VALID` means the file meets НАП's
 * published schema and the rules read from НАП's published text. It does not
 * mean НАП's service will accept it; only that service can say so (U11).
 */
import { fileNameOf, periodOf } from './expected';
import type { SaftExpected } from './expected';
import { FindingLog, quote } from './findings';
import type { SaftFinding } from './findings';
import { RecordCutter } from './records';
import { BusinessRules } from './rules';
import { compileSchema } from './xsd-compile';
import { SchemaChecker } from './xsd-check';
import { UnsupportedSchema } from './xsd-model';
import type { CompiledSchema } from './xsd-model';
import { LineIndex, readXml } from './xml';
import type { XmlHandler } from './xml';
import { openSchema, publishedSchemaBytes, SAFT_SCHEMA_SHA256, SAFT_SCHEMA_VERSION } from '../schema';

export type { SaftFinding } from './findings';
export type { SaftExpected } from './expected';

export type SaftVerdict = {
    status: 'VALID' | 'INVALID' | 'UNRESOLVED';
    schemaVersion: typeof SAFT_SCHEMA_VERSION;
    schemaSha256: string;
    findings: SaftFinding[];
    truncated: boolean;
    counts: Record<string, number>;
    /** Decimal text of minor units. */
    totals: Record<string, string>;
};

/** Twice the size of a very large month. Above it the file is not read at all. */
export const SAFT_MAX_BYTES = 64 * 1024 * 1024;
const FORMAT_PREFIX = 'nsSAFT';

type Schema = { readonly sha256: string; readonly compiled: CompiledSchema | null; readonly code: string; readonly reason: string };

/** Opens and compiles a schema, or says why nothing can be held against it. */
export function loadSchema(bytes: Uint8Array): Schema {
    const opened = openSchema(bytes);
    if (!opened.ok) return { sha256: opened.sha256, compiled: null, code: 'SCHEMA_NOT_PUBLISHED_ONE', reason: opened.reason };
    try {
        return { sha256: opened.sha256, compiled: compileSchema(opened.text), code: '', reason: '' };
    } catch (error) {
        if (!(error instanceof UnsupportedSchema)) throw error;
        return { sha256: opened.sha256, compiled: null, code: 'SCHEMA_NOT_UNDERSTOOD', reason: error.message };
    }
}

let published: Schema | null = null;

export function validateSaft(bytes: Uint8Array, expected: SaftExpected): SaftVerdict {
    published ??= loadSchema(publishedSchemaBytes());
    return validateAgainst(published, bytes, expected);
}

function answer(status: SaftVerdict['status'], sha256: string, log: FindingLog, lines: LineIndex | null, rules?: BusinessRules): SaftVerdict {
    return {
        status,
        schemaVersion: SAFT_SCHEMA_VERSION,
        schemaSha256: sha256,
        ...log.result(lines),
        counts: rules ? { ...rules.context.counts } : {},
        totals: rules ? { ...rules.context.totals } : {},
    };
}

function unresolved(sha256: string, code: string, reason: string): SaftVerdict {
    const log = new FindingLog();
    log.add('ERROR', code, '/', null, reason);
    return answer('UNRESOLVED', sha256, log, null);
}

/** The first element outside the prefix НАП's service expects, once: every element after it repeats it. */
function prefixWatch(log: FindingLog, checker: SchemaChecker): Pick<XmlHandler, 'open'> {
    let told = false;
    return {
        open(name, _attributes, _declared, offset) {
            if (!told && name.prefix !== FORMAT_PREFIX) {
                told = true;
                log.add('ERROR', 'NAMESPACE_PREFIX', checker.path(), offset, `${name.local} is written ${name.prefix === '' ? 'without a prefix' : `with the prefix ${quote(name.prefix)}`}. Every element must be written with ${FORMAT_PREFIX}:.`);
            }
            return true;
        },
    };
}

/** For the tests: `validateSaft` with the schema given. */
export function validateAgainst(schema: Schema, bytes: Uint8Array, expected: SaftExpected): SaftVerdict {
    const { sha256, compiled } = schema;
    if (!compiled || sha256 !== SAFT_SCHEMA_SHA256) return unresolved(sha256, schema.code || 'SCHEMA_NOT_PUBLISHED_ONE', schema.reason);
    const period = periodOf(expected);
    if (!period) return unresolved(sha256, 'PERIOD_NOT_UNDERSTOOD', `${quote(expected.periodLabel)} is not a period of a file of this kind.`);
    if (bytes.byteLength > SAFT_MAX_BYTES) return unresolved(sha256, 'FILE_TOO_LARGE', `The file has ${bytes.byteLength} bytes; at most ${SAFT_MAX_BYTES} are read.`);

    const structure = new FindingLog();
    let source: string;
    try {
        source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
        structure.add('ERROR', 'NOT_UTF8', '/', null, 'The file is not UTF-8 text.');
        return answer('INVALID', sha256, structure, null);
    }
    const lines = new LineIndex(source);
    const checker = new SchemaChecker(compiled, structure);
    const business = new FindingLog();
    const prefix = prefixWatch(business, checker);
    const rules = new BusinessRules(business, expected, period);
    const cutter = new RecordCutter(compiled.repeated, rules);
    checker.onBlank = (path, name, offset) => rules.blank(path, name, offset);

    // The rules read only what the schema has accepted, so they stop at its first error.
    const fault = readXml(source, {
        open(name, attributes, declared, offset) {
            if (!checker.open(name, attributes, declared, offset)) return false;
            prefix.open(name, attributes, declared, offset);
            if (structure.errors === 0) cutter.open(name, attributes, declared, offset);
            return true;
        },
        text(value, offset) {
            checker.text(value, offset);
            if (structure.errors === 0) cutter.text(value);
        },
        close(offset) {
            checker.close(offset);
            if (structure.errors === 0) cutter.close(offset);
        },
    });
    if (checker.unsupported) return unresolved(sha256, 'FILE_NOT_UNDERSTOOD', checker.unsupported);
    if (fault) structure.add('ERROR', fault.code, checker.path(), fault.offset, fault.detail);

    const named = fileNameOf(expected.datasetKind, period, expected.taxpayerId);
    const log = structure.errors === 0 ? business : structure;
    if (log === business) business.absorb(structure);
    if (expected.fileName !== named) log.add('ERROR', 'FILE_NAME', '/', null, `The file must be named ${named}.`);
    if (source.charCodeAt(0) === 0xfeff) log.add('WARNING', 'DOUBT_BYTE_ORDER_MARK', '/', 0, 'The file starts with a byte order mark. The published examples have none.');
    if (structure.errors > 0) {
        log.add('WARNING', 'RULES_NOT_RUN', '/', null, 'The file does not meet the schema, so its counts, totals, codes and references were not checked.');
        return answer('INVALID', sha256, log, lines);
    }
    rules.finish();
    return answer(log.errors > 0 ? 'INVALID' : 'VALID', sha256, log, lines, rules);
}
