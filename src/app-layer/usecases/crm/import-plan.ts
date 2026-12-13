/**
 * Planning a CRM import (Inflect Business P03.3): what each row will do.
 * Called by mapping (the dry run) inside its transaction. Reads only; every
 * lookup is batched over the whole file, never one query per row.
 *
 * The order, for each row:
 *   1. a REJECT when the row cannot be read (a code says why), or repeats an
 *      earlier row of the same file;
 *   2. its ALIAS: the record this source row became in an earlier import
 *      from the same source. A replayed or split file lands here, with no new
 *      decision. An alias to a record the importer cannot see is a reject;
 *   3. an EXACT match: an account carrying the row's identifier VERIFIED, or a
 *      person with the row's address or number AND the same name key;
 *   4. a SUGGESTION, which waits for a person (NEEDS_REVIEW): an unverified
 *      identifier, the same address or number under another name (a shared
 *      mailbox is not a person), a name that looks alike (for a person, only
 *      when the row carries no address and no number), or another row of the
 *      file with the same contact point;
 *   5. otherwise a NEW record.
 *
 * A private record of somebody else is never matched, suggested or named:
 * every read here takes the visibility wheres the lists use.
 */
import type { CrmImportKind } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { scoreNames } from '@/lib/identity/reconcile/similarity';
import type { CrmImportMapping, CrmImportRejectCode } from '@/lib/crm/import-fields';
import { readImportRow, type CrmImportAccountValues, type CrmImportPersonValues } from '@/lib/crm/import-rows';
import { visiblePersonWhere, visibleRecordWhere } from './policy';
import { crmEmailHash, crmPhoneHash } from './records';

/** A row's plan, as stored on `CrmImportRow`. */
export interface CrmImportRowPlanned {
    status: 'REJECTED' | 'READY' | 'NEEDS_REVIEW';
    rowKey: string | null;
    plan: 'CREATE' | 'MATCH' | null;
    rejectReason: CrmImportRejectCode | null;
    matchBasis: string | null;
    targetAccountId: string | null;
    targetPersonId: string | null;
    linkAccountId: string | null;
    suggestedIds: string[];
    sameAsLine: number | null;
}

export interface CrmImportPlanInput {
    kind: CrmImportKind;
    sourceCode: string;
    headers: readonly string[];
    mapping: CrmImportMapping;
    defaultJurisdiction: string | null;
    rows: ReadonlyArray<{ lineNumber: number; cells: string[] }>;
}

export interface CrmImportPlan {
    rows: Map<number, CrmImportRowPlanned>;
    /** True when the name-similarity pool held more records than were read, so a suggestion may be missing. */
    similarityPoolTruncated: boolean;
}

/** Records read for name similarity, at most. One more is read to know when there are more. */
export const CRM_IMPORT_SIMILARITY_POOL = 5_000;
/** Candidates scored per row, at most. */
const CANDIDATES_PER_ROW = 300;
const SUGGEST_AT = 0.85;
const SUGGESTIONS_MAX = 5;
/** Values per `in` list. */
const IN_CHUNK = 1_000;

function chunks<T>(values: readonly T[], size = IN_CHUNK): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < values.length; i += size) out.push(values.slice(i, i + size));
    return out;
}

const ROMAN: Record<string, string> = {
    а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm',
    н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sht',
    ъ: 'a', ь: 'y', ю: 'yu', я: 'ya',
};

/** Blocking keys of a name key: the first two letters of each token, Cyrillic romanised. */
function blockKeys(key: string): string[] {
    const out = new Set<string>();
    for (const token of key.split(' ')) {
        const roman = Array.from(token).map((c) => ROMAN[c] ?? c).join('');
        if (roman.length >= 2) out.add(roman.slice(0, 2));
    }
    return [...out];
}

interface Named {
    id: string;
    name: string;
    nameKey: string;
}

class SimilarityIndex {
    private readonly byKey = new Map<string, Named[]>();
    constructor(records: readonly Named[]) {
        for (const r of records) {
            for (const k of blockKeys(r.nameKey)) {
                const list = this.byKey.get(k) ?? [];
                list.push(r);
                this.byKey.set(k, list);
            }
        }
    }
    suggest(name: string, nameKey: string, exclude: ReadonlySet<string>): string[] {
        const candidates = new Map<string, Named>();
        for (const k of blockKeys(nameKey)) {
            for (const r of this.byKey.get(k) ?? []) {
                if (candidates.size >= CANDIDATES_PER_ROW) break;
                if (!exclude.has(r.id)) candidates.set(r.id, r);
            }
        }
        return [...candidates.values()]
            .map((r) => ({ id: r.id, score: scoreNames(name, r.name).best }))
            .filter((x) => x.score >= SUGGEST_AT)
            .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
            .slice(0, SUGGESTIONS_MAX)
            .map((x) => x.id);
    }
}

