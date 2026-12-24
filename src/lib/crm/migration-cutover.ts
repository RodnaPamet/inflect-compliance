/**
 * CRM cutover rehearsal (Inflect Business P13.1b): turning what one CRM's
 * migration export (`inflect-crm-migration/1`) holds into the CSV files CRM's
 * own import takes, and reconciling what the import made against what was
 * exported. Pure: no database, no server import.
 *
 * The import is the ONE way records enter a CRM workspace in bulk, so a
 * cutover goes through it, with its plan, its row decisions, its journal and
 * its reversal, never around it. Each record keeps its source id as its
 * external id (`ext:<id>` alias), so a re-run matches rather than duplicates,
 * and a reconciliation can name each record that did not arrive.
 *
 * What the CSV import cannot carry is said, never dropped: a person linked to
 * more than one account keeps the first link (by account id) and the others
 * are listed in `unmigratedLinks`; the import writes team records, so a
 * private record is listed in `excludedPrivate` and left for its owner to
 * move. Deals, leads, quotes,
 * timelines and documents are reconciled by count and total only; their
 * cutover is a later contract's.
 */
import { toCsv } from '@/lib/csv/format-csv';

type Row = Record<string, unknown>;

export interface CrmCutoverFiles {
    accounts: { csv: string; rows: number };
    people: { csv: string; rows: number };
    /** Account-person links the import cannot carry (a person's second account and beyond). */
    unmigratedLinks: { personId: string; accountId: string }[];
    /** Private records, left for their owner. */
    excludedPrivate: { kind: 'accounts' | 'people'; id: string }[];
}

export const CRM_CUTOVER_ACCOUNT_HEADER = ['externalId', 'name', 'companyNumber', 'jurisdiction', 'status'] as const;
export const CRM_CUTOVER_PERSON_HEADER = ['externalId', 'fullName', 'email', 'phone', 'accountExternalId'] as const;

function text(v: unknown): string {
    return typeof v === 'string' ? v : '';
}

function companyNumberOf(row: Row): { value: string; jurisdiction: string } {
    const ids = Array.isArray(row.identifiers) ? (row.identifiers as Row[]) : [];
    const found = ids.find((i) => i.kind === 'COMPANY_NUMBER');
    return found ? { value: text(found.value), jurisdiction: text(found.jurisdiction) } : { value: '', jurisdiction: '' };
}

export function crmCutoverFiles(exported: {
    accounts: readonly Row[];
    people: readonly Row[];
    'account-people': readonly Row[];
}): CrmCutoverFiles {
    const excludedPrivate: CrmCutoverFiles['excludedPrivate'] = [];
    const accounts = exported.accounts.filter((a) => {
        if (a.visibility === 'PRIVATE') excludedPrivate.push({ kind: 'accounts', id: text(a.id) });
        return a.visibility !== 'PRIVATE';
    });
    const people = exported.people.filter((p) => {
        if (p.visibility === 'PRIVATE') excludedPrivate.push({ kind: 'people', id: text(p.id) });
        return p.visibility !== 'PRIVATE';
    });
    const migratingAccounts = new Set(accounts.map((a) => text(a.id)));

    const linksByPerson = new Map<string, string[]>();
    for (const link of exported['account-people']) {
        const personId = text(link.personId);
        const accountId = text(link.accountId);
        const list = linksByPerson.get(personId) ?? [];
        list.push(accountId);
        linksByPerson.set(personId, list);
    }
    const unmigratedLinks: CrmCutoverFiles['unmigratedLinks'] = [];
    const personRows = people.map((p) => {
        const id = text(p.id);
        const links = (linksByPerson.get(id) ?? []).filter((a) => migratingAccounts.has(a)).sort();
        for (const extra of links.slice(1)) unmigratedLinks.push({ personId: id, accountId: extra });
        return [id, text(p.fullName), text(p.emailAddress), text(p.phoneNumber), links[0] ?? ''];
    });
    const accountRows = accounts.map((a) => {
        const number = companyNumberOf(a);
        return [text(a.id), text(a.name), number.value, number.jurisdiction, text(a.status)];
    });
    return {
        accounts: { csv: toCsv([[...CRM_CUTOVER_ACCOUNT_HEADER], ...accountRows]) + '\n', rows: accountRows.length },
        people: { csv: toCsv([[...CRM_CUTOVER_PERSON_HEADER], ...personRows]) + '\n', rows: personRows.length },
        unmigratedLinks,
        excludedPrivate,
    };
}

export interface CrmCutoverReconciliation {
    /** Source ids the target holds no record for, per kind. */
    missing: { accounts: string[]; people: string[] };
    /** Target records an import made that name no source record. */
    unexpected: { accounts: string[]; people: string[] };
    /** Account-person links in the source the target does not hold (beyond `unmigratedLinks`). */
    missingLinks: { personId: string; accountId: string }[];
    complete: boolean;
}

/**
 * What arrived, by external id. `targetAliases` maps a source id to the target
 * record the import made or matched; `targetLinks` are the target's links,
 * named by SOURCE ids. Complete only when nothing is missing or unexpected AND
 * the source held something: zero is never complete.
 */
export function reconcileCrmCutover(input: {
    files: CrmCutoverFiles;
    sourceAccounts: readonly string[];
    sourcePeople: readonly string[];
    sourceLinks: readonly { personId: string; accountId: string }[];
    targetAliases: { accounts: ReadonlyMap<string, string>; people: ReadonlyMap<string, string> };
    targetLinks: readonly { personId: string; accountId: string }[];
}): CrmCutoverReconciliation {
    const excluded = new Set(input.files.excludedPrivate.map((e) => `${e.kind}:${e.id}`));
    const wantAccounts = input.sourceAccounts.filter((id) => !excluded.has(`accounts:${id}`));
    const wantPeople = input.sourcePeople.filter((id) => !excluded.has(`people:${id}`));
    const missing = {
        accounts: wantAccounts.filter((id) => !input.targetAliases.accounts.has(id)).sort(),
        people: wantPeople.filter((id) => !input.targetAliases.people.has(id)).sort(),
    };
    const unexpected = {
        accounts: [...input.targetAliases.accounts.keys()].filter((id) => !wantAccounts.includes(id)).sort(),
        people: [...input.targetAliases.people.keys()].filter((id) => !wantPeople.includes(id)).sort(),
    };
    const key = (l: { personId: string; accountId: string }) => `${l.personId}>${l.accountId}`;
    const have = new Set(input.targetLinks.map(key));
    const known = new Set(input.files.unmigratedLinks.map(key));
    const missingLinks = input.sourceLinks
        .filter((l) => !excluded.has(`people:${l.personId}`) && !excluded.has(`accounts:${l.accountId}`))
        .filter((l) => !have.has(key(l)) && !known.has(key(l)));
    const nothing = wantAccounts.length + wantPeople.length === 0;
    const complete = !nothing
        && missing.accounts.length === 0 && missing.people.length === 0
        && unexpected.accounts.length === 0 && unexpected.people.length === 0
        && missingLinks.length === 0;
    return { missing, unexpected, missingLinks, complete };
}
