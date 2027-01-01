/**
 * Whether a workspace holds CRM or ERP, on the server (Inflect Business P02.1,
 * decisions D2 and D14 of `docs/inflect-business/module-contracts.md`).
 *
 * ═══ FOUR TERMS, ALL REQUIRED ═══
 *
 * A workspace holds a module only when:
 *
 *   1. the release flag names its slug (`moduleFlagAdmits`, U19: pre-release
 *      work runs behind flags in production, on internal workspaces only);
 *   2. its ORGANIZATION holds a live `OrganizationModuleGrant` for the module
 *      (U26: modules are granted to an organization and inherited by its
 *      workspaces); and
 *   3. the workspace has no `TenantModuleOptOut` for it (U26: an organization
 *      admin may switch a module off for one workspace); and
 *   4. the organization's commercial term for it is not NONE (P12.1b,
 *      `commercialTermsOf`): a live trial, a paid or overdue-in-grace
 *      subscription holds it in FULL; a lapsed trial, an overdue payment past
 *      its grace or a suspension holds it READ-ONLY; an ended one, or none on
 *      a hosted deployment, does not hold it. A self-hosted deployment with no
 *      subscription row holds it in full. The term only narrows: it never
 *      grants a module the first three terms refuse, so grace access never
 *      restores a withdrawn grant.
 *
 * ═══ READ-ONLY ═══
 *
 * A read-only module is reachable to READ and to nothing else, held three
 * ways:
 *
 *   - its keys: `withHeldModules` keeps only its `view` / `*_view` keys, so
 *     every write's `requirePermission` and usecase assert refuses;
 *   - the API gate: a request under its root that is not a GET or HEAD is a
 *     403 `MODULE_READ_ONLY`, before any handler runs;
 *   - everything that acts without a person reading (a job, the module
 *     outbox, an automation action, a public intake, booking or quote link,
 *     a background context) asks `readHeldModules` and the other FULL-only
 *     readers here, which leave it out. A read-only module's jobs pause and
 *     its outbox events are held back (`MODULE_READ_ONLY`), never replayed
 *     when the term is restored.
 *
 * A request context carries it in `heldModules` (it may read it) and in
 * `readOnlyModules`. The page gate and the data gate admit it.
 *
 * ═══ A NAMED SEAT PER PERSON (P12.1c) ═══
 *
 * Owner decision 2026-12-19: each person using CRM or ERP holds a named seat
 * of their organization (`OrganizationModuleSeat`). Where the organization's
 * FULL subscriptions buy a finite number of seats (`commercialTermsOf`'s
 * `seats`), a PERSON holds the module in full only with a CLAIMED seat that
 * ranks within that number, earliest claimed first, counting only seats whose
 * holder is still an ACTIVE member of a live workspace of the organization
 * (the seat count's own sweep rule, `organization_module_seat_count`). So a
 * capacity lowered below the seats in use takes the module from the latest
 * seats first, and gives it back as seats are released. Unlimited seats (no
 * seat count, or self-hosted with no subscription) need no seat, and a
 * read-only module needs none. A person without a seat keeps GRC and Audit,
 * and the module is `unseated`: the API gate refuses its paths with a 403
 * `MODULE_SEAT_REQUIRED`, its keys are off and its pages redirect.
 *
 * The seat is asked only where the caller names the person (`person`): a
 * session, an API key (its creator's seat), a job acting for a member, a
 * rule's actor, the navigation and a module's layout. A question about the
 * workspace alone (a job's own context, a public link's workspace, the
 * organization's console) is the workspace's, as before. This file is the
 * only one that asks who is seated
 * (`tests/guards/module-seat-single-seam.test.ts`); the table's only writer is
 * `src/app-layer/usecases/module-seats.ts`.
 *
 * A module that chooses, asks and tells people by itself asks the same question of
 * several at once, in its own transaction (`peopleWithoutSeatInTx`): somebody the module
 * is closed to is offered nowhere in it and hears nothing from it.
 *
 * The flag is asked first and with no database, so a workspace the flag does
 * not name (every workspace in production today) costs no query. A workspace
 * with no organization holds nothing: grants are given only to an
 * organization, and no grant is given to a workspace directly.
 *
 * This file is the ONLY reader of the two grant tables
 * (`tests/guards/module-grant-single-seam.test.ts`); their only writer is
 * `src/app-layer/usecases/org-module-grants.ts`. It is also the only reader
 * of `OrganizationModuleSubscription` for access
 * (`tests/guards/module-subscription-single-seam.test.ts`), whose only writer
 * is `src/app-layer/usecases/module-subscriptions.ts`. The organization console's
 * questions (which workspaces of an organization hold a module) are
 * `org-modules.server.ts`, which reads through `heldByWorkspace` here.
 *
 * Every refusal is a 404 with `MODULE_NOT_GRANTED`, so a workspace without a
 * module learns nothing about the module's routes.
 *
 * ═══ THE ORGANIZATION'S MODULE POLICY (P02.1b) ═══
 *
 * An organization in EXPLICIT mode (`Organization.modulePolicy`, decision D2)
 * reaches the Platform surfaces `src/lib/modules/policy.ts` lists and the
 * modules it holds, and nothing of GRC or Audit. This file is the server's
 * reader of the mode (the sign-in claims are the edge's): the API gate below
 * asks it for a path outside the module roots, and the `(app)` layout asks
 * `explicitPolicyRefusesPage`. The mode is read only when the path is one
 * explicit mode would refuse, so a Platform path costs nothing, and a
 * workspace with no organization is LEGACY with no read.
 *
 * ═══ ASKED ONCE FOR EACH REQUEST ═══
 *
 * One request asks what its workspace holds at several doors: when its context is
 * built, at the API gate, and at the data gate of each use case it calls. They get ONE
 * answer, read when the request came in. An API request hands it on by name: the context
 * builder passes it to `assertModuleAdmitsRequest` and keeps it with its own context
 * (`request-module-access.ts`), where `assertTenantHoldsModule` finds it. A page's layouts and
 * the page share it through React's `cache`, which lives for one render and does nothing
 * outside one. Nothing is kept from one request to the next, so a withdrawn grant or a
 * released seat counts from the next request, as before.
 */
