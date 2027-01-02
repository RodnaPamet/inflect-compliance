/**
 * Read what one part of the product holds about one person, as its manifest
 * says (F4 step 3). Each module's exporter calls this over its own models, in
 * a transaction of the workspace the request was recorded in, so the rows
 * read are the workspace's and no other's (the row policies see to it; every
 * tenant-scoped read names the workspace as well).
 *
 * For each model of the manifest and each of its person columns that can name
 * this kind of person:
 *
 *   SUBJECT  the rows are read with their own fields, less the fields that hold
 *            a secret or key material (`isSecretField`);
 *   NAMED    only what says the person is named: the record's id, the column
 *            (their role in it) and its dates;
 *   KEY      searched with the keyed hashes the caller passes
 *            (`keyValues`: a CRM contact's address and number); the rows
 *            found come with their own fields, as a SUBJECT's do. With no
 *            values it is reported as not read.
 *   leftOut  not read, and reported with its reason.
 *
 * A model with no `tenantId` is held across workspaces and is not this
 * workspace's to release: it is reported, not read, unless the caller names it
 * in `crossWorkspaceModels` (the person's own account row).
 *
 * Every read asks for one row past `rowCap` and reports a cut as `truncated`,
 * never as the whole. Nothing here writes, logs a value or names a person in
 * an error.
 *
 * @module lib/dsar-person-export/collect
 */
import { Prisma } from '@prisma/client';
import { modelDelegate } from '@/lib/db/model-delegate';
import { STAMP_COLUMN, type PersonColumnUse, type PersonExportManifest } from './manifest-types';

/** The kind of person a column names, as its name or its foreign key says. */
export type PersonKind = 'ACCOUNT' | 'EMPLOYEE' | 'CRM_CONTACT';

/** The person to read, by their id in each kind the request found them as. */
export type PersonIds = Readonly<Partial<Record<PersonKind, string>>>;

export interface CollectedTable {
    model: string;
    column: string;
    use: 'SUBJECT' | 'NAMED' | 'KEY';
    rows: Readonly<Record<string, unknown>>[];
    /** More rows exist than were read: this table is not whole. */
    truncated: boolean;
}

export interface NotRead {
    model: string;
    column: string;
    reason: 'LEFT_OUT' | 'KEY' | 'HELD_ACROSS_WORKSPACES' | 'NO_SUCH_MODEL';
    /** A `leftOut` entry's own reason. */
    note?: string;
}

export interface CollectedSection {
    tables: CollectedTable[];
    notRead: NotRead[];
}

export interface CollectOptions {
    tenantId: string;
    /** Keyed hashes a KEY column is searched with; none leaves KEY columns unread. */
    keyValues?: readonly string[];
    /** Models with no `tenantId` that may be read all the same. */
    crossWorkspaceModels?: readonly string[];
    rowCap?: number;
}

export const PERSON_EXPORT_ROW_CAP = 1000;

const SECRET_FIELD = /(password|secret|token|apikey|privatekey|seed|dek|wrap|hash|signature|nonce|challenge|credential|salt|cipher|encrypted)/i;

/** Whether a field holds a secret or key material, and so is never exported. */
export function isSecretField(name: string): boolean {
    return SECRET_FIELD.test(name);
}

const PERSON_MODELS: Readonly<Record<string, PersonKind>> = { User: 'ACCOUNT', Employee: 'EMPLOYEE', CrmPerson: 'CRM_CONTACT' };

type Field = (typeof Prisma.dmmf.datamodel.models)[number]['fields'][number];

const MODELS: ReadonlyMap<string, readonly Field[]> = new Map(
    Prisma.dmmf.datamodel.models.map((m) => [m.name, m.fields] as const),
);

/** Which kind of person a column names: its foreign key's model, else its name. */
export function kindOfColumn(fields: readonly Field[], column: string): PersonKind | null {
    for (const f of fields) {
        if (f.kind === 'object' && (f.relationFromFields ?? []).includes(column) && PERSON_MODELS[f.type]) return PERSON_MODELS[f.type];
    }
    if (/(?:^user|User)Id$/.test(column) || /By(?:User)?Id$/.test(column)) return 'ACCOUNT';
    if (/(?:^employee|Employee)Id$/.test(column)) return 'EMPLOYEE';
    if (/(?:^person|Person)Id$/.test(column)) return 'CRM_CONTACT';
    return null;
}

