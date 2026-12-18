/**
 * Committing and reversing a CRM import (Inflect Business P03.3).
 *
 * COMMIT works in chunks, each its own transaction, and a call stops after a
 * bounded number of rows; calling again carries on where it stopped. It is
 * safe to repeat: a committed row is never committed again (trigger
 * `crm_import_row_guard`), so the import's key is the commit's idempotency
 * key. Each chunk takes the import's lock and the SOURCE's lock, so two
 * imports from one source never record the same source row twice.
 *
 * Every write is journalled (`CrmImportJournalEntry`) in the transaction that
 * makes it: what was created, linked, identified, aliased and withdrawn.
 *
 * REVERSE pauses the import first, then works through the journal, newest
 * first, in two phases:
 *   1. links, identifiers and aliases the import added. Each is removed,
 *      unless it belongs to a record the import created that has CHANGED
 *      since (then it is kept with that record); an identifier verified
 *      since is kept. A withdrawal is never undone (KEPT_SUPPRESSION): the
 *      person said no, whatever the file was.
 *   2. the records the import created. Each is removed only while it is
 *      UNCHANGED: its version is the one it was created at, and nothing but
 *      this import touched it (no other link, identifier, alias, timeline
 *      entry or converted lead). A record changed since is kept and listed
 *      for review (KEPT_CHANGED).
 * A reversal is resumable the same way, and ends with the import REVERSED.
 */
