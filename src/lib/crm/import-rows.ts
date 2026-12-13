/**
 * One CRM import row, read through its mapping (Inflect Business P03.3):
 * normalised values and a stable row key, or one reject code. Pure apart from
 * the SHA-256 of the row key. Server-only (node:crypto).
 *
 * - The ROW KEY is how a source row is known again: `ext:<id>` when the file
 *   carries an external id, otherwise `sha:` and a hash of the row's
 *   normalised identity (its name key, contact points and identifiers). The
 *   same row in a replayed or split file has the same key, so its alias
 *   finds the record the first import made or matched, with no new decision.
 *   Two spellings of one name are two keys: whether they are one person is a
 *   person's decision, recorded once.
 * - Nothing here decides a match; this only reads the row.
 */
import { createHash } from 'node:crypto';
import { CRM_IMPORT_LIMITS } from './import-file';
import type { CrmImportKindValue, CrmImportMapping, CrmImportRejectCode, CrmImportField } from './import-fields';
import { companyIdentifierValue, emailForLookup, jurisdictionCode, nameKey, phoneForLookup } from './normalize';

/** CRM's longest name (`CRM_NAME_MAX` in the record usecases). */
const NAME_MAX = 300;
/** The longest external id or role kept. */
const EXTERNAL_ID_MAX = 100;
const ROLE_MAX = 200;
const IDENTIFIER_MAX = 40;

export type CrmAccountStatusValue = 'PROSPECT' | 'CUSTOMER' | 'INACTIVE';

const STATUS_WORDS: Record<string, CrmAccountStatusValue> = {
    prospect: 'PROSPECT',
    lead: 'PROSPECT',
    потенциален: 'PROSPECT',
    'потенциален клиент': 'PROSPECT',
    customer: 'CUSTOMER',
    client: 'CUSTOMER',
    active: 'CUSTOMER',
    клиент: 'CUSTOMER',
    активен: 'CUSTOMER',
    inactive: 'INACTIVE',
    former: 'INACTIVE',
    неактивен: 'INACTIVE',
    бивш: 'INACTIVE',
};

const YES = new Set(['yes', 'y', 'true', '1', 'x', 'да', 'opted out', 'unsubscribed', 'отписан']);
const NO = new Set(['', 'no', 'n', 'false', '0', 'не']);

export interface CrmImportAccountValues {
    externalId: string | null;
    name: string;
    nameKey: string;
    jurisdiction: string | null;
    companyNumber: string | null;
    vatNumber: string | null;
    status: CrmAccountStatusValue | null;
}

export interface CrmImportPersonValues {
    externalId: string | null;
    fullName: string;
    nameKey: string;
    /** Normalised (lower case); hashed by the usecase, never matched by value. */
    email: string | null;
    /** As typed, trimmed; hashed by the usecase. */
    phone: string | null;
    role: string | null;
    accountExternalId: string | null;
    jurisdiction: string | null;
    companyNumber: string | null;
    optOut: boolean;
}

export type CrmImportRowValues =
    | { kind: 'ACCOUNTS'; values: CrmImportAccountValues }
    | { kind: 'PEOPLE'; values: CrmImportPersonValues };

export type CrmImportRowRead =
    | ({ ok: true; rowKey: string } & CrmImportRowValues)
    | { ok: false; reason: CrmImportRejectCode };

function cellOf(cells: readonly string[], mapping: CrmImportMapping, field: CrmImportField): string {
    const index = mapping[field];
    return index === undefined ? '' : (cells[index] ?? '').trim();
}

function oneLine(value: string): string {
    return value.replace(/\s+/g, ' ').trim();
}

function rowKeyOf(externalId: string | null, identity: readonly (string | null)[]): string {
    if (externalId) return `ext:${externalId}`;
    return `sha:${createHash('sha256').update(JSON.stringify(identity), 'utf8').digest('hex')}`;
}