import { oncePerRequest } from '@/lib/server/request-once';
import type { NextRequest } from 'next/server';
import type { Prisma } from '@prisma/client';
import prisma from '@/lib/prisma';
import type { PrismaTx } from '@/lib/db-context';
import { forbidden, notFound } from '@/lib/errors/types';
import { getBillingMode } from '@/lib/billing/billing-mode';
import { CONFINED_ROLES } from '@/lib/roles';
import {
    MODULE_OFFERS,
    commercialTermsOf,
    isKnownOffer,
    isCommerciallyGoverned,
    type CommercialAccess,
    type CommercialPhase,
} from '@/lib/billing/module-plans';
import {
    GRANTED_MODULES,
    MODULE_NOT_GRANTED,
    heldModuleFlagsOf,
    classifyModulePath,
    type GrantedModuleId,
    MODULE_POLICY_REVISION,
    type HeldModuleFlags,
    type ModuleJobRefusal,
} from '@/lib/modules/gate';
import { moduleFlagAdmits, moduleNamesAnyWorkspace } from '@/lib/modules/tenant-modules';
import { gateFactsOnce, type GateFacts } from '@/lib/server/gate-facts.server';
import { requestReadThatItHolds } from '@/lib/server/request-module-access';
import {
    coerceModulePolicy,
    explicitPolicyAdmitsPath,
    explicitPolicyAdmitsTenantPath,
    type ModulePolicyMode,
} from '@/lib/modules/policy';

/** The workspace facts the three terms need. */
export interface ModuleGrantTenant {
    readonly id: string;
    readonly slug: string;
    readonly organizationId: string | null;
}

interface WorkspaceRow {
    readonly id: string;
    readonly slug: string;
}

/** The refusal of a write under a read-only module's root (P12.1b). */
export const MODULE_READ_ONLY = 'MODULE_READ_ONLY';

/** The HTTP methods a read-only module admits. */
const READ_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD']);

/** The refusal of a module path to a person who holds no seat for it (P12.1c). */
export const MODULE_SEAT_REQUIRED = 'MODULE_SEAT_REQUIRED';

/** What a workspace holds of the granted modules (P12.1b). */
export interface WorkspaceModuleAccess {
    /** Held in full: every key and every path, as before P12. */
    readonly full: GrantedModuleId[];
    /** Held to read only: the organization's commercial term lapsed or is suspended. */
    readonly readOnly: GrantedModuleId[];
    /**
     * Held in full by the workspace, but not by the person asked about: the
     * organization buys a finite number of seats and this person holds none
     * within it (P12.1c). Present only when a person was named.
     */
    readonly unseated?: GrantedModuleId[];
}

/**
 * The person whose seat decides a module bought by the seat (P12.1c). A
 * question with no person is the workspace's own.
 */
export interface SeatPerson {
    readonly userId: string;
}

function noAccess(): WorkspaceModuleAccess {
    return { full: [], readOnly: [] };
}

/** The modules a workspace may read, full or read-only, in registry order. */
export function readableModulesOf(access: WorkspaceModuleAccess): GrantedModuleId[] {
    return GRANTED_MODULES.filter((m) => access.full.includes(m) || access.readOnly.includes(m));
}

/**
 * The organization's subscriptions, the columns a commercial term reads: the
 * ONE read of the table in this file (one row per offer at most). It asks for
 * one row more than this build has offers: an organization with that many has
 * an offer this build does not know, and the read must meet it and fail, not
 * leave out the one row that says a module is suspended.
 */
function readOrganizationSubscriptions(organizationId: string, db: Pick<PrismaTx, 'organizationModuleSubscription'> = prisma) {
    return db.organizationModuleSubscription.findMany({
        where: { organizationId },
        select: { offer: true, status: true, seats: true, trialEndsAt: true, graceEndsAt: true, endedAt: true, exportUntil: true },
        take: MODULE_OFFERS.length + 1,
    });
}

/**
 * The organization's commercial access to each of `modules` now (P12.1b): one
 * bounded read of its subscriptions, and none when no module is commercially
 * governed (PM is not). The deployment's billing mode decides an organization
 * with no subscription row.
 */
async function commercialAccessOf(
    organizationId: string,
    modules: readonly GrantedModuleId[],
    db?: Pick<PrismaTx, 'organizationModuleSubscription'>,
    known?: GateFacts,
): Promise<Map<GrantedModuleId, { readonly access: CommercialAccess; readonly seats: number | null }>> {
    const access = new Map<GrantedModuleId, { readonly access: CommercialAccess; readonly seats: number | null }>(
        modules.map((m) => [m, { access: 'FULL', seats: null }]),
    );
    const governed = modules.filter(isCommerciallyGoverned);
    if (governed.length === 0) return access;
    const subscriptions = known?.subscriptions ?? (await readOrganizationSubscriptions(organizationId, db));
    // The client's own read refuses an offer this build does not know; what stands in "known" was read as words.
    const unknown = subscriptions.find((s) => !isKnownOffer(s.offer));
    if (unknown) throw new Error(`module-grants: this build does not know the offer ${unknown.offer}`);
    for (const term of commercialTermsOf(subscriptions, new Date(), getBillingMode(), governed)) {
        access.set(term.module, { access: term.access, seats: term.access === 'FULL' ? term.seats : null });
    }
    return access;
}

/** The workspaces' access and the organization's finite seat counts, read together. */
interface OrganizationAccess {
    readonly byWorkspace: Map<string, WorkspaceModuleAccess>;
    /** Each module held in full whose subscriptions buy a finite number of seats. */
    readonly seatCapacity: Map<GrantedModuleId, number>;
}

/**
 * What each workspace holds of `modules`, for workspaces of ONE organization:
 * the four terms above. Three bounded reads at most: the organization's live
 * grants, its subscriptions (only for a granted, commercially governed
 * module), then the opt-outs of the workspaces the flag names. A workspace
 * the flag names for nothing is never asked about.
 */
