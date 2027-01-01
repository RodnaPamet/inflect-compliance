/**
 * The one writer of named module seats (Inflect Business P12.1c; owner
 * decision 2026-12-19: "a named seat per person per module").
 *
 * ═══ WHAT A SEAT IS ═══
 *
 * Each person using CRM or ERP holds a seat of their ORGANIZATION
 * (`OrganizationModuleSeat`). An invitation that asks for a seat RESERVES
 * one; redeeming it CLAIMS it for the person; an organization owner or admin
 * assigns and releases seats. A member without a seat keeps GRC and Audit but
 * not the module (`module-grants.server.ts` is the reader, and the only one
 * that decides access). PM is not sold by the seat.
 *
 * How many seats there are is the organization's subscriptions' to say
 * (`commercialTermsOf`'s `seats`, the sum over the deciding FULL
 * subscriptions). `null` is unlimited: a seat may still be reserved or
 * assigned, so it stands if seats are counted later, but none is required.
 *
 * ═══ ONE LOCK, ONE COUNT ═══
 *
 * Every write that can add a live seat asks `organization_module_seat_count`
 * first in its transaction (migration `20261220110000_module_seats`). The
 * function takes the per-organization, per-module advisory lock, held until
 * the transaction ends, releases the seats that no longer stand (a holder no
 * longer an ACTIVE member of a live workspace of the organization; a
 * reservation whose invitation closed) and returns the live count. So two
 * invitations, or an invitation and an assignment, can never both take the
 * last seat: the second waits, then counts the first.
 *
 * The function is SECURITY DEFINER because an invitation is written as
 * `app_user` under ONE workspace's row policies, and the count must see the
 * memberships and invitations of every workspace of the organization. It
 * returns a number and writes only seat rows of the organization it is
 * asked about.
 *
 * ═══ ONE-WAY ═══
 *
 * A seat moves RESERVED → CLAIMED → RELEASED, or RESERVED → RELEASED, and a
 * released seat never changes (trigger `organization_module_seat_forward_only`;
 * `app_user` holds no DELETE). One live seat per person per module, and one
 * reservation per invitation per module, are partial unique indexes.
 *
 * ═══ AUDITED ═══
 *
 * An organization admin's assignment or release is one
 * `ORG_MODULE_SEAT_CHANGED` row on the organization's trail, naming the
 * person by id only. A reservation is recorded on the invitation's own
 * `MEMBER_INVITED` row (`seatModules`), a claim on its `MEMBER_INVITE_ACCEPTED`
 * row (`seatsClaimed`). The sweep's releases follow from a membership or an
 * invitation event that is audited where it happens, and are not audited
 * again.
 */
import { Prisma, type GrantedModule } from '@prisma/client';
import prisma from '@/lib/prisma';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { appendOrgAuditEntry } from '@/lib/audit/org-audit-writer';
import { logger } from '@/lib/observability/logger';
import { isCommerciallyGoverned, type CommercialAccess } from '@/lib/billing/module-plans';
import { GRANTED_MODULES, type GrantedModuleId } from '@/lib/modules/gate';
import { announceSeatChange } from '@/lib/modules/access-changes';
import {
    readModuleAccess,
    readModuleAccessByTenantIds,
    readModuleSeatTerms,
    readableModulesOf,
    seatHolderMembership,
    type ModuleGrantTenant,
} from '@/lib/server/module-grants.server';
import type { OrgContext } from '../types';

/** Every seat of the module is taken: release one, or add seats, first. */
export const MODULE_SEATS_EXHAUSTED = 'MODULE_SEATS_EXHAUSTED';
/** The module is not sold by the seat, or not held in full here. */
export const MODULE_SEAT_NOT_OFFERED = 'MODULE_SEAT_NOT_OFFERED';
/** A seat goes only to an ACTIVE member of a live workspace of the organization. */
export const MODULE_SEAT_HOLDER_NOT_MEMBER = 'MODULE_SEAT_HOLDER_NOT_MEMBER';