function rejected(reason: CrmImportRejectCode, sameAsLine: number | null = null): CrmImportRowPlanned {
    return {
        status: 'REJECTED',
        rowKey: null,
        plan: null,
        rejectReason: reason,
        matchBasis: null,
        targetAccountId: null,
        targetPersonId: null,
        linkAccountId: null,
        suggestedIds: [],
        sameAsLine,
    };
}

function planned(rowKey: string, fields: Partial<CrmImportRowPlanned>): CrmImportRowPlanned {
    return {
        status: 'READY',
        rowKey,
        plan: 'CREATE',
        rejectReason: null,
        matchBasis: 'NEW',
        targetAccountId: null,
        targetPersonId: null,
        linkAccountId: null,
        suggestedIds: [],
        sameAsLine: null,
        ...fields,
    };
}

type Read<V> = { lineNumber: number; rowKey: string; values: V };

/** Aliases of this source for the given row keys: rowKey → record id. */
async function readAliases(
    db: PrismaTx,
    ctx: RequestContext,
    kind: CrmImportKind,
    sourceCode: string,
    rowKeys: readonly string[],
): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const part of chunks([...new Set(rowKeys)])) {
        const aliases = await db.crmImportAlias.findMany({ // guardrail-allow: n+1 — one read per thousand row keys, at most five for the largest file.
            where: { tenantId: ctx.tenantId, kind, sourceCode, rowKey: { in: part } },
            select: { rowKey: true, accountId: true, personId: true },
            take: part.length,
        });
        for (const a of aliases) out.set(a.rowKey, (a.accountId ?? a.personId) as string);
    }
    return out;
}

async function visibleAccountIds(db: PrismaTx, ctx: RequestContext, ids: readonly string[]): Promise<Set<string>> {
    const out = new Set<string>();
    for (const part of chunks([...new Set(ids)])) {
        const rows = await db.crmAccount.findMany({ // guardrail-allow: n+1 — one read per thousand ids.
            where: { tenantId: ctx.tenantId, id: { in: part }, ...visibleRecordWhere(ctx) },
            select: { id: true },
            take: part.length,
        });
        for (const r of rows) out.add(r.id);
    }
    return out;
}

async function visiblePersonIds(db: PrismaTx, ctx: RequestContext, ids: readonly string[]): Promise<Set<string>> {
    const out = new Set<string>();
    for (const part of chunks([...new Set(ids)])) {
        const rows = await db.crmPerson.findMany({ // guardrail-allow: n+1 — one read per thousand ids.
            where: { tenantId: ctx.tenantId, id: { in: part }, ...visiblePersonWhere(ctx) },
            select: { id: true },
            take: part.length,
        });
        for (const r of rows) out.add(r.id);
    }
    return out;
}

/** Identifier lookups for accounts: `KIND|JUR|VALUE` → the visible accounts carrying it, verified or not. */
async function readIdentifiers(
    db: PrismaTx,
    ctx: RequestContext,
    wanted: ReadonlyArray<{ kind: 'COMPANY_NUMBER' | 'VAT_NUMBER'; jurisdiction: string; value: string }>,
): Promise<Map<string, Array<{ accountId: string; verified: boolean }>>> {
    const out = new Map<string, Array<{ accountId: string; verified: boolean }>>();
    const values = [...new Set(wanted.map((w) => w.value))];
    for (const part of chunks(values)) {
        const rows = await db.crmIdentifier.findMany({ // guardrail-allow: n+1 — one read per thousand identifier values.
            where: { tenantId: ctx.tenantId, value: { in: part }, account: visibleRecordWhere(ctx) },
            select: { kind: true, jurisdiction: true, value: true, verified: true, accountId: true },
            orderBy: { id: 'asc' },
            take: part.length * 20,
        });
        for (const r of rows) {
            const key = `${r.kind}|${r.jurisdiction}|${r.value}`;
            const list = out.get(key) ?? [];
            list.push({ accountId: r.accountId, verified: r.verified });
            out.set(key, list);
        }
    }
    return out;
}