export async function accessByWorkspace(
    organizationId: string,
    workspaces: readonly WorkspaceRow[],
    modules: readonly GrantedModuleId[] = GRANTED_MODULES,
): Promise<Map<string, WorkspaceModuleAccess>> {
    return (await organizationAccessOf(organizationId, workspaces, modules)).byWorkspace;
}

async function organizationAccessOf(
    organizationId: string,
    workspaces: readonly WorkspaceRow[],
    modules: readonly GrantedModuleId[] = GRANTED_MODULES,
    known?: GateFacts,
): Promise<OrganizationAccess> {
    const access = new Map<string, WorkspaceModuleAccess>(workspaces.map((w) => [w.id, noAccess()]));
    const seatCapacity = new Map<GrantedModuleId, number>();
    const result: OrganizationAccess = { byWorkspace: access, seatCapacity };
    const flagged = modules.filter((m) => workspaces.some((w) => moduleFlagAdmits(m, w.slug)));
    if (flagged.length === 0) return result;

    const grants = known
        ? known.granted.map((module) => ({ module }))
        : await prisma.organizationModuleGrant.findMany({
              where: { organizationId, revokedAt: null, module: { in: [...flagged] } },
              select: { module: true },
              take: GRANTED_MODULES.length,
          });
    const granted = flagged.filter((m) => grants.some((g) => g.module === m));
    if (granted.length === 0) return result;

    const commercial = await commercialAccessOf(organizationId, granted, undefined, known);
    const accessOf = (m: GrantedModuleId): CommercialAccess => commercial.get(m)?.access ?? 'NONE';
    const usable = granted.filter((m) => accessOf(m) !== 'NONE');
    if (usable.length === 0) return result;
    for (const m of usable) {
        const seats = commercial.get(m)?.seats ?? null;
        if (accessOf(m) === 'FULL' && seats !== null) seatCapacity.set(m, seats);
    }

    const asked = workspaces.filter((w) => usable.some((m) => moduleFlagAdmits(m, w.slug)));
    const optOuts = known
        ? known.optedOut.flatMap((module) => asked.map((w) => ({ tenantId: w.id, module })))
        : await prisma.tenantModuleOptOut.findMany({
              where: { tenantId: { in: asked.map((w) => w.id) }, module: { in: [...usable] } },
              select: { tenantId: true, module: true },
              take: asked.length * usable.length,
          });
    const optedOut = new Set(optOuts.map((o) => `${o.module}:${o.tenantId}`));
    for (const w of asked) {
        const held = usable.filter((m) => moduleFlagAdmits(m, w.slug) && !optedOut.has(`${m}:${w.id}`));
        access.set(w.id, {
            full: held.filter((m) => accessOf(m) === 'FULL'),
            readOnly: held.filter((m) => accessOf(m) === 'READ_ONLY'),
        });
    }
    return result;
}

/**
 * Of `people`, those who hold one of the `seats` seats of `seatModule` the organization
 * of workspace `tenantId` buys: the one place a seat's rank is asked, and the database's
 * to say (`organization_module_seated_people`, migration `20270325100000`). Earliest
 * claimed first, the seat's id breaking a tie, counting only the seats whose holder is
 * still an ACTIVE member of a live workspace of the organization, so the answer is the
 * same on every read. SECURITY DEFINER, so a transaction bound to one workspace gets the
 * same answer as the module gate.
 */
async function seatedAmong(
    db: Pick<PrismaTx, '$queryRaw'>,
    tenantId: string,
    seatModule: GrantedModuleId,
    seats: number,
    people: readonly string[],
): Promise<Set<string>> {
    const rows = await db.$queryRaw<Array<{ userId: string }>>`
        SELECT organization_module_seated_people(${tenantId}, ${seatModule}, ${seats}::int, ${[...people]}::text[]) AS "userId"`;
    return new Set(rows.map((r) => r.userId));
}

/**
 * The modules of `full` that `person` does not hold a seat for in workspace
 * `tenantId`, among those its organization buys a finite number of seats of
 * (P12.1c): one read per such module.
 */
async function unseatedModulesOf(
    tenantId: string,
    person: SeatPerson,
    full: readonly GrantedModuleId[],
    seatCapacity: ReadonlyMap<GrantedModuleId, number>,
): Promise<GrantedModuleId[]> {
    const unseated: GrantedModuleId[] = [];
    for (const m of full) {
        const seats = seatCapacity.get(m);
        if (seats === undefined) continue;
        // guardrail-allow: n+1 — at most one read per module the organization buys by the seat (three modules).
        if (!(await seatedAmong(prisma, tenantId, m, seats, [person.userId])).has(person.userId)) unseated.push(m);
    }
    return unseated;
}

/**
 * Of `people`, those for whom `seatModule` is closed in workspace `tenantId` because its
 * organization buys a finite number of seats and they hold none within it (module map,
 * 8.1d). For a module that chooses, asks and tells people by itself, in its own
 * transaction: a person it is closed to can open none of it. Empty, and read from nothing,
 * while no subscription governs the module; empty where seats are unlimited and where the
 * module is held read-only or not at all, which `readModuleAccess` says of everybody.
 *
 * Whoever needs no seat (a project's guest) is the caller's to leave out.
 */
export async function peopleWithoutSeatInTx(
    db: PrismaTx,
    tenantId: string,
    seatModule: GrantedModuleId,
    people: readonly string[],
): Promise<Set<string>> {
    if (people.length === 0 || !isCommerciallyGoverned(seatModule)) return new Set();
    const tenant = await db.tenant.findUnique({ where: { id: tenantId }, select: { organizationId: true } });
    if (!tenant?.organizationId) return new Set();
    const terms = (await commercialAccessOf(tenant.organizationId, [seatModule], db)).get(seatModule);
    if (!terms || terms.access !== 'FULL' || terms.seats === null) return new Set();
    const seated = await seatedAmong(db, tenantId, seatModule, terms.seats, people);
    return new Set(people.filter((id) => !seated.has(id)));
}

/**
 * Whether the person is a guest of the workspace's projects, who reaches the
 * Islestone module without a seat (decision 860, as `seatHolderMembership` below).
 * Asked only of a person who holds none where the module is sold by the seat.
 */