/** Why a seat was released (CHECK `OrganizationModuleSeat_release_code_known`). */
export const MODULE_SEAT_RELEASE_CODES = [
    'INVITE_CLOSED',
    'INVITE_REVOKED',
    'INVITE_REPLACED',
    'HOLDER_LEFT',
    'RELEASED_BY_ADMIN',
    'ALREADY_SEATED',
] as const;
export type ModuleSeatReleaseCode = (typeof MODULE_SEAT_RELEASE_CODES)[number];

/** The modules sold by the seat: the commercially governed ones (CRM, ERP). */
export const SEAT_MODULES: readonly GrantedModuleId[] = GRANTED_MODULES.filter(isCommerciallyGoverned);

/** More live seats than one organization's console lists at once. */
const SEAT_LIST_CAP = 1000;

/**
 * Take the organization's seat lock for `seatModule`, sweep the seats that no
 * longer stand, and count the live ones. Called FIRST by every write that can
 * add a live seat; the lock is held until the caller's transaction ends.
 */
async function lockAndCountLiveSeatsInTx(
    db: PrismaTx,
    organizationId: string,
    seatModule: GrantedModuleId,
): Promise<number> {
    const rows = await db.$queryRaw<Array<{ live: number | bigint }>>`
        SELECT organization_module_seat_count(${organizationId}, ${seatModule}) AS live`;
    return Number(rows[0]?.live ?? 0);
}

function exhausted(seatModule: GrantedModuleId, seats: number): ConflictError {
    return new ConflictError(
        'Every seat of this module is taken in the organization. Release one, or add seats, first.',
        { reason: MODULE_SEATS_EXHAUSTED, module: seatModule, seats },
    );
}

function notOffered(seatModule: GrantedModuleId): ConflictError {
    return new ConflictError('This module is not offered by the seat here.', {
        reason: MODULE_SEAT_NOT_OFFERED,
        module: seatModule,
    });
}

// ─── Invitations ───

/** The seats an invitation asks for, checked before its transaction. */
export interface InviteSeatPlan {
    readonly organizationId: string;
    readonly modules: ReadonlyArray<{ readonly module: GrantedModuleId; readonly seats: number | null }>;
}

/**
 * Whether each module an invitation asks a seat for can be offered here: a
 * module sold by the seat, held IN FULL by the inviting workspace. Read
 * before the invitation's transaction, on the global client; the count is
 * taken inside it. `null` when no seat is asked for, so an invitation that
 * asks none is never refused here.
 */
export async function planInviteSeats(
    tenant: ModuleGrantTenant,
    requested: readonly GrantedModuleId[] | undefined,
): Promise<InviteSeatPlan | null> {
    const modules = GRANTED_MODULES.filter((m) => requested?.includes(m));
    if (modules.length === 0) return null;
    for (const m of modules) if (!SEAT_MODULES.includes(m)) throw notOffered(m);
    if (!tenant.organizationId) throw notOffered(modules[0]);
    const organizationId = tenant.organizationId;
    const access = await readModuleAccess(tenant);
    const planned: Array<{ module: GrantedModuleId; seats: number | null }> = [];
    for (const m of modules) {
        if (!access.full.includes(m)) throw notOffered(m);
        // guardrail-allow: n+1 — one read per module asked for, two at most.
        const terms = await readModuleSeatTerms(organizationId, m);
        if (!terms.granted || terms.access !== 'FULL') throw notOffered(m);
        planned.push({ module: m, seats: terms.seats });
    }
    return { organizationId, modules: planned };
}

/**
 * Reserve the planned seats for `invite`, in the invitation's transaction,
 * one module at a time in registry order (so two invitations take the locks
 * in the same order). Refuses the whole invitation (409
 * `MODULE_SEATS_EXHAUSTED`) when a module's seats are all taken.
 */