async function similarityPool(
    db: PrismaTx,
    ctx: RequestContext,
    kind: CrmImportKind,
): Promise<{ index: SimilarityIndex; truncated: boolean }> {
    const rows: Named[] =
        kind === 'ACCOUNTS'
            ? await db.crmAccount.findMany({
                  where: { tenantId: ctx.tenantId, ...visibleRecordWhere(ctx) },
                  select: { id: true, name: true, nameKey: true },
                  orderBy: { id: 'asc' },
                  take: CRM_IMPORT_SIMILARITY_POOL + 1,
              })
            : (
                  await db.crmPerson.findMany({
                      where: { tenantId: ctx.tenantId, ...visiblePersonWhere(ctx) },
                      select: { id: true, fullName: true, nameKey: true },
                      orderBy: { id: 'asc' },
                      take: CRM_IMPORT_SIMILARITY_POOL + 1,
                  })
              ).map((p) => ({ id: p.id, name: p.fullName, nameKey: p.nameKey }));
    const truncated = rows.length > CRM_IMPORT_SIMILARITY_POOL;
    return { index: new SimilarityIndex(truncated ? rows.slice(0, CRM_IMPORT_SIMILARITY_POOL) : rows), truncated };
}

async function planAccounts(
    db: PrismaTx,
    ctx: RequestContext,
    input: CrmImportPlanInput,
    reads: Array<Read<CrmImportAccountValues>>,
    out: Map<number, CrmImportRowPlanned>,
): Promise<boolean> {
    const aliases = await readAliases(db, ctx, 'ACCOUNTS', input.sourceCode, reads.map((r) => r.rowKey));
    const aliasVisible = await visibleAccountIds(db, ctx, [...aliases.values()]);
    const wanted = reads.flatMap((r) => {
        const j = r.values.jurisdiction;
        if (!j) return [];
        const w: Array<{ kind: 'COMPANY_NUMBER' | 'VAT_NUMBER'; jurisdiction: string; value: string }> = [];
        if (r.values.companyNumber) w.push({ kind: 'COMPANY_NUMBER', jurisdiction: j, value: r.values.companyNumber });
        if (r.values.vatNumber) w.push({ kind: 'VAT_NUMBER', jurisdiction: j, value: r.values.vatNumber });
        return w;
    });
    const identifiers = await readIdentifiers(db, ctx, wanted);
    const pool = await similarityPool(db, ctx, 'ACCOUNTS');

    for (const r of reads) {
        const aliased = aliases.get(r.rowKey);
        if (aliased) {
            out.set(
                r.lineNumber,
                aliasVisible.has(aliased)
                    ? planned(r.rowKey, { plan: 'MATCH', matchBasis: 'ALIAS', targetAccountId: aliased })
                    : rejected('MATCHES_HIDDEN_RECORD'),
            );
            continue;
        }
        const keys: string[] = [];
        if (r.values.jurisdiction && r.values.companyNumber) keys.push(`COMPANY_NUMBER|${r.values.jurisdiction}|${r.values.companyNumber}`);
        if (r.values.jurisdiction && r.values.vatNumber) keys.push(`VAT_NUMBER|${r.values.jurisdiction}|${r.values.vatNumber}`);
        const found = keys.flatMap((k) => identifiers.get(k) ?? []);
        const verified = [...new Set(found.filter((f) => f.verified).map((f) => f.accountId))];
        if (verified.length === 1) {
            out.set(r.lineNumber, planned(r.rowKey, { plan: 'MATCH', matchBasis: 'VERIFIED_IDENTIFIER', targetAccountId: verified[0] }));
            continue;
        }
        const byIdentifier = [...new Set(found.map((f) => f.accountId))].slice(0, SUGGESTIONS_MAX);
        if (byIdentifier.length > 0) {
            out.set(
                r.lineNumber,
                planned(r.rowKey, { status: 'NEEDS_REVIEW', plan: null, matchBasis: 'UNVERIFIED_IDENTIFIER', suggestedIds: byIdentifier }),
            );
            continue;
        }
        const similar = pool.index.suggest(r.values.name, r.values.nameKey, new Set());
        if (similar.length > 0) {
            out.set(r.lineNumber, planned(r.rowKey, { status: 'NEEDS_REVIEW', plan: null, matchBasis: 'NAME_SIMILARITY', suggestedIds: similar }));
            continue;
        }
        out.set(r.lineNumber, planned(r.rowKey, {}));
    }
    return pool.truncated;
}