async function isGuestOfProjects(tenantId: string, person: SeatPerson): Promise<boolean> {
    const membership = await prisma.tenantMembership.findUnique({ where: { tenantId_userId: { tenantId, userId: person.userId } }, select: { role: true } });
    return membership?.role === 'PROJECT_GUEST';
}

/** What the number of a workspace's guests is limited by (module map, 8.4g). */
export interface GuestTerms {
    /** The seats the organization pays for in the module; null: it does not buy it by the seat. */
    readonly seats: number | null;
    /** Guests and waiting invitations of the organization's other workspaces, which share those seats; 0 where nothing is bought by the seat. */
    readonly elsewhere: number;
}

/**
 * The seats are the organization's, so its other workspaces' guests count against them
 * too: as a number and nothing else. Two workspaces that let somebody in at the same
 * moment may go one over; within one the count is exact (`countGuestsHere` of
 * `usecases/module-guests.ts`, under its caller's lock).
 */
export async function readGuestSeatTerms(tenantId: string, now: Date): Promise<GuestTerms> {
    const { organizationId } = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { organizationId: true } });
    const seats = organizationId ? (await readModuleSeatTerms(organizationId, 'PM')).seats : null;
    if (seats === null || !organizationId) return { seats: null, elsewhere: 0 };
    const others = { tenantId: { not: tenantId }, tenant: { organizationId, deletedAt: null }, role: { equals: 'PROJECT_GUEST' as const } };
    const there = await prisma.tenantMembership.count({ where: others });
    return { seats, elsewhere: there + (await prisma.tenantInvite.count({ where: { ...others, acceptedAt: null, revokedAt: null, expiresAt: { gt: now } } })) };
}

/**
 * A membership that keeps a seat: ACTIVE, in a live workspace of the
 * organization, and not a confined role's (an External auditor or a Client
 * reaches no module; a project's guest costs no seat, owner decision 860, module
 * map 8.4f). The same rule as the seat
 * count's sweep, `organization_module_seat_count`.
 */
export function seatHolderMembership(organizationId: string) {
    return {
        status: 'ACTIVE' as const,
        role: { notIn: [...CONFINED_ROLES] },
        tenant: { organizationId, deletedAt: null },
    };
}

/**
 * The organization's seat terms for `seatModule`, for the seat writer
 * (`usecases/module-seats.ts`): whether it is offered by the seat at all (a
 * commercially governed module granted to the organization), the commercial
 * access now, and the seats its FULL subscriptions buy (`null`: unlimited, or
 * not held in full). The release flag is not asked: a seat is the
 * organization's, not a workspace's.
 */
export async function readModuleSeatTerms(
    organizationId: string,
    seatModule: GrantedModuleId,
): Promise<{ readonly granted: boolean; readonly access: CommercialAccess; readonly seats: number | null }> {
    if (!isCommerciallyGoverned(seatModule)) return { granted: false, access: 'NONE', seats: null };
    const grant = await prisma.organizationModuleGrant.findFirst({
        where: { organizationId, revokedAt: null, module: seatModule },
        select: { id: true },
    });
    if (!grant) return { granted: false, access: 'NONE', seats: null };
    const term = (await commercialAccessOf(organizationId, [seatModule])).get(seatModule) ?? {
        access: 'NONE' as const,
        seats: null,
    };
    return { granted: true, access: term.access, seats: term.seats };
}

/** Every module the organization holds a live grant for, PM included, whatever its term or release flag. */
export async function readOrganizationLiveGrants(organizationId: string): Promise<GrantedModuleId[]> {
    const grants = await prisma.organizationModuleGrant.findMany({
        where: { organizationId, revokedAt: null },
        select: { module: true },
        take: GRANTED_MODULES.length,
    });
    return GRANTED_MODULES.filter((m) => grants.some((g) => g.module === m));
}

/**
 * The commercially governed modules the platform operator has granted to the
 * organization now (revoked grants left out), for the organization's plans
 * and the owner's trial (`usecases/module-subscriptions.ts`, P12.2d): a trial
 * of an offer is taken only where every module of it is granted, since the
 * term never grants. The release flag is not asked: a plan is the
 * organization's, not a workspace's.
 */
export async function readOrganizationGrantedModules(organizationId: string): Promise<GrantedModuleId[]> {
    return (await readOrganizationLiveGrants(organizationId)).filter(isCommerciallyGoverned);
}

/**
 * Since when a workspace has had a module, for the time to its first use (Islestone
 * 8.2): the day its organization was granted it, or the day the workspace was made
 * where that is later. Null where the organization holds no live grant. It decides
 * no access.
 */
export async function readModuleHeldSince(tenantId: string, moduleId: GrantedModuleId): Promise<Date | null> {
    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { createdAt: true, organizationId: true } });
    if (!tenant?.organizationId) return null;
    const grant = await prisma.organizationModuleGrant.findFirst({
        where: { organizationId: tenant.organizationId, revokedAt: null, module: moduleId },
        select: { grantedAt: true },
    });
    if (!grant) return null;
    return grant.grantedAt > tenant.createdAt ? grant.grantedAt : tenant.createdAt;
}

/** Why a workspace's owner may not export a module's records now (P12.2a). */
export type ModuleExportRefusal =
    | 'MODULE_EXPORT_NOT_RELEASED'
    | 'MODULE_EXPORT_NOT_GRANTED'
    | 'MODULE_EXPORT_WINDOW_CLOSED';

export type ModuleExportStanding =
    | {
          readonly open: true;
          readonly phase: CommercialPhase;
          /** In the exit window after an end: when it closes. */
          readonly until?: Date;
      }
    | { readonly open: false; readonly reason: ModuleExportRefusal };

/**
 * Whether a workspace's owner may export a module's records now (P12.2a).
 *
 * Open while the module is released for the workspace, the organization's
 * grant stands, and its commercial term is FULL, READ_ONLY, or ENDED inside
 * the exit window (`exportOpen`). A revoked grant closes it at once: the
 * export follows a commercial end, never a withdrawal. A workspace's own
 * opt-out does not close it: the records are the workspace's, and switching a
 * module off is not giving them up. A module not sold by the module (PM) has no
 * term, so its grant alone decides, and once it is sold its term does.
 */