/** Every person column of a model with its use: the manifest's, or NAMED for a stamp it leaves out. */
function columnsOf(fields: readonly Field[], entry: Readonly<Record<string, PersonColumnUse>>): [string, PersonColumnUse][] {
    const out = new Map<string, PersonColumnUse>(Object.entries(entry));
    for (const f of fields) {
        if (f.kind === 'scalar' && f.type === 'String' && STAMP_COLUMN.test(f.name) && !out.has(f.name) && kindOfColumn(fields, f.name)) {
            out.set(f.name, 'NAMED');
        }
    }
    return [...out.entries()];
}

interface ReadDelegate {
    findMany(args: object): Promise<Record<string, unknown>[]>;
}

const DATE_FIELDS = ['createdAt', 'updatedAt'];

export async function collectPersonSection(
    db: object,
    manifest: PersonExportManifest,
    person: PersonIds,
    options: CollectOptions,
): Promise<CollectedSection> {
    const cap = options.rowCap ?? PERSON_EXPORT_ROW_CAP;
    const crossWorkspace = new Set(options.crossWorkspaceModels ?? []);
    const tables: CollectedTable[] = [];
    const notRead: NotRead[] = [];
    for (const model of Object.keys(manifest).sort()) {
        const fields = MODELS.get(model);
        const delegate = fields ? modelDelegate<ReadDelegate>(db, model) : undefined;
        const columns = fields ? columnsOf(fields, manifest[model]) : Object.entries(manifest[model]);
        if (!fields || !delegate) {
            for (const [column] of columns) notRead.push({ model, column, reason: 'NO_SUCH_MODEL' });
            continue;
        }
        const scalars = fields.filter((f) => f.kind === 'scalar' || f.kind === 'enum');
        const tenantScoped = scalars.some((f) => f.name === 'tenantId');
        const readable = tenantScoped || crossWorkspace.has(model);
        // A model with no id (a join row) is read unordered; its cut is still reported.
        const hasId = scalars.some((f) => f.name === 'id');
        const read = async (column: string, id: string | { in: string[] }, shown: readonly string[]) => {
            const select = Object.fromEntries(shown.map((n) => [n, true]));
            const rows = await delegate.findMany({
                where: { [column]: id, ...(tenantScoped ? { tenantId: options.tenantId } : {}) },
                select,
                ...(hasId ? { orderBy: { id: 'asc' } } : {}),
                take: cap + 1,
            });
            return { rows: rows.slice(0, cap), truncated: rows.length > cap };
        };
        const subjectFields = scalars.map((f) => f.name).filter((n) => !isSecretField(n));
        // The person's own record: their account, their employee record, their contact.
        const ownKind = PERSON_MODELS[model];
        const ownId = ownKind ? person[ownKind] : undefined;
        if (ownId && hasId) {
            if (readable) tables.push({ model, column: 'id', use: 'SUBJECT', ...(await read('id', ownId, subjectFields)) });
            else notRead.push({ model, column: 'id', reason: 'HELD_ACROSS_WORKSPACES' });
        }
        for (const [column, use] of columns.sort(([a], [b]) => a.localeCompare(b))) {
            if (typeof use === 'object') {
                notRead.push({ model, column, reason: 'LEFT_OUT', note: use.leftOut });
                continue;
            }
            if (use === 'KEY') {
                const values = [...new Set(options.keyValues ?? [])];
                if (values.length === 0 || !readable) notRead.push({ model, column, reason: readable ? 'KEY' : 'HELD_ACROSS_WORKSPACES' });
                else tables.push({ model, column, use, ...(await read(column, { in: values }, subjectFields)) });
                continue;
            }
            const kind = kindOfColumn(fields, column);
            const id = kind ? person[kind] : undefined;
            if (!id) continue;
            if (!readable) {
                notRead.push({ model, column, reason: 'HELD_ACROSS_WORKSPACES' });
                continue;
            }
            const shown = use === 'SUBJECT'
                ? subjectFields
                : ['id', ...DATE_FIELDS, column].filter((n) => scalars.some((f) => f.name === n));
            tables.push({ model, column, use, ...(await read(column, id, shown)) });
        }
    }
    return { tables, notRead };
}