import type { CrmImportEffect, CrmImportReversal, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { ConflictError } from '@/lib/errors/types';
import { readImportRow, type CrmImportAccountValues, type CrmImportPersonValues } from '@/lib/crm/import-rows';
import type { CrmImportRejectCode } from '@/lib/crm/import-fields';
import { CRM_EVERY_PURPOSE } from '@/lib/crm/consent';
import { nameKey } from '@/lib/crm/normalize';
import { assertCrm, visiblePersonWhere, visibleRecordWhere } from './policy';
import { appendTimeline, crmEmail, crmName, crmPhone, lockCrmContactPointInTx, staleVersion } from './records';
import { appendOptOutPushInTx } from './marketing-optout-push';
import {
    batchSelect,
    batchShape,
    cellsOf,
    CRM_IMPORT_TX,
    getCrmImport,
    lockBatch,
    readBatch,
    type CrmImportBatchRow,
    type CrmImportView,
} from './imports';

/** Rows per transaction. */
const COMMIT_CHUNK = 25;
/** Rows one call commits, by default and at most. */
const COMMIT_CALL_DEFAULT = 200;
const COMMIT_CALL_MAX = 500;
/** A call starts no new chunk after this long. */
const CALL_BUDGET_MS = 20_000;
/** Journal entries per reversal transaction. */
const REVERSE_CHUNK = 100;
const REVERSE_CALL_MAX = 2_000;

async function lockSource(db: PrismaTx, ctx: RequestContext, batch: CrmImportBatchRow): Promise<void> {
    await db.$executeRawUnsafe(
        'SELECT pg_advisory_xact_lock(hashtext($1))',
        `crm-import-source:${ctx.tenantId}:${batch.kind}:${batch.sourceCode}`,
    );
}

type ImportRowRecord = {
    id: string;
    lineNumber: number;
    stagedCells: string;
    rowKey: string | null;
    plan: 'CREATE' | 'MATCH' | null;
    matchBasis: string | null;
    targetAccountId: string | null;
    targetPersonId: string | null;
    linkAccountId: string | null;
    sameAsLine: number | null;
};

type RowOutcome = 'CREATED' | 'MATCHED' | 'REJECTED' | 'WAITING';
type RowResult = { outcome: RowOutcome; recordId?: string };

interface JournalWrite {
    effect: CrmImportEffect;
    accountId?: string | null;
    personId?: string | null;
    accountPersonId?: string | null;
    identifierId?: string | null;
    aliasId?: string | null;
    consentEventId?: string | null;
    recordVersion?: number | null;
}

async function journal(db: PrismaTx, ctx: RequestContext, batchId: string, rowId: string, entry: JournalWrite): Promise<void> {
    await db.crmImportJournalEntry.create({
        data: {
            tenantId: ctx.tenantId,
            batchId,
            rowId,
            effect: entry.effect,
            accountId: entry.accountId ?? null,
            personId: entry.personId ?? null,
            accountPersonId: entry.accountPersonId ?? null,
            identifierId: entry.identifierId ?? null,
            aliasId: entry.aliasId ?? null,
            consentEventId: entry.consentEventId ?? null,
            recordVersion: entry.recordVersion ?? null,
        },
        select: { id: true },
    });
}

async function rejectRow(db: PrismaTx, ctx: RequestContext, row: ImportRowRecord, reason: CrmImportRejectCode): Promise<RowResult> {
    await db.crmImportRow.updateMany({
        where: { id: row.id, tenantId: ctx.tenantId, status: 'READY' },
        data: { status: 'REJECTED', rejectReason: reason },
    });
    return { outcome: 'REJECTED' };
}

async function markCommitted(
    db: PrismaTx,
    ctx: RequestContext,
    row: ImportRowRecord,
    plan: 'CREATE' | 'MATCH',
    target: { accountId?: string | null; personId?: string | null },
): Promise<void> {
    await db.crmImportRow.updateMany({
        where: { id: row.id, tenantId: ctx.tenantId, status: 'READY' },
        data: {
            status: 'COMMITTED',
            committedAt: new Date(),
            plan,
            targetAccountId: target.accountId ?? null,
            targetPersonId: target.personId ?? null,
        },
    });
}

/** Why a record the row should attach to cannot be used: hidden from the importer, or gone. */
async function missingTargetReason(
    db: PrismaTx,
    ctx: RequestContext,
    kind: 'ACCOUNT' | 'PERSON',
    id: string,
): Promise<CrmImportRejectCode> {
    const exists =
        kind === 'ACCOUNT'
            ? await db.crmAccount.findFirst({ where: { id, tenantId: ctx.tenantId }, select: { id: true } })
            : await db.crmPerson.findFirst({ where: { id, tenantId: ctx.tenantId }, select: { id: true } });
    return exists ? 'MATCHES_HIDDEN_RECORD' : 'MATCH_TARGET_GONE';
}

/**
 * The record the row attaches to, or null to create one, or 'WAIT' when the
 * row names another row that is not committed yet.
 */
async function resolveTarget(
    db: PrismaTx,
    ctx: RequestContext,
    batch: CrmImportBatchRow,
    row: ImportRowRecord,
    aliasTarget: string | null,
): Promise<string | null | 'WAIT' | { reject: CrmImportRejectCode }> {
    const people = batch.kind === 'PEOPLE';
    if (row.plan === 'MATCH') return people ? row.targetPersonId : row.targetAccountId;
    if (row.matchBasis === 'SAME_AS_LINE' && row.sameAsLine !== null) {
        const partner = await db.crmImportRow.findFirst({
            where: { tenantId: ctx.tenantId, batchId: batch.id, lineNumber: row.sameAsLine },
            select: { status: true, targetAccountId: true, targetPersonId: true },
        });
        if (partner?.status === 'COMMITTED') return people ? partner.targetPersonId : partner.targetAccountId;
        if (partner && (partner.status === 'READY' || partner.status === 'NEEDS_REVIEW')) return 'WAIT';
        return { reject: 'MATCH_TARGET_GONE' };
    }
    // A source row this source already knows becomes that record again, even
    // when the plan said new: another import may have committed it meanwhile.
    return aliasTarget;
}

async function addAliasIfNew(
    db: PrismaTx,
    ctx: RequestContext,
    batch: CrmImportBatchRow,
    row: ImportRowRecord,
    rowKey: string,
    existingAlias: boolean,
    record: { accountId?: string; personId?: string },
): Promise<void> {
    if (existingAlias) return;
    const alias = await db.crmImportAlias.create({
        data: {
            tenantId: ctx.tenantId,
            kind: batch.kind,
            sourceCode: batch.sourceCode,
            rowKey,
            accountId: record.accountId ?? null,
            personId: record.personId ?? null,
            batchId: batch.id,
        },
        select: { id: true },
    });
    await journal(db, ctx, batch.id, row.id, {
        effect: 'ALIAS_ADDED',
        aliasId: alias.id,
        accountId: record.accountId ?? null,
        personId: record.personId ?? null,
    });
}

function tag(batch: CrmImportBatchRow, row: ImportRowRecord): Prisma.InputJsonValue {
    return { importBatchId: batch.id, line: row.lineNumber };
}

async function commitAccountRow(
    db: PrismaTx,
    ctx: RequestContext,
    batch: CrmImportBatchRow,
    row: ImportRowRecord,
    values: CrmImportAccountValues,
    rowKey: string,
    alias: { recordId: string } | null,
): Promise<RowResult> {
    const resolved = await resolveTarget(db, ctx, batch, row, alias?.recordId ?? null);
    if (resolved === 'WAIT') return { outcome: 'WAITING' };
    if (resolved !== null && typeof resolved === 'object') return rejectRow(db, ctx, row, resolved.reject);

    let accountId: string;
    let created = false;
    if (resolved) {
        const target = await db.crmAccount.findFirst({
            where: { id: resolved, tenantId: ctx.tenantId, ...visibleRecordWhere(ctx) },
            select: { id: true },
        });
        if (!target) return rejectRow(db, ctx, row, await missingTargetReason(db, ctx, 'ACCOUNT', resolved));
        accountId = target.id;
    } else {
        const name = crmName(values.name);
        if (!name) return rejectRow(db, ctx, row, 'NAME_MISSING');
        const account = await db.crmAccount.create({
            data: {
                tenantId: ctx.tenantId,
                name,
                nameKey: nameKey(name),
                status: values.status ?? 'PROSPECT',
                visibility: 'TEAM',
                ownerUserId: ctx.userId,
                source: 'IMPORT',
                createdByUserId: ctx.userId,
            },
            select: { id: true, version: true },
        });
        accountId = account.id;
        created = true;
        await journal(db, ctx, batch.id, row.id, { effect: 'ACCOUNT_CREATED', accountId, recordVersion: account.version });
        await appendTimeline(db, ctx, { kind: 'ACCOUNT_CREATED', accountId, data: tag(batch, row) });
    }

    // Identifiers the account does not carry yet, unverified: a file is not proof.
    const wanted: Array<{ kind: 'COMPANY_NUMBER' | 'VAT_NUMBER'; value: string }> = [];
    if (values.jurisdiction && values.companyNumber) wanted.push({ kind: 'COMPANY_NUMBER', value: values.companyNumber });
    if (values.jurisdiction && values.vatNumber) wanted.push({ kind: 'VAT_NUMBER', value: values.vatNumber });
    for (const w of wanted) {
        const jurisdiction = values.jurisdiction as string;
        const has = created
            ? null
            : await db.crmIdentifier.findFirst({ // guardrail-allow: n+1 — at most two identifiers a row (company and VAT number).
                  where: { tenantId: ctx.tenantId, accountId, kind: w.kind, jurisdiction, value: w.value },
                  select: { id: true },
              });
        if (has) continue;
        const identifier = await db.crmIdentifier.create({
            data: { tenantId: ctx.tenantId, accountId, kind: w.kind, jurisdiction, value: w.value },
            select: { id: true },
        });
        await journal(db, ctx, batch.id, row.id, { effect: 'IDENTIFIER_ADDED', identifierId: identifier.id, accountId });
    }

    await addAliasIfNew(db, ctx, batch, row, rowKey, alias !== null, { accountId });
    await markCommitted(db, ctx, row, created ? 'CREATE' : 'MATCH', { accountId });
    return { outcome: created ? 'CREATED' : 'MATCHED', recordId: accountId };
}

/**
 * An opt-out becomes a withdrawal from every purpose, for each contact point
 * on the row, unless the latest fact for that point already is one. Nothing
 * here can ever record a grant.
 */
async function withdrawForOptOut(
    db: PrismaTx,
    ctx: RequestContext,
    batch: CrmImportBatchRow,
    row: ImportRowRecord,
    points: Array<{ channel: 'EMAIL' | 'PHONE'; contactHash: string }>,
): Promise<void> {
    for (const p of points) {
        // Never beside a campaign send to the same address: one waits for the other.
        await lockCrmContactPointInTx(db, ctx.tenantId, p.channel, p.contactHash);
        const latest = await db.crmConsentEvent.findFirst({ // guardrail-allow: n+1 — at most two contact points a row (address and number).
            where: { tenantId: ctx.tenantId, channel: p.channel, contactHash: p.contactHash },
            orderBy: [{ occurredAt: 'desc' }, { kind: 'desc' }, { id: 'desc' }],
            select: { kind: true, purposeKey: true },
        });
        if (latest?.kind === 'WITHDRAWN' && latest.purposeKey === CRM_EVERY_PURPOSE) continue;
        const event = await db.crmConsentEvent.create({
            data: {
                tenantId: ctx.tenantId,
                channel: p.channel,
                contactHash: p.contactHash,
                purposeKey: CRM_EVERY_PURPOSE,
                kind: 'WITHDRAWN',
                source: 'IMPORT',
                recordedByUserId: ctx.userId,
                withdrawalCode: 'IMPORTED_OPT_OUT',
            },
            select: { id: true },
        });
        await journal(db, ctx, batch.id, row.id, { effect: 'CONSENT_WITHDRAWN', consentEventId: event.id });
        await appendOptOutPushInTx(db, ctx, { entityType: 'CrmConsentEvent', entityId: event.id, channel: p.channel });
    }
}

async function commitPersonRow(
    db: PrismaTx,
    ctx: RequestContext,
    batch: CrmImportBatchRow,
    row: ImportRowRecord,
    values: CrmImportPersonValues,
    rowKey: string,
    alias: { recordId: string } | null,
): Promise<RowResult> {
    const resolved = await resolveTarget(db, ctx, batch, row, alias?.recordId ?? null);
    if (resolved === 'WAIT') return { outcome: 'WAITING' };
    if (resolved !== null && typeof resolved === 'object') return rejectRow(db, ctx, row, resolved.reject);

    let linkAccountId: string | null = null;
    if (row.linkAccountId) {
        const account = await db.crmAccount.findFirst({
            where: { id: row.linkAccountId, tenantId: ctx.tenantId, ...visibleRecordWhere(ctx) },
            select: { id: true },
        });
        if (!account) return rejectRow(db, ctx, row, 'ACCOUNT_NOT_FOUND');
        linkAccountId = account.id;
    }

    const email = crmEmail(values.email);
    const phone = crmPhone(values.phone);
    let personId: string;
    let created = false;
    if (resolved) {
        const target = await db.crmPerson.findFirst({
            where: { id: resolved, tenantId: ctx.tenantId, ...visiblePersonWhere(ctx) },
            select: { id: true },
        });
        if (!target) return rejectRow(db, ctx, row, await missingTargetReason(db, ctx, 'PERSON', resolved));
        personId = target.id;
    } else {
        const fullName = crmName(values.fullName);
        if (!fullName) return rejectRow(db, ctx, row, 'NAME_MISSING');
        const person = await db.crmPerson.create({
            data: {
                tenantId: ctx.tenantId,
                fullName,
                nameKey: nameKey(fullName),
                ...email,
                ...phone,
                visibility: 'TEAM',
                ownerUserId: ctx.userId,
                source: 'IMPORT',
                createdByUserId: ctx.userId,
            },
            select: { id: true, version: true },
        });
        personId = person.id;
        created = true;
        await journal(db, ctx, batch.id, row.id, { effect: 'PERSON_CREATED', personId, recordVersion: person.version });
        await appendTimeline(db, ctx, { kind: 'PERSON_CREATED', personId, data: tag(batch, row) });
    }

    if (linkAccountId) {
        const linked = created
            ? null
            : await db.crmAccountPerson.findFirst({
                  where: { tenantId: ctx.tenantId, accountId: linkAccountId, personId },
                  select: { id: true },
              });
        if (!linked) {
            const link = await db.crmAccountPerson.create({
                data: { tenantId: ctx.tenantId, accountId: linkAccountId, personId, role: crmName(values.role) },
                select: { id: true },
            });
            await journal(db, ctx, batch.id, row.id, {
                effect: 'PERSON_LINKED',
                accountPersonId: link.id,
                accountId: linkAccountId,
                personId,
            });
            await appendTimeline(db, ctx, { kind: 'PERSON_LINKED', accountId: linkAccountId, personId, data: tag(batch, row) });
        }
    }

    await addAliasIfNew(db, ctx, batch, row, rowKey, alias !== null, { personId });

    if (values.optOut) {
        const points: Array<{ channel: 'EMAIL' | 'PHONE'; contactHash: string }> = [];
        if (email.emailHash) points.push({ channel: 'EMAIL', contactHash: email.emailHash });
        if (phone.phoneHash) points.push({ channel: 'PHONE', contactHash: phone.phoneHash });
        await withdrawForOptOut(db, ctx, batch, row, points);
    }

    await markCommitted(db, ctx, row, created ? 'CREATE' : 'MATCH', { personId });
    return { outcome: created ? 'CREATED' : 'MATCHED', recordId: personId };
}

const rowSelect = {
    id: true,
    lineNumber: true,
    stagedCells: true,
    rowKey: true,
    plan: true,
    matchBasis: true,
    targetAccountId: true,
    targetPersonId: true,
    linkAccountId: true,
    sameAsLine: true,
} satisfies Prisma.CrmImportRowSelect;

export interface CrmImportCommitResult {
    batch: CrmImportView;
    created: number;
    matched: number;
    rejected: number;
    /** Rows that wait for another row of the file, which waits for a decision. */
    waiting: number;
    /** Rows still to commit (READY), and rows still to decide. */
    remaining: number;
    needsReview: number;
}

/**
 * Commit up to `maxRows` rows (READY ones, in file order). Call again to
 * carry on; the import is COMMITTED once nothing is left to commit or decide.
 */
export async function commitCrmImport(
    ctx: RequestContext,
    batchId: string,
    input: { maxRows?: number } = {},
): Promise<CrmImportCommitResult> {
    await assertCrm(ctx, 'import', 'CrmImportBatch', batchId);
    const maxRows = Math.min(Math.max(1, Math.floor(input.maxRows ?? COMMIT_CALL_DEFAULT)), COMMIT_CALL_MAX);
    const started = Date.now();

    await runInTenantContext(ctx, async (db) => {
        await lockBatch(db, ctx, batchId);
        const batch = await readBatch(db, ctx, batchId);
        if (batch.status === 'COMMITTED') return;
        if (!['READY', 'COMMITTING'].includes(batch.status) || batch.reversedByUserId !== null) {
            throw new ConflictError('This import cannot be committed in its current state.', {
                reason: 'CRM_IMPORT_STATE',
                status: batch.status,
            });
        }
        if (batch.status === 'READY') {
            await db.crmImportBatch.update({
                where: { id: batchId },
                data: { status: 'COMMITTING', version: { increment: 1 } },
                select: { id: true },
            });
        }
    });

    const tally = { created: 0, matched: 0, rejected: 0, waiting: 0 };
    let cursor = 0;
    let processed = 0;
    for (;;) {
        if (processed >= maxRows || Date.now() - started > CALL_BUDGET_MS) break;
        const take = Math.min(COMMIT_CHUNK, maxRows - processed);
        const done = await runInTenantContext(
            ctx,
            async (db) => {
                await lockBatch(db, ctx, batchId);
                const batch = await readBatch(db, ctx, batchId);
                if (batch.status !== 'COMMITTING' || batch.reversedByUserId !== null) return true;
                await lockSource(db, ctx, batch);
                const shape = batchShape(batch);
                const rows: ImportRowRecord[] = await db.crmImportRow.findMany({ // guardrail-allow: n+1 — one read per chunk of rows, each chunk its own transaction.
                    where: { tenantId: ctx.tenantId, batchId, status: 'READY', lineNumber: { gt: cursor } },
                    orderBy: { lineNumber: 'asc' },
                    take,
                    select: rowSelect,
                });
                if (rows.length === 0) return true;
                const aliases = await db.crmImportAlias.findMany({ // guardrail-allow: n+1 — one read per chunk of rows.
                    where: {
                        tenantId: ctx.tenantId,
                        kind: batch.kind,
                        sourceCode: batch.sourceCode,
                        rowKey: { in: rows.flatMap((r) => (r.rowKey ? [r.rowKey] : [])) },
                    },
                    select: { rowKey: true, accountId: true, personId: true },
                    take: rows.length,
                });
                const aliasOf = new Map(aliases.map((a) => [a.rowKey, (a.accountId ?? a.personId) as string]));
                for (const row of rows) {
                    cursor = row.lineNumber;
                    processed += 1;
                    const read = readImportRow(shape.kind, shape.mapping, cellsOf(row.stagedCells), shape.headers.length, shape.defaultJurisdiction);
                    let result: RowResult;
                    if (!read.ok) {
                        result = await rejectRow(db, ctx, row, read.reason);
                    } else {
                        // An alias recorded earlier in this same chunk counts too.
                        const known = aliasOf.get(read.rowKey) ?? null;
                        const alias = known ? { recordId: known } : null;
                        result =
                            read.kind === 'ACCOUNTS'
                                ? await commitAccountRow(db, ctx, batch, row, read.values, read.rowKey, alias)
                                : await commitPersonRow(db, ctx, batch, row, read.values, read.rowKey, alias);
                        if (result.recordId) aliasOf.set(read.rowKey, result.recordId);
                    }
                    const outcome = result.outcome;
                    if (outcome === 'CREATED') tally.created += 1;
                    else if (outcome === 'MATCHED') tally.matched += 1;
                    else if (outcome === 'REJECTED') tally.rejected += 1;
                    else tally.waiting += 1;
                }
                return rows.length < take;
            },
            CRM_IMPORT_TX,
        );
        if (done) break;
    }

    const counts = await runInTenantContext(ctx, async (db) => {
        await lockBatch(db, ctx, batchId);
        const batch = await readBatch(db, ctx, batchId);
        const [remaining, needsReview] = await Promise.all([
            db.crmImportRow.count({ where: { tenantId: ctx.tenantId, batchId, status: 'READY' } }),
            db.crmImportRow.count({ where: { tenantId: ctx.tenantId, batchId, status: 'NEEDS_REVIEW' } }),
        ]);
        if (batch.status === 'COMMITTING' && batch.reversedByUserId === null && remaining === 0 && needsReview === 0) {
            await db.crmImportBatch.update({
                where: { id: batchId },
                data: { status: 'COMMITTED', committedAt: new Date(), committedByUserId: ctx.userId, version: { increment: 1 } },
                select: { id: true },
            });
        }
        if (processed > 0) {
            await logEvent(db, ctx, {
                action: 'CRM_IMPORT_COMMITTED',
                entityType: 'CrmImportBatch',
                entityId: batchId,
                details: 'Import rows committed',
                detailsJson: { category: 'custom', event: 'crm_import_committed', ...tally, remaining, needsReview },
            });
        }
        return { remaining, needsReview };
    });

    return { batch: await getCrmImport(ctx, batchId), ...tally, ...counts };
}

// ─── Reversal ───────────────────────────────────────────────────────────────

type JournalRow = {
    id: string;
    effect: CrmImportEffect;
    accountId: string | null;
    personId: string | null;
    accountPersonId: string | null;
    identifierId: string | null;
    aliasId: string | null;
    recordVersion: number | null;
};

const journalSelect = {
    id: true,
    effect: true,
    accountId: true,
    personId: true,
    accountPersonId: true,
    identifierId: true,
    aliasId: true,
    recordVersion: true,
} satisfies Prisma.CrmImportJournalEntrySelect;

/**
 * Of the records this import created among `accountIds` / `personIds`, the
 * ones that have CHANGED since: another version, or anything at all from
 * outside this import (a link, an identifier, an alias, a timeline entry, a
 * converted lead, a deal, a task through its timeline fact, anybody's
 * private note, a linked mail conversation), or an identifier this import
 * added that was verified since. Records the import did not create are not considered.
 */
async function changedCreatedRecords(
    db: PrismaTx,
    ctx: RequestContext,
    batchId: string,
    accountIds: readonly string[],
    personIds: readonly string[],
): Promise<{ created: Map<string, number>; changed: Set<string>; gone: Set<string> }> {
    const created = new Map<string, number>();
    const changed = new Set<string>();
    const gone = new Set<string>();
    if (accountIds.length === 0 && personIds.length === 0) return { created, changed, gone };

    const createdEntries = await db.crmImportJournalEntry.findMany({
        where: {
            tenantId: ctx.tenantId,
            batchId,
            OR: [
                { effect: 'ACCOUNT_CREATED', accountId: { in: [...accountIds] } },
                { effect: 'PERSON_CREATED', personId: { in: [...personIds] } },
            ],
        },
        select: { accountId: true, personId: true, recordVersion: true },
        take: accountIds.length + personIds.length,
    });
    for (const e of createdEntries) created.set((e.accountId ?? e.personId) as string, e.recordVersion ?? 1);
    const accounts = accountIds.filter((id) => created.has(id));
    const persons = personIds.filter((id) => created.has(id));
    if (accounts.length === 0 && persons.length === 0) return { created, changed, gone };

    const own = await db.crmImportJournalEntry.findMany({
        where: {
            tenantId: ctx.tenantId,
            batchId,
            effect: { in: ['PERSON_LINKED', 'IDENTIFIER_ADDED', 'ALIAS_ADDED'] },
            OR: [{ accountId: { in: accounts } }, { personId: { in: persons } }],
        },
        select: { accountPersonId: true, identifierId: true, aliasId: true },
        take: 20_000,
    });
    const ownLinks = own.flatMap((o) => (o.accountPersonId ? [o.accountPersonId] : []));
    const ownIdentifiers = own.flatMap((o) => (o.identifierId ? [o.identifierId] : []));
    const ownAliases = own.flatMap((o) => (o.aliasId ? [o.aliasId] : []));

    if (accounts.length > 0) {
        const rows = await db.crmAccount.findMany({
            where: { tenantId: ctx.tenantId, id: { in: accounts } },
            select: { id: true, version: true },
            take: accounts.length,
        });
        const seen = new Set(rows.map((r) => r.id));
        for (const id of accounts) if (!seen.has(id)) gone.add(id);
        for (const r of rows) if (r.version !== created.get(r.id)) changed.add(r.id);
        const [links, identifiers, aliases, leads, deals, privateNotes, accountingLinks, mailThreads] = await Promise.all([
            db.crmAccountPerson.findMany({
                where: { tenantId: ctx.tenantId, accountId: { in: accounts }, id: { notIn: ownLinks } },
                select: { accountId: true },
                take: accounts.length * 2,
                distinct: ['accountId'],
            }),
            db.crmIdentifier.findMany({
                where: {
                    tenantId: ctx.tenantId,
                    accountId: { in: accounts },
                    OR: [{ id: { notIn: ownIdentifiers } }, { verified: true }],
                },
                select: { accountId: true },
                take: accounts.length * 2,
                distinct: ['accountId'],
            }),
            db.crmImportAlias.findMany({
                where: { tenantId: ctx.tenantId, accountId: { in: accounts }, id: { notIn: ownAliases } },
                select: { accountId: true },
                take: accounts.length * 2,
                distinct: ['accountId'],
            }),
            db.crmLead.findMany({
                where: { tenantId: ctx.tenantId, convertedAccountId: { in: accounts } },
                select: { convertedAccountId: true },
                take: accounts.length * 2,
                distinct: ['convertedAccountId'],
            }),
            // An import never creates a deal (P04), so any deal on a created
            // account is somebody's work: the account is kept.
            db.crmDeal.findMany({
                where: { tenantId: ctx.tenantId, accountId: { in: accounts } },
                select: { accountId: true },
                take: accounts.length * 2,
                distinct: ['accountId'],
            }),
            // A private note (P05.1b) is somebody's work the reverser cannot
            // see: the database answers, for this workspace, only whether one
            // exists.
            db.$queryRaw<Array<{ accountId: string }>>`
                SELECT n AS "accountId" FROM crm_accounts_with_private_notes(${ctx.tenantId}, ${accounts}::text[]) AS n`,
            // An accounting link (P07.2), effective or retired, is finance's
            // work and part of the book's history: the account is kept.
            db.crmAccountingCustomerLink.findMany({
                where: { tenantId: ctx.tenantId, accountId: { in: accounts } },
                select: { accountId: true },
                take: accounts.length * 2,
                distinct: ['accountId'],
            }),
            // A conversation linked to the account (P08.2), by a seller or by
            // the sync, is mail somebody reads against it: the account is
            // kept. Its existence is all the reverser asks.
            db.crmMailThread.findMany({
                where: { tenantId: ctx.tenantId, accountId: { in: accounts } },
                select: { accountId: true },
                take: accounts.length * 2,
                distinct: ['accountId'],
            }),
        ]);
        for (const d of deals) changed.add(d.accountId);
        for (const t of mailThreads) if (t.accountId) changed.add(t.accountId);
        for (const l of accountingLinks) changed.add(l.accountId);
        for (const n of privateNotes) changed.add(n.accountId);
        for (const l of links) changed.add(l.accountId);
        for (const i of identifiers) changed.add(i.accountId);
        for (const a of aliases) if (a.accountId) changed.add(a.accountId);
        for (const l of leads) if (l.convertedAccountId) changed.add(l.convertedAccountId);
        const [all, mine] = await Promise.all([
            db.crmTimelineEvent.groupBy({ by: ['accountId'], where: { tenantId: ctx.tenantId, accountId: { in: accounts } }, _count: { _all: true } }),
            db.crmTimelineEvent.groupBy({
                by: ['accountId'],
                where: { tenantId: ctx.tenantId, accountId: { in: accounts }, dataJson: { path: ['importBatchId'], equals: batchId } },
                _count: { _all: true },
            }),
        ]);
        const mineOf = new Map(mine.map((m) => [m.accountId, m._count._all]));
        for (const a of all) if (a.accountId && a._count._all !== (mineOf.get(a.accountId) ?? 0)) changed.add(a.accountId);
    }

    if (persons.length > 0) {
        const rows = await db.crmPerson.findMany({
            where: { tenantId: ctx.tenantId, id: { in: persons } },
            select: { id: true, version: true },
            take: persons.length,
        });
        const seen = new Set(rows.map((r) => r.id));
        for (const id of persons) if (!seen.has(id)) gone.add(id);
        for (const r of rows) if (r.version !== created.get(r.id)) changed.add(r.id);
        const [links, aliases, leads, mailThreads, bookings, subscriptions] = await Promise.all([
            db.crmAccountPerson.findMany({
                where: { tenantId: ctx.tenantId, personId: { in: persons }, id: { notIn: ownLinks } },
                select: { personId: true },
                take: persons.length * 2,
                distinct: ['personId'],
            }),
            db.crmImportAlias.findMany({
                where: { tenantId: ctx.tenantId, personId: { in: persons }, id: { notIn: ownAliases } },
                select: { personId: true },
                take: persons.length * 2,
                distinct: ['personId'],
            }),
            db.crmLead.findMany({
                where: { tenantId: ctx.tenantId, convertedPersonId: { in: persons } },
                select: { convertedPersonId: true },
                take: persons.length * 2,
                distinct: ['convertedPersonId'],
            }),
            db.crmMailThread.findMany({
                where: { tenantId: ctx.tenantId, personId: { in: persons } },
                select: { personId: true },
                take: persons.length * 2,
                distinct: ['personId'],
            }),
            // A booking (P08.3b), in any status, is a meeting a seller held or
            // a customer confirmed with the person: the person is kept.
            db.crmBooking.findMany({
                where: { tenantId: ctx.tenantId, personId: { in: persons } },
                select: { personId: true },
                take: persons.length * 2,
                distinct: ['personId'],
            }),
            // A list subscription (P09.1a), active or removed, is a marketer's
            // decision about the person, with the basis it recorded: the person
            // is kept, and so is the decision.
            db.crmListSubscription.findMany({
                where: { tenantId: ctx.tenantId, personId: { in: persons } },
                select: { personId: true },
                take: persons.length * 2,
                distinct: ['personId'],
            }),
        ]);
        for (const t of mailThreads) if (t.personId) changed.add(t.personId);
        for (const b of bookings) changed.add(b.personId);
        for (const s of subscriptions) changed.add(s.personId);
        for (const l of links) changed.add(l.personId);
        for (const a of aliases) if (a.personId) changed.add(a.personId);
        for (const l of leads) if (l.convertedPersonId) changed.add(l.convertedPersonId);
        const [all, mine] = await Promise.all([
            db.crmTimelineEvent.groupBy({ by: ['personId'], where: { tenantId: ctx.tenantId, personId: { in: persons } }, _count: { _all: true } }),
            db.crmTimelineEvent.groupBy({
                by: ['personId'],
                where: { tenantId: ctx.tenantId, personId: { in: persons }, dataJson: { path: ['importBatchId'], equals: batchId } },
                _count: { _all: true },
            }),
        ]);
        const mineOf = new Map(mine.map((m) => [m.personId, m._count._all]));
        for (const p of all) if (p.personId && p._count._all !== (mineOf.get(p.personId) ?? 0)) changed.add(p.personId);
    }
    return { created, changed, gone };
}

async function stamp(db: PrismaTx, ctx: RequestContext, outcomes: Map<CrmImportReversal, string[]>): Promise<void> {
    const at = new Date();
    for (const [reversal, ids] of outcomes) {
        if (ids.length === 0) continue;
        await db.crmImportJournalEntry.updateMany({
            where: { tenantId: ctx.tenantId, id: { in: ids }, reversal: null },
            data: { reversal, reversedAt: at },
        });
    }
}

function outcomeMap(): Map<CrmImportReversal, string[]> {
    return new Map<CrmImportReversal, string[]>([
        ['REVERSED', []],
        ['KEPT_CHANGED', []],
        ['KEPT_SUPPRESSION', []],
        ['ALREADY_GONE', []],
    ]);
}

/** Phase 1: links, identifiers, aliases and withdrawals, newest first. */
async function reverseAdditions(db: PrismaTx, ctx: RequestContext, batch: CrmImportBatchRow, entries: JournalRow[]): Promise<void> {
    const accountIds = [...new Set(entries.flatMap((e) => (e.accountId ? [e.accountId] : [])))];
    const personIds = [...new Set(entries.flatMap((e) => (e.personId ? [e.personId] : [])))];
    const { created, changed } = await changedCreatedRecords(db, ctx, batch.id, accountIds, personIds);
    const kept = (id: string | null) => id !== null && created.has(id) && changed.has(id);
    const removed = (id: string | null) => id !== null && created.has(id) && !changed.has(id);
    const identifierIds = entries.flatMap((e) => (e.effect === 'IDENTIFIER_ADDED' && e.identifierId ? [e.identifierId] : []));
    const identifiers =
        identifierIds.length === 0
            ? new Map<string, boolean>()
            : new Map(
                  (
                      await db.crmIdentifier.findMany({
                          where: { tenantId: ctx.tenantId, id: { in: identifierIds } },
                          select: { id: true, verified: true },
                          take: identifierIds.length,
                      })
                  ).map((i) => [i.id, i.verified]),
              );
    const out = outcomeMap();
    for (const e of entries) {
        if (e.effect === 'CONSENT_WITHDRAWN') {
            out.get('KEPT_SUPPRESSION')!.push(e.id);
            continue;
        }
        if (e.effect === 'PERSON_LINKED') {
            if ((kept(e.accountId) || kept(e.personId)) && !(removed(e.accountId) || removed(e.personId))) {
                out.get('KEPT_CHANGED')!.push(e.id);
                continue;
            }
            const gone = await db.crmAccountPerson.deleteMany({ where: { tenantId: ctx.tenantId, id: e.accountPersonId as string } });
            if (gone.count === 0) {
                out.get('ALREADY_GONE')!.push(e.id);
                continue;
            }
            await appendTimeline(db, ctx, {
                kind: 'PERSON_UNLINKED',
                accountId: e.accountId,
                personId: e.personId,
                data: { importBatchId: batch.id, reversed: true },
            });
            out.get('REVERSED')!.push(e.id);
            continue;
        }
        if (e.effect === 'IDENTIFIER_ADDED') {
            if (kept(e.accountId)) {
                out.get('KEPT_CHANGED')!.push(e.id);
                continue;
            }
            const verified = identifiers.get(e.identifierId as string);
            if (verified === undefined) out.get('ALREADY_GONE')!.push(e.id);
            else if (verified) out.get('KEPT_CHANGED')!.push(e.id);
            else {
                await db.crmIdentifier.deleteMany({ where: { tenantId: ctx.tenantId, id: e.identifierId as string } });
                out.get('REVERSED')!.push(e.id);
            }
            continue;
        }
        if (e.effect === 'ALIAS_ADDED') {
            if (kept(e.accountId) || kept(e.personId)) {
                out.get('KEPT_CHANGED')!.push(e.id);
                continue;
            }
            const gone = await db.crmImportAlias.deleteMany({ where: { tenantId: ctx.tenantId, id: e.aliasId as string } });
            out.get(gone.count > 0 ? 'REVERSED' : 'ALREADY_GONE')!.push(e.id);
        }
    }
    await stamp(db, ctx, out);
}

/** Phase 2: the records the import created, each only while unchanged. */
async function reverseCreations(db: PrismaTx, ctx: RequestContext, batch: CrmImportBatchRow, entries: JournalRow[]): Promise<void> {
    const accountIds = entries.flatMap((e) => (e.effect === 'ACCOUNT_CREATED' && e.accountId ? [e.accountId] : []));
    const personIds = entries.flatMap((e) => (e.effect === 'PERSON_CREATED' && e.personId ? [e.personId] : []));
    const { changed, gone } = await changedCreatedRecords(db, ctx, batch.id, accountIds, personIds);
    const out = outcomeMap();
    for (const e of entries) {
        const id = (e.accountId ?? e.personId) as string;
        if (gone.has(id)) {
            out.get('ALREADY_GONE')!.push(e.id);
            continue;
        }
        if (changed.has(id)) {
            out.get('KEPT_CHANGED')!.push(e.id);
            continue;
        }
        const version = e.recordVersion ?? 1;
        const removed =
            e.effect === 'ACCOUNT_CREATED'
                ? await db.crmAccount.deleteMany({ where: { tenantId: ctx.tenantId, id, version } })
                : await db.crmPerson.deleteMany({ where: { tenantId: ctx.tenantId, id, version } });
        out.get(removed.count > 0 ? 'REVERSED' : 'KEPT_CHANGED')!.push(e.id);
    }
    await stamp(db, ctx, out);
}

export interface CrmImportReversalCounts {
    reversed: number;
    keptChanged: number;
    keptSuppression: number;
    alreadyGone: number;
    pending: number;
}

async function reversalCounts(db: PrismaTx, ctx: RequestContext, batchId: string): Promise<CrmImportReversalCounts> {
    const groups = await db.crmImportJournalEntry.groupBy({
        by: ['reversal'],
        where: { tenantId: ctx.tenantId, batchId },
        _count: { _all: true },
    });
    const of = (r: CrmImportReversal | null) => groups.find((g) => g.reversal === r)?._count._all ?? 0;
    return {
        reversed: of('REVERSED'),
        keptChanged: of('KEPT_CHANGED'),
        keptSuppression: of('KEPT_SUPPRESSION'),
        alreadyGone: of('ALREADY_GONE'),
        pending: of(null),
    };
}

/**
 * Reverse an import: pause it, then undo what it did, newest first, keeping
 * every record changed since and every withdrawal. Starting needs the
 * version the caller read; carrying on a reversal already begun does not.
 */
export async function reverseCrmImport(
    ctx: RequestContext,
    batchId: string,
    input: { expectedVersion: number },
): Promise<{ batch: CrmImportView; counts: CrmImportReversalCounts }> {
    await assertCrm(ctx, 'import', 'CrmImportBatch', batchId);
    const begun = await runInTenantContext(ctx, async (db) => {
        await lockBatch(db, ctx, batchId);
        const batch = await readBatch(db, ctx, batchId);
        if (batch.status === 'REVERSED') return 'DONE' as const;
        if (batch.reversedByUserId !== null) return 'CONTINUE' as const;
        if (batch.version !== input.expectedVersion) throw staleVersion('CrmImportBatch', batch.version);
        if (batch.status === 'STAGED') {
            throw new ConflictError('Nothing was imported from this file yet.', { reason: 'CRM_IMPORT_STATE', status: batch.status });
        }
        await db.crmImportBatch.update({
            where: { id: batchId },
            data: { status: 'PAUSED', pausedAt: new Date(), reversedByUserId: ctx.userId, version: { increment: 1 } },
            select: batchSelect,
        });
        await logEvent(db, ctx, {
            action: 'CRM_IMPORT_REVERSAL_STARTED',
            entityType: 'CrmImportBatch',
            entityId: batchId,
            details: 'Import reversal started',
            detailsJson: { category: 'custom', event: 'crm_import_reversal_started', from: batch.status },
        });
        return 'STARTED' as const;
    });

    if (begun !== 'DONE') {
        const started = Date.now();
        let handled = 0;
        for (;;) {
            if (handled >= REVERSE_CALL_MAX || Date.now() - started > CALL_BUDGET_MS) break;
            const more = await runInTenantContext(
                ctx,
                async (db) => {
                    await lockBatch(db, ctx, batchId);
                    const batch = await readBatch(db, ctx, batchId);
                    if (batch.status === 'REVERSED') return false;
                    await lockSource(db, ctx, batch);
                    const additions: JournalRow[] = await db.crmImportJournalEntry.findMany({ // guardrail-allow: n+1 — one read per chunk of the journal, each chunk its own transaction.
                        where: {
                            tenantId: ctx.tenantId,
                            batchId,
                            reversal: null,
                            effect: { in: ['PERSON_LINKED', 'IDENTIFIER_ADDED', 'ALIAS_ADDED', 'CONSENT_WITHDRAWN'] },
                        },
                        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
                        take: REVERSE_CHUNK,
                        select: journalSelect,
                    });
                    if (additions.length > 0) {
                        await reverseAdditions(db, ctx, batch, additions);
                        handled += additions.length;
                        return true;
                    }
                    const creations: JournalRow[] = await db.crmImportJournalEntry.findMany({ // guardrail-allow: n+1 — one read per chunk of the journal.
                        where: { tenantId: ctx.tenantId, batchId, reversal: null, effect: { in: ['PERSON_CREATED', 'ACCOUNT_CREATED'] } },
                        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
                        take: REVERSE_CHUNK,
                        select: journalSelect,
                    });
                    if (creations.length > 0) {
                        await reverseCreations(db, ctx, batch, creations);
                        handled += creations.length;
                        return true;
                    }
                    const counts = await reversalCounts(db, ctx, batchId);
                    await db.crmImportBatch.update({
                        where: { id: batchId },
                        data: { status: 'REVERSED', reversedAt: new Date(), version: { increment: 1 } },
                        select: { id: true },
                    });
                    await logEvent(db, ctx, {
                        action: 'CRM_IMPORT_REVERSED',
                        entityType: 'CrmImportBatch',
                        entityId: batchId,
                        details: 'Import reversed',
                        detailsJson: {
                            category: 'custom',
                            event: 'crm_import_reversed',
                            reversed: counts.reversed,
                            keptChanged: counts.keptChanged,
                            keptSuppression: counts.keptSuppression,
                            alreadyGone: counts.alreadyGone,
                        },
                    });
                    return false;
                },
                CRM_IMPORT_TX,
            );
            if (!more) break;
        }
    }

    const counts = await runInTenantContext(ctx, (db) => reversalCounts(db, ctx, batchId));
    return { batch: await getCrmImport(ctx, batchId), counts };
}

export interface CrmImportKeptRecord {
    effect: CrmImportEffect;
    /** The record kept, when the caller can see it. */
    record: { kind: 'ACCOUNT' | 'PERSON'; id: string; name: string } | null;
}

/** The records a reversal kept because they changed since, for review. */
export async function listCrmImportKeptRecords(
    ctx: RequestContext,
    batchId: string,
    input: { limit?: number } = {},
): Promise<CrmImportKeptRecord[]> {
    await assertCrm(ctx, 'import', 'CrmImportBatch', batchId);
    const take = Math.min(Math.max(1, Math.floor(input.limit ?? 100)), 500);
    return runInTenantContext(ctx, async (db) => {
        await readBatch(db, ctx, batchId);
        const entries = await db.crmImportJournalEntry.findMany({
            where: {
                tenantId: ctx.tenantId,
                batchId,
                reversal: 'KEPT_CHANGED',
                effect: { in: ['ACCOUNT_CREATED', 'PERSON_CREATED'] },
            },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take,
            select: { effect: true, accountId: true, personId: true },
        });
        const accountIds = entries.flatMap((e) => (e.accountId ? [e.accountId] : []));
        const personIds = entries.flatMap((e) => (e.personId ? [e.personId] : []));
        const [accounts, persons] = await Promise.all([
            db.crmAccount.findMany({
                where: { tenantId: ctx.tenantId, id: { in: accountIds }, ...visibleRecordWhere(ctx) },
                select: { id: true, name: true },
                take: accountIds.length,
            }),
            db.crmPerson.findMany({
                where: { tenantId: ctx.tenantId, id: { in: personIds }, ...visiblePersonWhere(ctx) },
                select: { id: true, fullName: true },
                take: personIds.length,
            }),
        ]);
        const accountName = new Map(accounts.map((a) => [a.id, a.name]));
        const personName = new Map(persons.map((p) => [p.id, p.fullName]));
        return entries.map((e) => {
            if (e.accountId) {
                const name = accountName.get(e.accountId);
                return { effect: e.effect, record: name === undefined ? null : { kind: 'ACCOUNT' as const, id: e.accountId, name } };
            }
            const name = e.personId ? personName.get(e.personId) : undefined;
            return {
                effect: e.effect,
                record: name === undefined || !e.personId ? null : { kind: 'PERSON' as const, id: e.personId, name },
            };
        });
    });
}