export async function readModuleExportStanding(
    tenantId: string,
    moduleId: GrantedModuleId,
): Promise<ModuleExportStanding> {
    const tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { slug: true, organizationId: true, deletedAt: true },
    });
    if (!tenant || tenant.deletedAt) return { open: false, reason: 'MODULE_EXPORT_NOT_GRANTED' };
    if (!moduleFlagAdmits(moduleId, tenant.slug)) return { open: false, reason: 'MODULE_EXPORT_NOT_RELEASED' };
    if (!tenant.organizationId) return { open: false, reason: 'MODULE_EXPORT_NOT_GRANTED' };
    const grant = await prisma.organizationModuleGrant.findFirst({
        where: { organizationId: tenant.organizationId, revokedAt: null, module: moduleId },
        select: { id: true },
    });
    if (!grant) return { open: false, reason: 'MODULE_EXPORT_NOT_GRANTED' };
    const subscriptions = await readOrganizationSubscriptions(tenant.organizationId);
    const [term] = commercialTermsOf(subscriptions, new Date(), getBillingMode(), [moduleId]);
    if (term && term.access !== 'NONE') return { open: true, phase: term.phase };
    if (term?.exportOpen) {
        // The plans that covered it have all ended: the last of their windows is the module's.
        const ends = subscriptions.flatMap((s) => (s.exportUntil && term.decidedBy.some((o) => o === s.offer) ? [s.exportUntil.getTime()] : []));
        return { open: true, phase: term.phase, until: new Date(Math.max(...ends)) };
    }
    return { open: false, reason: 'MODULE_EXPORT_WINDOW_CLOSED' };
}

/** A live workspace of one organization, as a module's term notices reach it (P12.2c). */
export interface ModuleTermAudienceWorkspace {
    readonly id: string;
    readonly slug: string;
    /** The modules released to the workspace and granted to its organization. */
    readonly granted: readonly GrantedModuleId[];
    /** Of `granted`, the ones the workspace switched off. */
    readonly optedOut: readonly GrantedModuleId[];
}

/** The most workspaces of one organization a term notice is sent to in one pass. */
export const MODULE_TERM_AUDIENCE_WORKSPACE_CAP = 500;

/**
 * Where a module's term notices go in one organization (P12.2c): its live
 * workspaces, oldest first, each with the modules of `modules` released to it
 * AND granted to the organization, and which of those it switched off. The
 * commercial term is deliberately not asked: the notice is ABOUT the term,
 * so it goes where the module was given whatever the term now says. A
 * workspace with nothing granted is left out. Read here, beside the gate,
 * because this file is the one reader of the grant and opt-out tables.
 */
export async function readModuleTermAudience(
    organizationId: string,
    modules: readonly GrantedModuleId[],
): Promise<{ readonly workspaces: ModuleTermAudienceWorkspace[]; readonly truncated: boolean }> {
    if (modules.length === 0) return { workspaces: [], truncated: false };
    const grants = await prisma.organizationModuleGrant.findMany({
        where: { organizationId, revokedAt: null, module: { in: [...modules] } },
        select: { module: true },
        take: GRANTED_MODULES.length,
    });
    const granted = modules.filter((m) => grants.some((g) => g.module === m));
    if (granted.length === 0) return { workspaces: [], truncated: false };

    const rows = await prisma.tenant.findMany({
        where: { organizationId, deletedAt: null },
        select: { id: true, slug: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: MODULE_TERM_AUDIENCE_WORKSPACE_CAP + 1,
    });
    const truncated = rows.length > MODULE_TERM_AUDIENCE_WORKSPACE_CAP;
    const released = rows
        .slice(0, MODULE_TERM_AUDIENCE_WORKSPACE_CAP)
        .map((w) => ({ ...w, granted: granted.filter((m) => moduleFlagAdmits(m, w.slug)) }))
        .filter((w) => w.granted.length > 0);
    if (released.length === 0) return { workspaces: [], truncated };

    const optOuts = await prisma.tenantModuleOptOut.findMany({
        where: { tenantId: { in: released.map((w) => w.id) }, module: { in: [...granted] } },
        select: { tenantId: true, module: true },
        take: released.length * granted.length,
    });
    const optedOut = new Set(optOuts.map((o) => `${o.module}:${o.tenantId}`));
    return {
        workspaces: released.map((w) => ({
            id: w.id,
            slug: w.slug,
            granted: w.granted,
            optedOut: w.granted.filter((m) => optedOut.has(`${m}:${w.id}`)),
        })),
        truncated,
    };
}

/**
 * The modules each workspace holds IN FULL, for workspaces of ONE
 * organization. A read-only module is left out: every caller of this one acts
 * (a job, the outbox, the organization's console), and nothing acts on a
 * read-only module.
 */
export async function heldByWorkspace(
    organizationId: string,
    workspaces: readonly WorkspaceRow[],
    modules: readonly GrantedModuleId[] = GRANTED_MODULES,
): Promise<Map<string, GrantedModuleId[]>> {
    const access = await accessByWorkspace(organizationId, workspaces, modules);
    return new Map([...access].map(([id, a]) => [id, a.full]));
}

/**
 * What the workspace holds of the granted modules, full and read-only. With a
 * `person`, what that person holds there (P12.1c): a module the organization
 * buys by the seat moves from `full` to `unseated` when they hold no seat
 * within the count. `known` are the facts a context builder read already.
 */
export async function readModuleAccess(tenant: ModuleGrantTenant, person?: SeatPerson, known?: GateFacts): Promise<WorkspaceModuleAccess> {
    if (!tenant.organizationId) return noAccess();
    if (!GRANTED_MODULES.some((m) => moduleFlagAdmits(m, tenant.slug))) return noAccess();
    if (person && known) return accessOfPerson(tenant.id, tenant.slug, tenant.organizationId, person, known);
    return accessOnce(tenant.id, tenant.slug, tenant.organizationId, person?.userId ?? null);
}

/** `readModuleAccess`'s reads, by plain values so that one render, or one request of several reads, asks them once. */
const accessOnce = oncePerRequest(
    async (tenantId: string, slug: string, organizationId: string, userId: string | null): Promise<WorkspaceModuleAccess> => {
        if (userId !== null) return accessOfPerson(tenantId, slug, organizationId, { userId }, await gateFactsOnce(tenantId, organizationId, userId));
        return (await organizationAccessOf(organizationId, [{ id: tenantId, slug }])).byWorkspace.get(tenantId) ?? noAccess();
    },
);

async function accessOfPerson(tenantId: string, slug: string, organizationId: string, person: SeatPerson, known: GateFacts): Promise<WorkspaceModuleAccess> {
    const { byWorkspace, seatCapacity } = await organizationAccessOf(organizationId, [{ id: tenantId, slug }], GRANTED_MODULES, known);
    const access = byWorkspace.get(tenantId) ?? noAccess();
    const without = await unseatedModulesOf(tenantId, person, access.full, seatCapacity);
    const unseated = without.includes('PM') && (await isGuestOfProjects(tenantId, person)) ? without.filter((m) => m !== 'PM') : without;
    return { full: access.full.filter((m) => !unseated.includes(m)), readOnly: access.readOnly, unseated };
}

/**
 * The granted modules the workspace holds IN FULL, in registry order: what
 * anything that acts asks (a job, an automation action, a public link, a
 * background context). A read-only module is not among them. With a
 * `person`, only those the person holds a seat for where seats are counted
 * (P12.1c).
 */
export async function readHeldModules(tenant: ModuleGrantTenant, person?: SeatPerson): Promise<GrantedModuleId[]> {
    return (await readModuleAccess(tenant, person)).full;
}

/**
 * The granted modules a workspace known only by its id holds: the question a
 * background job asks, which has a tenant id and nothing else (P02.3). No read
 * at all while the release flag names no workspace for any module. A
 * soft-deleted or unknown workspace holds nothing.
 */
export async function readHeldModulesById(tenantId: string): Promise<GrantedModuleId[]> {
    return (await readModuleAccessById(tenantId)).full;
}

/** What a workspace known only by its id holds, full and read-only (P12.1b). */
export async function readModuleAccessById(tenantId: string): Promise<WorkspaceModuleAccess> {
    if (!GRANTED_MODULES.some((m) => moduleNamesAnyWorkspace(m))) return noAccess();
    const row = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { id: true, slug: true, organizationId: true, deletedAt: true },
    });
    if (!row || row.deletedAt) return noAccess();
    return readModuleAccess(row);
}