export async function reserveInviteSeatsInTx(
    db: PrismaTx,
    plan: InviteSeatPlan,
    invite: { readonly id: string; readonly expiresAt: Date },
): Promise<GrantedModuleId[]> {
    const reserved: GrantedModuleId[] = [];
    for (const { module: seatModule, seats } of plan.modules) {
        // guardrail-allow: n+1 — one locked count per module asked for, two at most.
        const live = await lockAndCountLiveSeatsInTx(db, plan.organizationId, seatModule);
        if (seats !== null && live >= seats) throw exhausted(seatModule, seats);
        await db.organizationModuleSeat.create({
            data: {
                organizationId: plan.organizationId,
                module: seatModule satisfies GrantedModule,
                state: 'RESERVED',
                inviteId: invite.id,
                reservedUntil: invite.expiresAt,
            },
        });
        reserved.push(seatModule);
    }
    return reserved;
}

/**
 * Release every seat still reserved for `inviteId`: it was revoked, or a new
 * invitation to the same address replaces it. Never takes a seat, so it
 * needs no lock.
 */
export async function releaseInviteReservationsInTx(
    db: PrismaTx,
    inviteId: string,
    code: Extract<ModuleSeatReleaseCode, 'INVITE_REVOKED' | 'INVITE_REPLACED'>,
): Promise<number> {
    const { count } = await db.organizationModuleSeat.updateMany({
        where: { inviteId, state: 'RESERVED' },
        data: { state: 'RELEASED', releasedAt: new Date(), releaseCode: code },
    });
    return count;
}

/** Seats named in one statement: well under what the database takes. */
const INVITES_PER_STATEMENT = 10_000;

/** The same for every invitation a person who leaves had sent, revoked together (`sentInvitations`, `tenant-invites.ts`). */
export async function releaseReservationsOfInvitesInTx(db: PrismaTx, inviteIds: readonly string[]): Promise<void> {
    for (let at = 0; at < inviteIds.length; at += INVITES_PER_STATEMENT) {
        await db.organizationModuleSeat.updateMany({
            where: { inviteId: { in: inviteIds.slice(at, at + INVITES_PER_STATEMENT) }, state: 'RESERVED' },
            data: { state: 'RELEASED', releasedAt: new Date(), releaseCode: 'INVITE_REVOKED' },
        });
    }
}

/**
 * Claim the seats reserved for `inviteId` for the person redeeming it, in
 * the redemption's transaction, after their membership is written. A person
 * who already holds a seat of the module keeps that one, and the reservation
 * is released (`ALREADY_SEATED`). Takes no new seat: the reservation was
 * already counted.
 */
export async function claimInviteSeatsInTx(
    db: PrismaTx,
    input: { readonly inviteId: string; readonly userId: string },
): Promise<GrantedModuleId[]> {
    const reserved = await db.organizationModuleSeat.findMany({
        where: { inviteId: input.inviteId, state: 'RESERVED' },
        select: { id: true, organizationId: true, module: true },
        take: GRANTED_MODULES.length,
    });
    if (reserved.length === 0) return [];
    const ordered = GRANTED_MODULES.flatMap((m) => reserved.filter((r) => r.module === m));
    const claimed: GrantedModuleId[] = [];
    // One locked count and one read of the person's own seat per seat reserved.
    for (const seat of ordered) { // guardrail-allow: n+1 — two modules at most, each under its lock.
        const seatModule = seat.module as GrantedModuleId;
        await lockAndCountLiveSeatsInTx(db, seat.organizationId, seatModule);
        const held = await db.organizationModuleSeat.findFirst({
            where: { organizationId: seat.organizationId, module: seat.module, userId: input.userId, state: 'CLAIMED' },
            select: { id: true },
        });
        const now = new Date();
        if (held) {
            await db.organizationModuleSeat.updateMany({
                where: { id: seat.id, state: 'RESERVED' },
                data: { state: 'RELEASED', releasedAt: now, releaseCode: 'ALREADY_SEATED' },
            });
            continue;
        }
        const { count } = await db.organizationModuleSeat.updateMany({
            where: { id: seat.id, state: 'RESERVED' },
            data: { state: 'CLAIMED', userId: input.userId, claimedAt: now },
        });
        if (count === 1) claimed.push(seatModule);
    }
    return claimed;
}