async function planPeople(
    db: PrismaTx,
    ctx: RequestContext,
    input: CrmImportPlanInput,
    reads: Array<Read<CrmImportPersonValues> & { sameContactLine: number | null }>,
    out: Map<number, CrmImportRowPlanned>,
): Promise<boolean> {
    const aliases = await readAliases(db, ctx, 'PEOPLE', input.sourceCode, reads.map((r) => r.rowKey));
    const aliasVisible = await visiblePersonIds(db, ctx, [...aliases.values()]);

    // The account a person row names: by an earlier accounts import's alias
    // from the same source, or by a VERIFIED company number.
    const accountAliases = await readAliases(
        db,
        ctx,
        'ACCOUNTS',
        input.sourceCode,
        reads.flatMap((r) => (r.values.accountExternalId ? [`ext:${r.values.accountExternalId}`] : [])),
    );
    const identifiers = await readIdentifiers(
        db,
        ctx,
        reads.flatMap((r) =>
            r.values.companyNumber && r.values.jurisdiction
                ? [{ kind: 'COMPANY_NUMBER' as const, jurisdiction: r.values.jurisdiction, value: r.values.companyNumber }]
                : [],
        ),
    );
    const linkVisible = await visibleAccountIds(db, ctx, [
        ...accountAliases.values(),
        ...[...identifiers.values()].flat().map((i) => i.accountId),
    ]);

    // Visible people sharing an address or a number with any row.
    const hashes = reads.map((r) => ({ email: crmEmailHash(r.values.email), phone: crmPhoneHash(r.values.phone) }));
    const emailHashes = [...new Set(hashes.flatMap((h) => (h.email ? [h.email] : [])))];
    const phoneHashes = [...new Set(hashes.flatMap((h) => (h.phone ? [h.phone] : [])))];
    const byEmail = new Map<string, Array<{ id: string; nameKey: string }>>();
    const byPhone = new Map<string, Array<{ id: string; nameKey: string }>>();
    for (const [column, values, map] of [
        ['emailHash', emailHashes, byEmail],
        ['phoneHash', phoneHashes, byPhone],
    ] as const) {
        for (const part of chunks(values)) {
            const people = await db.crmPerson.findMany({ // guardrail-allow: n+1 — one read per thousand hashes, per channel.
                where: { tenantId: ctx.tenantId, [column]: { in: part }, ...visiblePersonWhere(ctx) },
                select: { id: true, nameKey: true, emailHash: true, phoneHash: true },
                orderBy: { id: 'asc' },
                take: part.length * 20,
            });
            for (const p of people) {
                const key = column === 'emailHash' ? p.emailHash : p.phoneHash;
                if (!key) continue;
                const list = map.get(key) ?? [];
                list.push({ id: p.id, nameKey: p.nameKey });
                map.set(key, list);
            }
        }
    }
    const needsSimilarity = reads.some((r) => !r.values.email && !r.values.phone);
    const pool = needsSimilarity ? await similarityPool(db, ctx, 'PEOPLE') : null;

    reads.forEach((r, i) => {
        // The account to link, when the row names one.
        let linkAccountId: string | null = null;
        if (r.values.accountExternalId) {
            const id = accountAliases.get(`ext:${r.values.accountExternalId}`);
            if (!id || !linkVisible.has(id)) {
                out.set(r.lineNumber, rejected('ACCOUNT_NOT_FOUND'));
                return;
            }
            linkAccountId = id;
        } else if (r.values.companyNumber && r.values.jurisdiction) {
            const verified = [
                ...new Set(
                    (identifiers.get(`COMPANY_NUMBER|${r.values.jurisdiction}|${r.values.companyNumber}`) ?? [])
                        .filter((x) => x.verified && linkVisible.has(x.accountId))
                        .map((x) => x.accountId),
                ),
            ];
            if (verified.length !== 1) {
                out.set(r.lineNumber, rejected('ACCOUNT_NOT_FOUND'));
                return;
            }
            linkAccountId = verified[0];
        }

        const aliased = aliases.get(r.rowKey);
        if (aliased) {
            out.set(
                r.lineNumber,
                aliasVisible.has(aliased)
                    ? planned(r.rowKey, { plan: 'MATCH', matchBasis: 'ALIAS', targetPersonId: aliased, linkAccountId })
                    : rejected('MATCHES_HIDDEN_RECORD'),
            );
            return;
        }

        const h = hashes[i];
        const sameContact = new Map<string, string>();
        for (const p of [...(h.email ? byEmail.get(h.email) ?? [] : []), ...(h.phone ? byPhone.get(h.phone) ?? [] : [])]) {
            sameContact.set(p.id, p.nameKey);
        }
        const exact = [...sameContact].filter(([, key]) => key === r.values.nameKey).map(([id]) => id);
        if (exact.length === 1) {
            out.set(r.lineNumber, planned(r.rowKey, { plan: 'MATCH', matchBasis: 'CONTACT_AND_NAME', targetPersonId: exact[0], linkAccountId }));
            return;
        }
        if (sameContact.size > 0) {
            out.set(
                r.lineNumber,
                planned(r.rowKey, {
                    status: 'NEEDS_REVIEW',
                    plan: null,
                    matchBasis: 'SAME_CONTACT',
                    suggestedIds: [...sameContact.keys()].slice(0, SUGGESTIONS_MAX),
                    linkAccountId,
                    sameAsLine: r.sameContactLine,
                }),
            );
            return;
        }
        if (pool && !r.values.email && !r.values.phone) {
            const similar = pool.index.suggest(r.values.fullName, r.values.nameKey, new Set());
            if (similar.length > 0) {
                out.set(
                    r.lineNumber,
                    planned(r.rowKey, { status: 'NEEDS_REVIEW', plan: null, matchBasis: 'NAME_SIMILARITY', suggestedIds: similar, linkAccountId }),
                );
                return;
            }
        }
        if (r.sameContactLine !== null) {
            out.set(
                r.lineNumber,
                planned(r.rowKey, { status: 'NEEDS_REVIEW', plan: null, matchBasis: 'SAME_IN_FILE', sameAsLine: r.sameContactLine, linkAccountId }),
            );
            return;
        }
        out.set(r.lineNumber, planned(r.rowKey, { linkAccountId }));
    });
    return pool?.truncated ?? false;
}