/** Read one row. `headerWidth` is the header's cell count. */
export function readImportRow(
    kind: CrmImportKindValue,
    mapping: CrmImportMapping,
    cells: readonly string[],
    headerWidth: number,
    defaultJurisdiction: string | null,
): CrmImportRowRead {
    if (cells.slice(headerWidth).some((c) => c.trim().length > 0)) return { ok: false, reason: 'TOO_MANY_CELLS' };
    if (cells.some((c) => c.length > CRM_IMPORT_LIMITS.maxCellChars)) return { ok: false, reason: 'CELL_TOO_LONG' };

    const externalId = oneLine(cellOf(cells, mapping, 'externalId')) || null;
    if (externalId && externalId.length > EXTERNAL_ID_MAX) return { ok: false, reason: 'EXTERNAL_ID_TOO_LONG' };

    const rawJurisdiction = cellOf(cells, mapping, 'jurisdiction');
    const jurisdiction = rawJurisdiction ? jurisdictionCode(rawJurisdiction) : defaultJurisdiction;
    if (rawJurisdiction && !jurisdiction) return { ok: false, reason: 'JURISDICTION_INVALID' };

    const identifier = (raw: string): { value: string | null } | CrmImportRejectCode => {
        if (!raw) return { value: null };
        if (!jurisdiction) return 'IDENTIFIER_WITHOUT_JURISDICTION';
        const value = companyIdentifierValue(jurisdiction, raw);
        if (!value || value.length > IDENTIFIER_MAX) return 'IDENTIFIER_INVALID';
        return { value };
    };

    const nameField = kind === 'ACCOUNTS' ? 'name' : 'fullName';
    const name = oneLine(cellOf(cells, mapping, nameField));
    if (!name) return { ok: false, reason: 'NAME_MISSING' };
    if (name.length > NAME_MAX) return { ok: false, reason: 'NAME_TOO_LONG' };
    const key = nameKey(name);

    const company = identifier(cellOf(cells, mapping, 'companyNumber'));
    if (typeof company === 'string') return { ok: false, reason: company };

    if (kind === 'ACCOUNTS') {
        const vat = identifier(cellOf(cells, mapping, 'vatNumber'));
        if (typeof vat === 'string') return { ok: false, reason: vat };
        const rawStatus = nameKey(cellOf(cells, mapping, 'status'));
        const status = rawStatus ? STATUS_WORDS[rawStatus] ?? null : null;
        if (rawStatus && !status) return { ok: false, reason: 'STATUS_UNKNOWN' };
        return {
            ok: true,
            kind,
            rowKey: rowKeyOf(externalId, ['ACCOUNTS', key, jurisdiction, company.value, vat.value]),
            values: { externalId, name, nameKey: key, jurisdiction, companyNumber: company.value, vatNumber: vat.value, status },
        };
    }

    const rawEmail = cellOf(cells, mapping, 'email');
    const email = rawEmail ? emailForLookup(rawEmail) : null;
    if (rawEmail && !email) return { ok: false, reason: 'EMAIL_INVALID' };
    const rawPhone = cellOf(cells, mapping, 'phone');
    const phoneKey = rawPhone ? phoneForLookup(rawPhone) : null;
    if (rawPhone && !phoneKey) return { ok: false, reason: 'PHONE_INVALID' };

    const rawOptOut = nameKey(cellOf(cells, mapping, 'optOut'));
    let optOut: boolean;
    if (YES.has(rawOptOut)) optOut = true;
    else if (NO.has(rawOptOut)) optOut = false;
    else return { ok: false, reason: 'OPT_OUT_UNREADABLE' };
    if (optOut && !email && !phoneKey) return { ok: false, reason: 'OPT_OUT_WITHOUT_CONTACT' };

    const role = oneLine(cellOf(cells, mapping, 'role')).slice(0, ROLE_MAX) || null;
    const accountExternalId = oneLine(cellOf(cells, mapping, 'accountExternalId')) || null;
    if (accountExternalId && accountExternalId.length > EXTERNAL_ID_MAX) return { ok: false, reason: 'EXTERNAL_ID_TOO_LONG' };

    return {
        ok: true,
        kind,
        rowKey: rowKeyOf(externalId, ['PEOPLE', key, email, phoneKey]),
        values: {
            externalId,
            fullName: name,
            nameKey: key,
            email,
            phone: rawPhone || null,
            role,
            accountExternalId,
            jurisdiction,
            companyNumber: company.value,
            optOut,
        },
    };
}