// ─── The organization's console ───

export interface OrgModuleSeatRow {
    readonly id: string;
    readonly module: GrantedModuleId;
    readonly state: 'RESERVED' | 'CLAIMED';
    /** The holder of a claimed seat. */
    readonly holder: { readonly userId: string; readonly name: string | null; readonly email: string } | null;
    /** The invitation a reserved seat waits on, and until when. */
    readonly inviteId: string | null;
    readonly reservedUntil: string | null;
    readonly claimedAt: string | null;
}

export interface OrgModuleSeatSummary {
    readonly module: GrantedModuleId;
    readonly granted: boolean;
    readonly access: CommercialAccess;
    /** The seats the organization's FULL subscriptions buy; `null` is unlimited (or not held in full). */
    readonly seats: number | null;
    readonly claimed: number;
    readonly reserved: number;
}

export interface OrgModuleSeats {
    readonly modules: OrgModuleSeatSummary[];
    readonly seats: OrgModuleSeatRow[];
    /** More live seats than one read lists. */
    readonly truncated: boolean;
    readonly canManage: boolean;
}

function assertMayManageSeats(ctx: OrgContext): void {
    if (!ctx.permissions.canManageModules) {
        throw forbidden('Only an organization owner or admin can manage module seats.');
    }
}

function assertSeatModule(seatModule: GrantedModuleId): void {
    if (!SEAT_MODULES.includes(seatModule)) throw notOffered(seatModule);
}

/**
 * The organization's live seats, per module sold by the seat, with the count
 * its subscriptions buy. Reads what the last write left: a seat the sweep
 * would release still shows until the next write counts.
 */