export type ModuleJobAdmission =
    | { readonly admitted: true; readonly heldModules: GrantedModuleId[] }
    | { readonly admitted: false; readonly reason: ModuleJobRefusal };

/**
 * The held modules of many workspaces at once, for a job that reads across
 * workspaces (P02.3): one read of the workspaces, then `heldByWorkspace` per
 * organization. No read at all while the release flag names no workspace. A
 * soft-deleted or unknown workspace holds nothing.
 */
export async function readHeldModulesByTenantIds(
    tenantIds: readonly string[],
): Promise<Map<string, GrantedModuleId[]>> {
    const access = await readModuleAccessByTenantIds(tenantIds);
    return new Map([...access].map(([id, a]) => [id, a.full]));
}

/** What many workspaces hold, full and read-only, for a job across workspaces (P12.1b). */
export async function readModuleAccessByTenantIds(
    tenantIds: readonly string[],
): Promise<Map<string, WorkspaceModuleAccess>> {
    const ids = [...new Set(tenantIds)];
    const held = new Map<string, WorkspaceModuleAccess>(ids.map((id) => [id, noAccess()]));
    if (ids.length === 0 || !GRANTED_MODULES.some((m) => moduleNamesAnyWorkspace(m))) return held;
    const rows = await prisma.tenant.findMany({
        where: { id: { in: ids }, deletedAt: null },
        select: { id: true, slug: true, organizationId: true },
        take: ids.length,
    });
    const byOrganization = new Map<string, WorkspaceRow[]>();
    for (const row of rows) {
        if (!row.organizationId) continue;
        byOrganization.set(row.organizationId, [...(byOrganization.get(row.organizationId) ?? []), row]);
    }
    for (const [organizationId, workspaces] of byOrganization) {
        for (const [id, access] of await accessByWorkspace(organizationId, workspaces)) held.set(id, access);
    }
    return held;
}

/**
 * Keep the rows a cross-workspace job may act on: every legacy row (no
 * module), and a module's row only where its workspace holds that module now
 * (P02.3). For a job that reads the task engine through the owning client,
 * which the row policy does not bind (the deadline monitor). A row that names
 * a module the registry does not know is dropped.
 */
export async function keepRowsOfHeldModules<T extends { readonly tenantId: string; readonly sourceModule: string | null }>(
    rows: readonly T[],
): Promise<T[]> {
    const tenantsWithModuleRows = rows.filter((r) => r.sourceModule !== null).map((r) => r.tenantId);
    if (tenantsWithModuleRows.length === 0) return [...rows];
    const held = await readHeldModulesByTenantIds(tenantsWithModuleRows);
    return rows.filter(
        (r) => r.sourceModule === null || (held.get(r.tenantId) ?? []).some((m) => m === r.sourceModule),
    );
}

/**
 * Whether a job of `owner` may run for the workspace its payload names,
 * decided when the job RUNS, not when it was queued (P02.3): a grant
 * withdrawn, or a workspace opted out, while the job waited in the queue
 * stops it. The payload's `tenantId` names the workspace; anything that is
 * not a non-empty string is no workspace, and a module job with no workspace
 * is refused rather than run for every workspace. A payload's
 * `policyRevision` (the module outbox writes one, P02.3b) above this build's
 * `MODULE_POLICY_REVISION` is refused first, as `NEWER_POLICY`: the work was
 * written under rules this worker does not know, so a newer worker runs it.
 * A module the workspace holds only read-only is refused as
 * `MODULE_READ_ONLY` (P12.1b), and one whose dispatch is held after a
 * restore as `DISPATCH_HELD` (P13.2a).
 */
