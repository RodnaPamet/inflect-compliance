/**
 * The only way to use a pinned layout (Inflect Business P32). Server only.
 *
 * A schema counts while its bytes have the published SHA-256, a field table
 * while its digest is the one it was reviewed with. Anything else throws
 * `LayoutNotPinned`, and the caller exports nothing.
 */
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { canonicalJson } from '@/lib/canonical-json';
import { decodeCp1251 } from '@/lib/erp/vat/cp1251';
import { D1_TABLE, D6_TABLE, type TableField } from './nap-tables';
import { LAYOUT_PINS, type OfficialLayoutCode, type SchemaLayoutCode, type TableLayoutCode } from './pins';
import { PUBLISHED_SCHEMAS } from './schemas/published.generated';
import { checkAgainstSchema, compileOfficialSchema, type OfficialSchema, type SchemaFinding } from './xsd';

export class LayoutNotPinned extends Error {
    constructor(readonly layout: OfficialLayoutCode) { super(`${layout} is not the layout that was published`); }
}

export const sha256Hex = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');

const TABLES: Readonly<Record<TableLayoutCode, readonly TableField[]>> = { NAP_D1: D1_TABLE, NAP_D6: D6_TABLE };

/** Compiled once from bytes that had the right hash. */
const compiled = new Map<SchemaLayoutCode, OfficialSchema>();

export function openSchemaLayout(code: SchemaLayoutCode, stored: string = PUBLISHED_SCHEMAS[code]): OfficialSchema {
    const ours = stored === PUBLISHED_SCHEMAS[code];
    const known = ours ? compiled.get(code) : undefined;
    if (known) return known;
    const bytes = gunzipSync(Buffer.from(stored, 'base64'));
    const pin = LAYOUT_PINS[code];
    if (sha256Hex(bytes) !== pin.sha256) throw new LayoutNotPinned(code);
    const schema = compileOfficialSchema(pin.encoding === 'windows-1251' ? decodeCp1251(bytes) : bytes.toString('utf8'));
    compiled.set(code, schema);
    return schema;
}

export const tableDigest = (table: readonly TableField[]): string => sha256Hex(canonicalJson(table));

export function assertTableLayout(code: TableLayoutCode, table: readonly TableField[] = TABLES[code]): void {
    if (tableDigest(table) !== LAYOUT_PINS[code].tableSha256) throw new LayoutNotPinned(code);
}

/** What a finished file breaks in the published schema. Empty is not the authority's acceptance. */
export function checkOfficialXml(code: SchemaLayoutCode, text: string): readonly SchemaFinding[] {
    return checkAgainstSchema(openSchemaLayout(code), text);
}