export async function listOrganizationModuleSeats(ctx: OrgContext): Promise<OrgModuleSeats> {
    assertMayManageSeats(ctx);
    const where: Prisma.OrganizationModuleSeatWhereInput = { organizationId: ctx.organizationId, state: { in: ['RESERVED', 'CLAIMED'] } };
    // Counted apart: the list below ends at its cap, and a count must not.
    const counts = await prisma.organizationModuleSeat.groupBy({ by: ['module', 'state'], where, _count: { _all: true } });
    const countOf = (m: GrantedModuleId, state: 'RESERVED' | 'CLAIMED') => counts.find((c) => c.module === m && c.state === state)?._count._all ?? 0;
    const rows = await prisma.organizationModuleSeat.findMany({
        where,
        select: {
            id: true,
            module: true,
            state: true,
            inviteId: true,
            reservedUntil: true,
            claimedAt: true,
            user: { select: { id: true, name: true, email: true } },
        },
        orderBy: [{ module: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        take: SEAT_LIST_CAP + 1,
    });
    const truncated = rows.length > SEAT_LIST_CAP;
    const listed = rows.slice(0, SEAT_LIST_CAP);
    const modules: OrgModuleSeatSummary[] = [];
    for (const m of SEAT_MODULES) {
        // guardrail-allow: n+1 — one read of the terms per module sold by the seat, two today.
        const terms = await readModuleSeatTerms(ctx.organizationId, m);
        modules.push({
            module: m,
            granted: terms.granted,
            access: terms.access,
            seats: terms.seats,
            claimed: countOf(m, 'CLAIMED'),
            reserved: countOf(m, 'RESERVED'),
        });
    }
    return {
        modules,
        seats: listed.map((r) => ({
            id: r.id,
            module: r.module as GrantedModuleId,
            state: r.state as 'RESERVED' | 'CLAIMED',
            holder: r.user ? { userId: r.user.id, name: r.user.name, email: r.user.email } : null,
            inviteId: r.inviteId,
            reservedUntil: r.reservedUntil?.toISOString() ?? null,
            claimedAt: r.claimedAt?.toISOString() ?? null,
        })),
        truncated,
        canManage: true,
    };
}

export interface ModuleSeatCandidate {
    readonly userId: string;
    readonly name: string | null;
    readonly email: string | null;
}

export interface ModuleSeatCandidates {
    readonly module: GrantedModuleId;
    /** The people a seat of the module may go to now, by name. */
    readonly candidates: ModuleSeatCandidate[];
    /** More people than one read lists. */
    readonly truncated: boolean;
}

/**
 * The people `assignModuleSeat` would give a seat of `module` to: each ACTIVE
 * member of a live workspace of the organization in a role that reaches
 * modules (`seatHolderMembership`, the assignment's own rule), who holds no
 * claimed seat of it yet. Names and addresses are stored encrypted, so the
 * list is read by id and sorted here.
 */
export async function listModuleSeatCandidates(
    ctx: OrgContext,
    input: { readonly module: GrantedModuleId },
): Promise<ModuleSeatCandidates> {
    assertMayManageSeats(ctx);
    assertSeatModule(input.module);
    const users = await prisma.user.findMany({
        where: {
            tenantMemberships: { some: seatHolderMembership(ctx.organizationId) },
            moduleSeatsHeld: { none: { organizationId: ctx.organizationId, module: input.module, state: 'CLAIMED' } },
        },
        select: { id: true, name: true, email: true },
        orderBy: { id: 'asc' },
        take: SEAT_LIST_CAP + 1,
    });
    const truncated = users.length > SEAT_LIST_CAP;
    const candidates = users
        .slice(0, SEAT_LIST_CAP)
        .map((u) => ({ userId: u.id, name: u.name, email: u.email ?? null }))
        .sort((a, b) => (a.name ?? a.email ?? a.userId).localeCompare(b.name ?? b.email ?? b.userId));
    return { module: input.module, candidates, truncated };
}

export interface ModuleSeatChange {
    readonly seatId: string;
    readonly module: GrantedModuleId;
    readonly userId: string | null;
    readonly state: 'CLAIMED' | 'RELEASED';
    readonly changed: boolean;
}

async function auditSeatChange(
    ctx: OrgContext,
    targetUserId: string | null,
    detailsJson: Record<string, unknown>,
): Promise<void> {
    try {
        await appendOrgAuditEntry({
            organizationId: ctx.organizationId,
            actorUserId: ctx.userId,
            actorType: 'USER',
            targetUserId,
            action: 'ORG_MODULE_SEAT_CHANGED',
            detailsJson,
            requestId: ctx.requestId,
        });
    } catch (err) {
        logger.error('module-seats.audit_emit_failed', {
            component: 'module-seats',
            organizationId: ctx.organizationId,
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

/** More workspaces of one organization than one person belongs to. */
const WORKSPACES_TOLD = 500;

/**
 * Tell the module whose seat it was, in every workspace of the organization that holds
 * it and where the person is an ACTIVE member, that what they may open has changed: a
 * connection it holds open for them ends at once, not at its own next look. After the
 * commit, and whoever gives or takes the seat does not wait for it: the module does work
 * of its own in each workspace. A hint (`access-changes.ts`), which never throws.
 */
function tellOfSeatChange(seatModule: GrantedModuleId, organizationId: string, userId: string): void {
    void announceSeatChange(seatModule, userId, async () => {
        const memberships = await prisma.tenantMembership.findMany({
            where: { userId, ...seatHolderMembership(organizationId) },
            select: { tenantId: true },
            take: WORKSPACES_TOLD,
        });
        const held = await readModuleAccessByTenantIds(memberships.map((m) => m.tenantId));
        return [...held].flatMap(([tenantId, access]) => (readableModulesOf(access).includes(seatModule) ? [tenantId] : []));
    });
}

function isUniqueViolation(err: unknown): boolean {
    return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

/**
 * Give `userId` a seat of `module`. The person must be an ACTIVE member of a
 * live workspace of the organization in a role that reaches modules, and the
 * organization must hold the module in full. A person who already holds a
 * live seat of it keeps that one (`changed: false`).
 */
export async function assignModuleSeat(
    ctx: OrgContext,
    input: { readonly module: GrantedModuleId; readonly userId: string },
): Promise<ModuleSeatChange> {
    assertMayManageSeats(ctx);
    assertSeatModule(input.module);
    const terms = await readModuleSeatTerms(ctx.organizationId, input.module);
    if (!terms.granted || terms.access !== 'FULL') throw notOffered(input.module);
    const member = await prisma.tenantMembership.findFirst({
        where: { userId: input.userId, ...seatHolderMembership(ctx.organizationId) },
        select: { id: true },
    });
    if (!member) {
        throw new ConflictError('A seat goes only to an active member of a workspace of this organization.', {
            reason: MODULE_SEAT_HOLDER_NOT_MEMBER,
        });
    }

    let result: ModuleSeatChange;
    try {
        result = await prisma.$transaction(async (tx) => {
            const live = await lockAndCountLiveSeatsInTx(tx, ctx.organizationId, input.module);
            const held = await tx.organizationModuleSeat.findFirst({
                where: { organizationId: ctx.organizationId, module: input.module, userId: input.userId, state: 'CLAIMED' },
                select: { id: true },
            });
            if (held) {
                return { seatId: held.id, module: input.module, userId: input.userId, state: 'CLAIMED' as const, changed: false };
            }
            if (terms.seats !== null && live >= terms.seats) throw exhausted(input.module, terms.seats);
            const seat = await tx.organizationModuleSeat.create({
                data: {
                    organizationId: ctx.organizationId,
                    module: input.module satisfies GrantedModule,
                    state: 'CLAIMED',
                    userId: input.userId,
                    claimedAt: new Date(),
                },
                select: { id: true },
            });
            return { seatId: seat.id, module: input.module, userId: input.userId, state: 'CLAIMED' as const, changed: true };
        });
    } catch (err) {
        // Only the partial unique index can refuse here, and only when the
        // person already holds the module's seat: answer it as unchanged.
        if (!isUniqueViolation(err)) throw err;
        const held = await prisma.organizationModuleSeat.findFirst({
            where: { organizationId: ctx.organizationId, module: input.module, userId: input.userId, state: 'CLAIMED' },
            select: { id: true },
        });
        if (!held) throw err;
        return { seatId: held.id, module: input.module, userId: input.userId, state: 'CLAIMED', changed: false };
    }

    if (result.changed) {
        await auditSeatChange(ctx, input.userId, { act: 'ASSIGNED', seatId: result.seatId, module: input.module });
        tellOfSeatChange(input.module, ctx.organizationId, input.userId);
    }
    return result;
}

/**
 * Release a live seat of the organization: a claimed seat's holder loses the
 * module (keeping GRC and Audit), a reserved seat's invitation keeps no seat.
 * A seat already released is answered `changed: false`.
 */
export async function releaseModuleSeat(ctx: OrgContext, input: { readonly seatId: string }): Promise<ModuleSeatChange> {
    assertMayManageSeats(ctx);
    const seat = await prisma.organizationModuleSeat.findFirst({
        where: { id: input.seatId, organizationId: ctx.organizationId },
        select: { id: true, module: true, userId: true, state: true },
    });
    if (!seat) throw notFound('Seat not found in this organization.');
    const seatModule = seat.module as GrantedModuleId;
    const { count } = await prisma.organizationModuleSeat.updateMany({
        where: { id: seat.id, state: { in: ['RESERVED', 'CLAIMED'] } },
        data: { state: 'RELEASED', releasedAt: new Date(), releaseCode: 'RELEASED_BY_ADMIN' },
    });
    if (count === 1) {
        await auditSeatChange(ctx, seat.userId, { act: 'RELEASED', seatId: seat.id, module: seatModule, was: seat.state });
        if (seat.userId) tellOfSeatChange(seatModule, ctx.organizationId, seat.userId);
    }
    return { seatId: seat.id, module: seatModule, userId: seat.userId, state: 'RELEASED', changed: count === 1 };
}