export async function readModuleJobAdmission(owner: GrantedModuleId, payload: unknown): Promise<ModuleJobAdmission> {
    const fields = payload && typeof payload === 'object' ? (payload as Readonly<Record<string, unknown>>) : {};
    // Work written under newer module rules than this build enforces (a module
    // event names the writer's revision) waits for a worker that knows them
    // (P02.3b). Asked first: an older build must not decide it at all.
    const revision = fields.policyRevision;
    if (typeof revision === 'number' && revision > MODULE_POLICY_REVISION) {
        return { admitted: false, reason: 'NEWER_POLICY' };
    }
    const tenantId = fields.tenantId;
    if (typeof tenantId !== 'string' || tenantId.trim() === '') return { admitted: false, reason: 'NO_TENANT' };
    const access = await readModuleAccessById(tenantId);
    if (access.full.includes(owner)) {
        // A module held after a database restore does nothing until its checks
        // release it (P13.2a): the job is paused and its event stays
        // unconsumed, so the release queues it again.
        const held = await prisma.moduleDispatchHold.findFirst({
            where: { tenantId, module: owner, releasedAt: null },
            select: { id: true },
        });
        if (held) return { admitted: false, reason: 'DISPATCH_HELD' };
        return { admitted: true, heldModules: access.full };
    }
    // A read-only module's work waits (P12.1b): a job acts, and nothing acts
    // on a module the workspace may only read.
    return { admitted: false, reason: access.readOnly.includes(owner) ? 'MODULE_READ_ONLY' : 'MODULE_NOT_HELD' };
}

/**
 * The modules the workspace's pages show, in the shape the tenant context
 * carries: every module it may read, read-only included, so a lapsed module's
 * navigation stays and its pages open to read (P12.1b).
 */
export async function readHeldModuleFlags(tenant: ModuleGrantTenant, person?: SeatPerson): Promise<HeldModuleFlags> {
    return heldModuleFlagsOf(readableModulesOf(await readModuleAccess(tenant, person)));
}

/** Whether the workspace holds `module` IN FULL. The flag is asked before any read. */
export async function tenantHoldsModule(tenant: ModuleGrantTenant, module: GrantedModuleId): Promise<boolean> {
    if (!moduleFlagAdmits(module, tenant.slug)) return false;
    return (await readHeldModules(tenant)).includes(module);
}

/** Whether the workspace (or, named, the person there) may read `module`: held in full or read-only. */
export async function tenantMayReadModule(
    tenant: ModuleGrantTenant,
    module: GrantedModuleId,
    person?: SeatPerson,
): Promise<boolean> {
    if (!moduleFlagAdmits(module, tenant.slug)) return false;
    const access = await readModuleAccess(tenant, person);
    return access.full.includes(module) || access.readOnly.includes(module);
}

/**
 * Whether the live workspace whose URL slug is `tenantSlug` may read
 * `module`, full or read-only: the question a module's own layout asks, which
 * knows only the slug. A page only reads; its writes go through the API gate
 * and the module's keys. A soft-deleted or unknown workspace reads nothing.
 */
export async function tenantSlugMayReadModule(
    tenantSlug: string,
    module: GrantedModuleId,
    person?: SeatPerson,
): Promise<boolean> {
    if (!moduleFlagAdmits(module, tenantSlug)) return false;
    const row = await prisma.tenant.findUnique({
        where: { slug: tenantSlug },
        select: { id: true, slug: true, organizationId: true, deletedAt: true },
    });
    if (!row || row.deletedAt) return false;
    return tenantMayReadModule(row, module, person);
}

/**
 * The module policy of the organization a workspace belongs to. No
 * organization is LEGACY, with no read. An organization named but not read
 * (deleted under the request) is EXPLICIT: the narrower mode, so a read that
 * fails to find the row never widens what is reachable.
 */
export async function readTenantModulePolicy(
    tenant:
        | { readonly organizationId: string | null | undefined }
        | { readonly tenantSlug: string }
        | { readonly tenantId: string },
): Promise<ModulePolicyMode> {
    if ('organizationId' in tenant) return tenant.organizationId ? organizationPolicyOnce(tenant.organizationId) : 'LEGACY';
    const row = await prisma.tenant.findUnique({
        where: 'tenantSlug' in tenant ? { slug: tenant.tenantSlug } : { id: tenant.tenantId },
        select: { organizationId: true, organization: { select: { modulePolicy: true } } },
    });
    if (!row?.organizationId) return 'LEGACY';
    return row.organization ? coerceModulePolicy(row.organization.modulePolicy) : 'EXPLICIT';
}

/** One organization's mode, asked once for each render. */
const organizationPolicyOnce = oncePerRequest(async (organizationId: string): Promise<ModulePolicyMode> => {
    const org = await prisma.organization.findUnique({ where: { id: organizationId }, select: { modulePolicy: true } });
    return org ? coerceModulePolicy(org.modulePolicy) : 'EXPLICIT';
});

/**
 * The page gate for the `(app)` layout: whether the workspace's organization
 * is in EXPLICIT mode and the page is one that mode does not reach. A page
 * explicit mode admits (and a module page, which the module gate decides) is
 * never read about. A missing path is judged as the edition judges it: it
 * cannot be shown to be a Platform page, so an explicit workspace is refused.
 */
export async function explicitPolicyRefusesPage(
    tenantSlug: string,
    pathname: string | null | undefined,
): Promise<boolean> {
    if (pathname && explicitPolicyAdmitsTenantPath(pathname)) return false;
    return (await readTenantModulePolicy({ tenantSlug })) === 'EXPLICIT';
}