/** Plan every row of a mapped file. */
export async function planCrmImport(db: PrismaTx, ctx: RequestContext, input: CrmImportPlanInput): Promise<CrmImportPlan> {
    const out = new Map<number, CrmImportRowPlanned>();
    const seenKeys = new Map<string, number>();
    const seenIdentity = new Map<string, number>();
    const seenContact = new Map<string, { line: number; nameKey: string }>();
    const accounts: Array<Read<CrmImportAccountValues>> = [];
    const people: Array<Read<CrmImportPersonValues> & { sameContactLine: number | null }> = [];

    for (const row of input.rows) {
        const read = readImportRow(input.kind, input.mapping, row.cells, input.headers.length, input.defaultJurisdiction);
        if (!read.ok) {
            out.set(row.lineNumber, rejected(read.reason));
            continue;
        }
        const firstWithKey = seenKeys.get(read.rowKey);
        if (firstWithKey !== undefined) {
            out.set(row.lineNumber, rejected('DUPLICATE_IN_FILE', firstWithKey));
            continue;
        }
        seenKeys.set(read.rowKey, row.lineNumber);

        if (read.kind === 'ACCOUNTS') {
            const v = read.values;
            const identity = v.jurisdiction && v.companyNumber ? `COMPANY_NUMBER|${v.jurisdiction}|${v.companyNumber}` : null;
            const earlier = identity ? seenIdentity.get(identity) : undefined;
            if (earlier !== undefined) {
                out.set(row.lineNumber, rejected('DUPLICATE_IN_FILE', earlier));
                continue;
            }
            if (identity) seenIdentity.set(identity, row.lineNumber);
            accounts.push({ lineNumber: row.lineNumber, rowKey: read.rowKey, values: v });
        } else {
            const v = read.values;
            const points = [v.email ? `e:${v.email}` : null, v.phone ? `p:${crmPhoneHash(v.phone)}` : null].filter(
                (p): p is string => p !== null,
            );
            let sameContactLine: number | null = null;
            let duplicate: number | null = null;
            for (const p of points) {
                const earlier = seenContact.get(p);
                if (!earlier) continue;
                if (earlier.nameKey === v.nameKey) duplicate = earlier.line;
                else sameContactLine ??= earlier.line;
            }
            if (duplicate !== null) {
                out.set(row.lineNumber, rejected('DUPLICATE_IN_FILE', duplicate));
                continue;
            }
            for (const p of points) if (!seenContact.has(p)) seenContact.set(p, { line: row.lineNumber, nameKey: v.nameKey });
            people.push({ lineNumber: row.lineNumber, rowKey: read.rowKey, values: v, sameContactLine });
        }
    }

    const truncated =
        input.kind === 'ACCOUNTS' ? await planAccounts(db, ctx, input, accounts, out) : await planPeople(db, ctx, input, people, out);
    return { rows: out, similarityPoolTruncated: truncated };
}