/**
 * The API gate: refuse a request under a module root the workspace does not
 * hold, as a 404 (`MODULE_NOT_GRANTED`). Called by the context builders for a
 * session and for an API key alike, BEFORE the edition gate. `tenant` is the
 * workspace the context resolved, which must also be the one the path names:
 * a key or a session for one workspace never reaches another's module. A
 * module root outside the workspace tree, or a path that cannot be read, is
 * refused whatever the grants say. A call with no request is a server
 * component's, whose page the layouts have already judged.
 *
 * A path outside the module roots is refused the same way when the
 * workspace's organization is in EXPLICIT mode and the path is not a Platform
 * surface (P02.1b): a CRM-only workspace inherits nothing of GRC, whatever
 * its edition admits. The mode is read only for a path explicit mode would
 * refuse.
 *
 * A module the workspace holds READ-ONLY (P12.1b) admits a GET or HEAD under
 * its root, and refuses any other method as a 403 `MODULE_READ_ONLY`: the
 * workspace knows the module, so a 404 would mislead it.
 *
 * A module the workspace holds but the `person` holds no seat for (P12.1c)
 * is refused as a 403 `MODULE_SEAT_REQUIRED`, every method: the workspace
 * knows the module, and the person is told what they lack.
 *
 * `known` is what this very request has just read of `tenant` for `person`, building its
 * context; without it the gate reads.
 */
export async function assertModuleAdmitsRequest(
    tenant: ModuleGrantTenant,
    req: NextRequest | undefined,
    person?: SeatPerson,
    known?: WorkspaceModuleAccess,
): Promise<void> {
    if (!req) return;
    const pathname = new URL(req.url).pathname;
    const path = classifyModulePath(pathname);
    if (path.kind === 'outside') {
        if (
            tenant.organizationId &&
            !explicitPolicyAdmitsPath(pathname) &&
            (await readTenantModulePolicy({ organizationId: tenant.organizationId })) === 'EXPLICIT'
        ) {
            throw notFound('Not Found', { reason: MODULE_NOT_GRANTED });
        }
        return;
    }
    const refuse = () => notFound('Not Found', { reason: MODULE_NOT_GRANTED });
    if (path.kind !== 'module' || path.tenantSlug.toLowerCase() !== tenant.slug.toLowerCase()) throw refuse();
    if (!moduleFlagAdmits(path.module, tenant.slug)) throw refuse();
    const access = known ?? (await readModuleAccess(tenant, person));
    if (access.full.includes(path.module)) return;
    if (access.unseated?.includes(path.module)) {
        throw forbidden('You do not hold a seat for this module. Ask an organization owner or admin for one.', {
            reason: MODULE_SEAT_REQUIRED,
        });
    }
    if (!access.readOnly.includes(path.module)) throw refuse();
    // Read-only (P12.1b): the module's data may be read and nothing else, so
    // a write is refused here, before any handler, as well as by its keys.
    if (READ_METHODS.has(req.method.toUpperCase())) return;
    throw forbidden('This module is read-only for this workspace.', { reason: MODULE_READ_ONLY });
}

/**
 * The data gate: every read or write of a module's data asks this first, so a
 * module's data is never loaded for a workspace that does not hold it,
 * whatever path, page or job reached the usecase. A read-only module passes
 * it (P12.1b): its data may be read, and a write is refused by the module's
 * keys, which `withHeldModules` keeps only to read, and by the API gate. The context's slug is asked
 * of the flag first, with no read; the workspace row is then read by the
 * context's id, and its own slug and organization decide. A context with no
 * workspace holds nothing. Refuses as the API gate does: a 404,
 * `MODULE_NOT_GRANTED`.
 *
 * A context that has just read the answer itself is not read about again
 * (`keepModuleAccess`), and only when that answer is yes.
 */
export async function assertTenantHoldsModule(
    ctx: { readonly tenantId?: string | null; readonly tenantSlug?: string | null },
    module: GrantedModuleId,
): Promise<void> {
    const refuse = () => notFound('Not Found', { reason: MODULE_NOT_GRANTED });
    if (!ctx.tenantId || !moduleFlagAdmits(module, ctx.tenantSlug)) throw refuse();
    if (requestReadThatItHolds(ctx, module)) return;
    const row = await prisma.tenant.findUnique({
        where: { id: ctx.tenantId },
        select: { id: true, slug: true, organizationId: true, deletedAt: true },
    });
    if (!row || row.deletedAt || !(await tenantMayReadModule(row, module))) throw refuse();
}

/** At most this many workspaces a module's nightly jobs are enqueued for in one pass. */
export const MODULE_WORKSPACES_TAKE = 5000;

/**
 * The live workspaces that hold `module` now, ids in order (Islestone module
 * A2d): the organizations with a live grant, their live workspaces, then each
 * workspace's own answer (the release flag and its opt-out). No read at all
 * while the release flag names no workspace. Bounded; a pass past the bound
 * reports `truncated`, never a silent cut.
 */
export async function listWorkspacesHoldingModule(module: GrantedModuleId): Promise<{ tenantIds: string[]; truncated: boolean }> {
    if (!moduleNamesAnyWorkspace(module)) return { tenantIds: [], truncated: false };
    const grants = await prisma.organizationModuleGrant.findMany({
        where: { module, revokedAt: null },
        select: { organizationId: true },
        take: MODULE_WORKSPACES_TAKE,
    });
    if (grants.length === 0) return { tenantIds: [], truncated: false };
    const rows = await prisma.tenant.findMany({
        where: { organizationId: { in: grants.map((g) => g.organizationId) }, deletedAt: null },
        orderBy: { id: 'asc' },
        take: MODULE_WORKSPACES_TAKE + 1,
        select: { id: true },
    });
    const truncated = rows.length > MODULE_WORKSPACES_TAKE;
    const held = await readHeldModulesByTenantIds(rows.slice(0, MODULE_WORKSPACES_TAKE).map((r) => r.id));
    return { tenantIds: [...held].filter(([, modules]) => modules.includes(module)).map(([id]) => id).sort(), truncated };
}

/**
 * The workspaces a scheduled GRC job covers: every one but those whose
 * organization is in EXPLICIT mode. Spread into a `Tenant` where, or used as
 * the `tenant` relation's.
 */
export const COMPLIANCE_WORKSPACE_WHERE = {
    OR: [{ organizationId: null }, { organization: { modulePolicy: 'LEGACY' } }],
} satisfies Prisma.TenantWhereInput;
