/**
 * The scale seed's work items (Islestone module A2b; Islestone's
 * `scripts/seed-scale/`, its Hardening H2a, same licensor; the rows are this
 * module's shape).
 *
 * The configuration goes through the usecases as the workspace's owner (the
 * shape's teams with their seeded workflows, its projects, five labels a team), so
 * every rule a person's create meets holds for it. The items are written in
 * bulk through the owning client, because 100,000 creates through the
 * usecase would take hours: each row is what a create writes (the project's
 * numbers and its sequence, a sort key in order, the team's state and its
 * category, the stamps a state implies), and `verifyWork` reads them back.
 *
 * The items follow Islestone's seed (`scripts/seed-scale/plan.ts`, its
 * `STATE_MIX` and `RATIOS`): states by its mix, eight in ten assigned with the
 * assignee drawn by a Zipf rank over the writers (the owner, the heavy
 * member, first), the creator drawn evenly from the writers, half with a due
 * date within 180 days of today, seven in ten with a description (Islestone's
 * `RATIOS.described` and its text, an item-text document beside its
 * projection, both under the workspace's own key: the rows are as wide as a
 * real workspace's, and a scan of the table costs what it costs there), up to
 * four comments each (two on average, written through the encrypting client
 * so a read decrypts them). Beside them what the plan checks name: a largest
 * project (project 0), sub-items two levels deep under every fiftieth item of
 * it, and deleted items in groups of ten at the end of one project. Every draw comes from a named stream (`./random.ts`), so the
 * same shape gives the same rows and the plans are the same every night.
 *
 * A5b: each project carries Islestone's five fields (`FIELD_DEFS`, made
 * through the field usecase), and each item a value of each with
 * Islestone's chance (`RATIOS.customFieldFill`, 0.6), drawn from streams of
 * their own so the items' draws are unchanged.
 *
 * A14: the workspace's working calendar and the largest project's team's, each with
 * twelve holidays around today, as Islestone's seed writes them.
 *
 * A15: blocks relations within each project (`./relations.ts`).
 *
 * A11a: titles and comments in Bulgarian and English words (`./text.ts`), each
 * from a stream of its own, and the search vector of every description and
 * comment, through the seam's bulk path (`SearchVectorRepository.insertBulkForSeed`).
 *
 * A41a: goals and initiatives, and an item in twenty with a goal of its own (`./goals.ts`).
 *
 * A21b: each team's estimate unit, estimates on the items, and the members'
 * capacity and time off (`./workload.ts`).
 */
import { resolveMemberContext } from '@/app-layer/context-system';
import type { RequestContext } from '@/app-layer/types';
import { SearchVectorRepository, SEED_BULK_MAX, type SearchVectorSource } from '@/app-layer/repositories/pm/SearchVectorRepository';
import { createCustomField, listCustomFields } from '@/app-layer/usecases/pm/custom-field';
import { createLabel } from '@/app-layer/usecases/pm/label';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam, updateTeam } from '@/app-layer/usecases/pm/team';
import { addTeamHolidays, addWorkspaceHolidays, setTeamWorkingCalendar, setWorkspaceWorkingCalendar } from '@/app-layer/usecases/pm/working-calendar';
import { keysBetween } from '@/app-layer/domain/pm/fractional-index';
import { runWithAuditContext } from '@/lib/audit-context';
import { NO_MENTIONS, plainTextToItemText } from '@/lib/pm/convert-plain-text';
import { itemTextPlainText } from '@/lib/pm/item-text';
import { prisma } from '@/lib/prisma';
import { encryptWithKey, hashForLookup } from '@/lib/security/encryption';
import { getTenantDek } from '@/lib/security/tenant-key-manager';

import { ensureFirms, firmOf, verifyFirms } from './firms';
import { ensureGoals, goalOf, verifyGoals } from './goals';
import { seedHistory, verifyHistory } from './history';
import { stream, zipf, type Rng } from './random';
import { seedRelations, verifyRelations } from './relations';
import { memberEmail, projectPrefix, shapeItemCount, teamOfProject, type Shape } from './shapes';
import { commentBody, description, title } from './text';
import { seedTimeEntries, verifyTimeEntries } from './time';
import { estimateFor, seedCapacityAndTimeOff, seedEstimateUnit, verifyWorkload } from './workload';

const DAY = 86_400_000;
const CHUNK = 2_000;

const TEAMS = ['Core', 'Ops', 'Field', 'Quality', 'Growth'] as const;
const LABELS = ['urgent', 'customer', 'tech-debt', 'security', 'docs'] as const;
/** The five fields every seeded project carries, in order (Islestone's `FIELD_DEFS`). */
const FIELD_DEFS = [
    { name: 'Stage', type: 'SELECT', options: ['Discovery', 'Design', 'Build', 'Verify', 'Ship'] },
    { name: 'Points', type: 'NUMBER' },
    { name: 'Target date', type: 'DATE' },
    { name: 'Reviewer', type: 'PERSON' },
    { name: 'Customer', type: 'TEXT' },
] as const;
/** Islestone's `RATIOS.customFieldFill`: the chance an item has a value of a field. */
const FIELD_FILL = 0.6;
/** A6a: each team's fortnightly cycles, half of them closed before the seed's day (Islestone's `RATIOS.cycles`). */
const CYCLES_PER_TEAM = 26;
/** A6a: the share of items planned in a cycle, closed items in a closed one (Islestone's `RATIOS.inCycle`). */
const IN_CYCLE = 0.5;
/** A7a: each project's milestones, and the share of items aimed at one (Islestone's `milestonesPerProject`, `inMilestone`). */
const MILESTONES_PER_PROJECT = 3;
const IN_MILESTONE = 0.4;
/** A10a: the share of open items that wait on somebody (Islestone's `RATIOS.waitingOn`). */
const WAITING_ON = 0.1;
const CUSTOMERS = ['Acme', 'Globex', 'Initech', 'Umbrella', 'Hooli', 'Stark', 'Wayne', 'Wonka'] as const;
/** Islestone's `RATIOS.described`. */
const DESCRIBED = 0.7;
/** The project the deleted groups are cut from (its last 200 items, or all of a smaller one). */
const DELETED_IN = 2;
const DELETED_PER_GROUP = 10;
const DELETED_GROUPS = 20;

/** How many items the seed deletes. */
const deletedCount = (shape: Shape): number => Math.min(shape.projects[DELETED_IN]!, DELETED_PER_GROUP * DELETED_GROUPS);

/** Islestone's state mix (`scripts/seed-scale/shapes.ts`, `STATE_MIX`), by the team's seeded workflow names. */
const STATE_MIX = [
    ['Done', 0.45],
    ['Cancelled', 0.1],
    ['Backlog', 0.25],
    ['Todo', 0.12],
    ['In progress', 0.06],
    ['In review', 0.02],
] as const;
/** Islestone's `RATIOS.assigned`. */
const ASSIGNED = 0.8;
/** The three default types: about half, a third, a fifth (Islestone's plan). */
const TYPE_MIX = [
    [0, 0.5],
    [1, 0.3],
    [2, 0.2],
] as const;

interface World {
    tenantId: string;
    ctx: RequestContext;
    /** The members who may write and be assigned, the owner (the heavy member) first. */
    writerIds: string[];
    teams: Array<{ id: string; states: Map<string, { id: string; category: string }>; labels: string[]; cycles: Array<{ id: string; past: boolean }> }>;
    projects: Array<{ id: string; teamIndex: number; milestones: string[]; fields: Array<{ id: string; type: (typeof FIELD_DEFS)[number]['type']; options: string[] }> }>;
    typeIds: string[];
    /** A41a: the goals an item may name (`./goals.ts`). */
    goalIds: string[];
    firmIds: string[];
}

async function ownerContext(tenantId: string, slug: string): Promise<{ ctx: RequestContext; writerIds: string[] }> {
    const owner = await prisma.user.findUniqueOrThrow({ where: { emailHash: hashForLookup(memberEmail(slug, 0)) }, select: { id: true } });
    const ctx = await resolveMemberContext({ tenantId, userId: owner.id, job: 'pm-seed-scale' });
    if (!ctx) throw new Error(`pm-seed-scale: the owner of ${slug} does not resolve`);
    if (!(ctx.heldModules ?? []).includes('PM')) throw new Error(`pm-seed-scale: ${slug} does not hold PM (MODULE_PREVIEW_PM_TENANTS must name it)`);
    const members = await prisma.tenantMembership.findMany({
        // Readers map to the module's VIEWER (decision 817), who neither writes nor is assigned.
        where: { tenantId, status: 'ACTIVE', role: { not: 'READER' } },
        select: { userId: true },
        orderBy: { userId: 'asc' },
        take: 1000,
    });
    // The owner first: rank 0 is the heavy member.
    return { ctx, writerIds: [owner.id, ...members.map((m) => m.userId).filter((id) => id !== owner.id)] };
}

/** The configuration, through the usecases; what exists is read back. */
async function ensureConfiguration(tenantId: string, slug: string, shape: Shape): Promise<World> {
    const { ctx, writerIds } = await ownerContext(tenantId, slug);
    const teams: World['teams'] = [];
    for (const [t, name] of TEAMS.slice(0, shape.teams).entries()) {
        // guardrail-allow: n+1 — a seed reads or makes five teams at most, once.
        let team = await prisma.team.findFirst({ where: { tenantId, name }, select: { id: true } });
        if (!team) {
            team = { id: (await createTeam(ctx, { name })).id };
            const estimateUnit = seedEstimateUnit(t);
            // guardrail-allow: n+1 — as above.
            if (estimateUnit) await updateTeam(ctx, team.id, { estimateUnit });
        }
        // guardrail-allow: n+1 — as above.
        const states = await prisma.workflowState.findMany({ where: { tenantId, teamId: team.id }, select: { id: true, name: true, category: true }, take: 50 });
        const labels: string[] = [];
        for (const label of LABELS) {
            // guardrail-allow: n+1 — five labels a team, once.
            const existing = await prisma.label.findFirst({ where: { tenantId, teamId: team.id, name: label }, select: { id: true } });
            labels.push(existing?.id ?? (await createLabel(ctx, { name: label, teamId: team.id })).id);
        }
        teams.push({ id: team.id, states: new Map(states.map((s) => [s.name, { id: s.id, category: s.category }])), labels, cycles: await ensureCycles(tenantId, team.id, stream(slug, `cycle-ids:${t}`)) });
    }
    await ensureCalendars(ctx, teams[teamOfProject(shape, 0)]!.id);
    const out: World['projects'] = [];
    for (const p of shape.projects.keys()) {
        const keyPrefix = projectPrefix(p);
        const teamIndex = teamOfProject(shape, p);
        // guardrail-allow: n+1 — twenty projects at most, once.
        const existing = await prisma.project.findFirst({ where: { tenantId, keyPrefix }, select: { id: true } });
        const id = existing?.id ?? (await createProject(ctx, { teamId: teams[teamIndex]!.id, name: `Project ${p + 1}`, keyPrefix })).id;
        // guardrail-allow: n+1 — a project's fields, once.
        let fields = await listCustomFields(ctx, id);
        if (fields.length === 0) {
            for (const def of FIELD_DEFS) {
                // guardrail-allow: n+1 — five fields a project, once.
                await createCustomField(ctx, id, { name: def.name, type: def.type, ...('options' in def ? { options: def.options.map((name) => ({ name })) } : {}) });
            }
            // guardrail-allow: n+1 — as above.
            fields = await listCustomFields(ctx, id);
        }
        const byName = new Map(fields.map((f) => [f.name, f]));
        out.push({
            id,
            teamIndex,
            milestones: await ensureMilestones(tenantId, id, stream(slug, `milestone-ids:${p}`)),
            fields: FIELD_DEFS.map((def) => {
                const f = byName.get(def.name)!;
                return { id: f.id, type: def.type, options: f.options.map((o) => o.id) };
            }),
        });
    }
    const types = await prisma.workItemType.findMany({ where: { tenantId }, select: { id: true }, orderBy: { sortKey: 'asc' }, take: 10 });
    return { tenantId, ctx, writerIds, teams, projects: out, typeIds: types.map((t) => t.id), goalIds: await ensureGoals(tenantId, slug, writerIds, out.map((p) => p.id)), firmIds: await ensureFirms(tenantId, slug, writerIds) };
}

/** A14: the workspace's working calendar and a team's, each with a holiday a month around today, made once. */
async function ensureCalendars(ctx: RequestContext, teamId: string): Promise<void> {
    if (await prisma.workingCalendar.findFirst({ where: { tenantId: ctx.tenantId, teamId: null }, select: { id: true } })) return;
    const now = new Date();
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const holidays = (from: number, name: string) =>
        Array.from({ length: 12 }, (_, i) => ({ day: new Date(from + (i - 6) * 30 * DAY).toISOString().slice(0, 10), name: `${name} ${i + 1}` }));
    const week = { timeZone: 'Europe/Sofia', workingWeekdays: [1, 2, 3, 4, 5] };
    await setWorkspaceWorkingCalendar(ctx, week);
    await addWorkspaceHolidays(ctx, { holidays: holidays(today, 'Public holiday') });
    await setTeamWorkingCalendar(ctx, teamId, week);
    await addTeamHolidays(ctx, teamId, { holidays: holidays(today + 3 * DAY, 'Team day off') });
}

/**
 * A6a: a team's cycles, written once: fortnightly windows, the first half
 * before today and closed, the rest from the week of today. Written raw: a
 * person makes no cycle in the past.
 */
async function ensureCycles(tenantId: string, teamId: string, ids: Rng): Promise<Array<{ id: string; past: boolean }>> {
    const half = CYCLES_PER_TEAM / 2;
    const now = new Date();
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const first = today - (half * 14 + 7) * DAY;
    // guardrail-allow: n+1 — a seed reads a team's cycles once.
    const existing = await prisma.cycle.findMany({ where: { tenantId, teamId }, orderBy: { number: 'asc' }, select: { id: true, completedAt: true }, take: CYCLES_PER_TEAM });
    if (existing.length > 0) return existing.map((c) => ({ id: c.id, past: c.completedAt !== null }));
    const data = Array.from({ length: CYCLES_PER_TEAM }, (_, i) => {
        const startsOn = new Date(first + i * 14 * DAY);
        const endsOn = new Date(startsOn.getTime() + 13 * DAY);
        return { id: ids.id(), tenantId, teamId, number: i + 1, startsOn, endsOn, fromSchedule: true, completedAt: i < half ? new Date(endsOn.getTime() + DAY) : null };
    });
    // guardrail-allow: n+1 — one insert of a team's cycles, once.
    await prisma.cycle.createMany({ data });
    return data.map((c) => ({ id: c.id, past: c.completedAt !== null }));
}

/**
 * A7a: a project's milestones, written once: a month, a quarter and half a
 * year from today.
 */
async function ensureMilestones(tenantId: string, projectId: string, ids: Rng): Promise<string[]> {
    // guardrail-allow: n+1 — a seed reads a project's milestones once.
    const existing = await prisma.milestone.findMany({ where: { tenantId, projectId }, orderBy: { sortKey: 'asc' }, select: { id: true }, take: MILESTONES_PER_PROJECT });
    if (existing.length > 0) return existing.map((m) => m.id);
    const now = new Date();
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const keys = keysBetween(null, null, MILESTONES_PER_PROJECT);
    const data = [30, 90, 180].slice(0, MILESTONES_PER_PROJECT).map((days, i) => ({
        id: ids.id(),
        tenantId,
        projectId,
        name: `Milestone ${i + 1}`,
        dueDate: new Date(today + days * DAY),
        sortKey: keys[i]!,
    }));
    // guardrail-allow: n+1 — one insert of a project's milestones, once.
    await prisma.milestone.createMany({ data });
    return data.map((m) => m.id);
}

interface Row {
    id: string;
    /** A7a: the milestone the item is aimed at, or none. */
    milestoneId: string | null;
    goalId: string | null;
    /** A10a: whom the open item waits on, or nobody. */
    waitingOnUserId: string | null;
    /** 8.4h: the firm it waits on in a person's place, or none. */
    waitingOnFirmId: string | null;
    /** A6a: the cycle the item is planned in, or none. */
    cycleId: string | null;
    projectId: string;
    teamId: string;
    number: number;
    typeId: string;
    title: string;
    /** The item text and its projection, both encrypted, or neither. */
    description: string | null;
    descriptionJson: string | null;
    /** The description's projection before encryption, for its search vector (A11a); never a column. */
    descriptionText: string | null;
    stateId: string;
    stateCategory: string;
    priority: string;
    assigneeId: string | null;
    createdByUserId: string;
    parentId: string | null;
    sortKey: string;
    dueDate: Date | null;
    /** A21b: the estimate in the team's unit, or none. */
    estimateMinutes: number | null;
    estimatePoints: number | null;
    startedAt: Date | null;
    completedAt: Date | null;
    cancelledAt: Date | null;
    createdAt: Date;
    deletedAt: Date | null;
    deletedByUserId: string | null;
    deletionId: string | null;
    labelId: string | null;
    /** One value per field the item holds (A5b). */
    values: FieldValueRow[];
}

interface FieldValueRow {
    id: string;
    fieldId: string;
    fieldType: string;
    textValue: string | null;
    numberValue: number | null;
    dateValue: Date | null;
    optionId: string | null;
    userId: string | null;
}

const PRIORITIES = ['NONE', 'LOW', 'MEDIUM', 'HIGH', 'URGENT'];

/** The two description columns of the next item of `rng`'s stream, as a create stores a person's plain text. */
function describe(rng: Rng, dek: Buffer): Pick<Row, 'description' | 'descriptionJson' | 'descriptionText'> {
    const doc = rng.chance(DESCRIBED) ? plainTextToItemText(description(rng), NO_MENTIONS) : null;
    if (!doc) return { description: null, descriptionJson: null, descriptionText: null };
    const text = itemTextPlainText(doc);
    return { description: encryptWithKey(dek, text), descriptionJson: encryptWithKey(dek, JSON.stringify(doc)), descriptionText: text };
}

/** Every item's row, project by project, in each project's order. */
function planRows(w: World, slug: string, shape: Shape, dek: Buffer, now: Date): Row[] {
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const count = shapeItemCount(shape);
    let next = 0;
    const perProject = shape.projects.map((size) => Array.from({ length: size }, () => next++));
    const rows: Row[] = [];
    const owner = w.writerIds[0]!;
    const assigneeRank = zipf(w.writerIds.length);
    for (const [p, indices] of perProject.entries()) {
        const project = w.projects[p]!;
        const team = w.teams[project.teamIndex]!;
        const keys = keysBetween(null, null, indices.length);
        // Shaped as the product's (cuid, 25 characters): an index on a longer id is a level deeper than a workspace's own.
        const idRng = stream(slug, `item-ids:${p}`);
        const ids = indices.map(() => idRng.id());
        const deletedFrom = p === DELETED_IN ? Math.max(0, indices.length - DELETED_PER_GROUP * DELETED_GROUPS) : Number.POSITIVE_INFINITY;
        const deletionIds = Array.from({ length: DELETED_GROUPS }, () => idRng.id());
        const rng = stream(slug, `items:${p}`);
        const fieldRng = stream(slug, `fields:${p}`);
        const cycleRng = stream(slug, `cycles:${p}`);
        const milestoneRng = stream(slug, `milestones:${p}`);
        const waitingRng = stream(slug, `waiting:${p}`);
        const firmRng = stream(slug, `waiting-firm:${p}`);
        const estimateRng = stream(slug, `estimates:${p}`);
        const goalRng = stream(slug, `item-goals:${p}`);
        const textRng = stream(slug, `descriptions:${p}`);
        const titleRng = stream(slug, `titles:${p}`);
        const past = team.cycles.filter((c) => c.past);
        const open = team.cycles.filter((c) => !c.past);
        for (const [j, i] of indices.entries()) {
            const state = team.states.get(rng.weighted(STATE_MIX))!;
            const assigneeId = rng.chance(ASSIGNED) ? w.writerIds[assigneeRank(rng)]! : null;
            const createdByUserId = rng.pick(w.writerIds);
            const dueDate = rng.chance(0.5) ? new Date(today + rng.int(-180, 180) * DAY) : null;
            const labelId = rng.chance(0.5) ? rng.pick(team.labels) : null;
            const typeId = w.typeIds[rng.weighted(TYPE_MIX)]!;
            const priority = rng.pick(PRIORITIES);
            const createdAt = new Date(now.getTime() - ((count - i) % 365) * DAY - (i % 1440) * 60_000);
            // Under every fiftieth item of the big project: four sub-items, the first with one of its own.
            let parentId: string | null = null;
            if (p === 0 && j % 50 >= 1 && j % 50 <= 4) parentId = ids[j - (j % 50)]!;
            if (p === 0 && j % 50 === 5) parentId = ids[j - 4]!;
            const deleted = j >= deletedFrom;
            const group = deleted ? Math.floor((j - deletedFrom) / DELETED_PER_GROUP) : -1;
            const values: FieldValueRow[] = [];
            for (const field of project.fields) {
                if (!fieldRng.chance(FIELD_FILL)) continue;
                const v: FieldValueRow = { id: idRng.id(), fieldId: field.id, fieldType: field.type, textValue: null, numberValue: null, dateValue: null, optionId: null, userId: null };
                if (field.type === 'SELECT') v.optionId = fieldRng.pick(field.options);
                else if (field.type === 'NUMBER') v.numberValue = fieldRng.pick([1, 2, 3, 5, 8, 13]);
                else if (field.type === 'DATE') v.dateValue = new Date(today + fieldRng.int(-120, 240) * DAY);
                else if (field.type === 'PERSON') v.userId = fieldRng.pick(w.writerIds);
                else v.textValue = fieldRng.pick(CUSTOMERS);
                values.push(v);
            }
            const closed = state.category === 'DONE' || state.category === 'CANCELLED';
            const pool = closed ? past : open.slice(0, 4);
            const cycleId = pool.length > 0 && cycleRng.chance(IN_CYCLE) ? cycleRng.pick(pool).id : null;
            const milestoneId = project.milestones.length > 0 && milestoneRng.chance(IN_MILESTONE) ? milestoneRng.pick(project.milestones) : null;
            const waitingOnUserId = !closed && waitingRng.chance(WAITING_ON) ? waitingRng.pick(w.writerIds) : null;
            rows.push({
                id: ids[j]!,
                cycleId,
                milestoneId,
                goalId: goalOf(goalRng, w.goalIds),
                waitingOnUserId,
                waitingOnFirmId: closed || waitingOnUserId ? null : firmOf(firmRng, w.firmIds),
                projectId: project.id,
                teamId: team.id,
                number: j + 1,
                typeId,
                title: title(titleRng),
                ...describe(textRng, dek),
                stateId: state.id,
                stateCategory: state.category,
                priority,
                assigneeId,
                createdByUserId,
                parentId,
                sortKey: keys[j]!,
                dueDate,
                ...estimateFor(estimateRng, seedEstimateUnit(project.teamIndex)),
                startedAt: state.category === 'STARTED' || state.category === 'DONE' ? createdAt : null,
                completedAt: state.category === 'DONE' ? createdAt : null,
                cancelledAt: state.category === 'CANCELLED' ? createdAt : null,
                createdAt,
                deletedAt: deleted ? new Date(now.getTime() - (group + 1) * DAY) : null,
                deletedByUserId: deleted ? owner : null,
                deletionId: deleted ? deletionIds[group]! : null,
                labelId,
                values,
            });
        }
    }
    return rows;
}

async function insertRows(tenantId: string, rows: readonly Row[]): Promise<void> {
    const col = <K extends keyof Row>(k: K) => rows.map((r) => r[k]);
    await prisma.$executeRaw`
        INSERT INTO "pm"."WorkItem" ("id", "tenantId", "projectId", "teamId", "number", "typeId", "title", "stateId", "stateCategory",
            "priority", "assigneeId", "createdByUserId", "parentId", "sortKey", "dueDate", "startedAt", "completedAt", "cancelledAt",
            "version", "createdAt", "updatedAt", "deletedAt", "deletedByUserId", "deletionId", "cycleId", "milestoneId", "goalId", "waitingOnUserId", "waitingOnFirmId",
            "estimateMinutes", "estimatePoints", "description", "descriptionJson")
        SELECT t."id", ${tenantId}, t."projectId", t."teamId", t."number", t."typeId", t."title", t."stateId",
               t."stateCategory"::"pm"."WorkflowStateCategory", t."priority"::"pm"."WorkItemPriority", t."assigneeId",
               t."createdByUserId", t."parentId", t."sortKey", t."dueDate"::date, t."startedAt", t."completedAt", t."cancelledAt",
               1, t."createdAt", t."createdAt", t."deletedAt", t."deletedByUserId", t."deletionId", t."cycleId", t."milestoneId", t."goalId", t."waitingOnUserId", t."waitingOnFirmId",
               t."estimateMinutes", t."estimatePoints", t."description", t."descriptionJson"
          FROM unnest(${col('id')}::text[], ${col('projectId')}::text[], ${col('teamId')}::text[], ${col('number')}::int[],
                      ${col('typeId')}::text[], ${col('title')}::text[], ${col('stateId')}::text[], ${col('stateCategory')}::text[],
                      ${col('priority')}::text[], ${col('assigneeId')}::text[], ${col('createdByUserId')}::text[], ${col('parentId')}::text[],
                      ${col('sortKey')}::text[], ${col('dueDate')}::timestamptz[], ${col('startedAt')}::timestamptz[],
                      ${col('completedAt')}::timestamptz[], ${col('cancelledAt')}::timestamptz[], ${col('createdAt')}::timestamptz[],
                      ${col('deletedAt')}::timestamptz[], ${col('deletedByUserId')}::text[], ${col('deletionId')}::text[],
                      ${col('cycleId')}::text[], ${col('milestoneId')}::text[], ${col('goalId')}::text[], ${col('waitingOnUserId')}::text[], ${col('waitingOnFirmId')}::text[],
                      ${col('estimateMinutes')}::int[], ${col('estimatePoints')}::int[],
                      ${col('description')}::text[], ${col('descriptionJson')}::text[])
            AS t("id", "projectId", "teamId", "number", "typeId", "title", "stateId", "stateCategory", "priority", "assigneeId",
                 "createdByUserId", "parentId", "sortKey", "dueDate", "startedAt", "completedAt", "cancelledAt", "createdAt",
                 "deletedAt", "deletedByUserId", "deletionId", "cycleId", "milestoneId", "goalId", "waitingOnUserId", "waitingOnFirmId", "estimateMinutes", "estimatePoints",
                 "description", "descriptionJson")`;
    const labelled = rows.filter((r) => r.labelId);
    if (labelled.length > 0) {
        await prisma.$executeRaw`
            INSERT INTO "pm"."WorkItemLabel" ("tenantId", "workItemId", "labelId")
            SELECT ${tenantId}, t."w", t."l" FROM unnest(${labelled.map((r) => r.id)}::text[], ${labelled.map((r) => r.labelId)}::text[]) AS t("w", "l")`;
    }
    const values = rows.flatMap((r) => r.values.map((v) => ({ ...v, workItemId: r.id, projectId: r.projectId, createdAt: r.createdAt })));
    if (values.length > 0) {
        const vcol = <K extends keyof (typeof values)[number]>(k: K) => values.map((v) => v[k]);
        await prisma.$executeRaw`
            INSERT INTO "pm"."CustomFieldValue" ("id", "tenantId", "projectId", "workItemId", "fieldId", "fieldType",
                "textValue", "numberValue", "dateValue", "optionId", "userId", "createdAt")
            SELECT t."id", ${tenantId}, t."p", t."w", t."f", t."ft"::"pm"."CustomFieldType",
                   t."tv", t."nv", t."dv"::date, t."o", t."u", t."c"
              FROM unnest(${vcol('id')}::text[], ${vcol('projectId')}::text[], ${vcol('workItemId')}::text[], ${vcol('fieldId')}::text[], ${vcol('fieldType')}::text[],
                          ${vcol('textValue')}::text[], ${vcol('numberValue')}::numeric[], ${vcol('dateValue')}::timestamptz[],
                          ${vcol('optionId')}::text[], ${vcol('userId')}::text[], ${vcol('createdAt')}::timestamptz[])
                AS t("id", "p", "w", "f", "ft", "tv", "nv", "dv", "o", "u", "c")`;
    }
}

/**
 * The work items of a workspace: written once, when it holds none. Returns
 * the writers, the owner first, for the seeds that follow.
 */
export async function ensureWorkItems(tenantId: string, slug: string, shape: Shape): Promise<readonly string[]> {
    const w = await ensureConfiguration(tenantId, slug, shape);
    const existing = await prisma.workItem.count({ where: { tenantId } });
    if (existing > 0) return w.writerIds;
    const rows = planRows(w, slug, shape, await getTenantDek(tenantId), new Date());
    await runWithAuditContext({ tenantId, source: 'seed' }, async () => {
        for (let at = 0; at < rows.length; at += CHUNK) {
            // guardrail-allow: n+1 — a bulk insert in chunks, once.
            const chunk = rows.slice(at, at + CHUNK);
            await insertRows(tenantId, chunk);
            await insertVectors(tenantId, chunk.map((r) => ({ workItemId: r.id, commentId: null, plaintext: r.descriptionText })));
        }
        for (const [p, project] of w.projects.entries()) {
            const last = shape.projects[p]!;
            // guardrail-allow: n+1 — one sequence row a project, once.
            await prisma.projectKeySequence.upsert({
                where: { projectId: project.id },
                create: { tenantId, projectId: project.id, lastValue: last },
                update: { lastValue: last },
            });
        }
    });
    await insertComments(tenantId, slug, w, rows);
    // A6b: the record's back-dated year, ending on every item's current picture.
    await runWithAuditContext({ tenantId, source: 'seed' }, () => seedHistory(tenantId, slug, new Date()));
    // VACUUM as well as ANALYZE: a table just written has no visibility map, so
    // the first plans after a seed would fetch every heap page an index names
    // (2,942 buffers for a list whose settled plan reads 1,369). The nightly
    // checks plans straight after the seed. No parallel workers: at 100k their
    // shared memory outgrows the 64 MB a container gives Postgres by default.
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."WorkItem"');
    // A15: a handful of rows autovacuum never analyzes; with the figures of rows long gone, every read that joins
    // the project is planned as a merge join over the wrong index.
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."Project"');
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."WorkItemLabel"');
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."PmComment"');
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."SearchVector"');
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."CustomFieldValue"');
    // A6a: the record (A6b: its back-dated year, about four rows an item).
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."WorkItemTransition"');
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."Cycle"');
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."Milestone"');
    // A19c: half a year of time.
    await seedTimeEntries(tenantId, slug, w.writerIds, w.writerIds[0]!);
    // A15: what blocks what.
    await seedRelations(tenantId, slug, w.writerIds[0]!);
    // A21b: who has how many hours, and who is away when.
    await seedCapacityAndTimeOff(tenantId, slug, w.writerIds, w.teams[teamOfProject(shape, 0)]!.id);
    return w.writerIds;
}

/** The vectors of rows just written, each computed as the seam computes one. */
async function insertVectors(tenantId: string, sources: ReadonlyArray<SearchVectorSource & { plaintext: string | null }>): Promise<void> {
    for (let at = 0; at < sources.length; at += SEED_BULK_MAX) {
        // guardrail-allow: n+1 — a bulk insert in chunks, once.
        await SearchVectorRepository.insertBulkForSeed(prisma, { tenantId }, sources.slice(at, at + SEED_BULK_MAX));
    }
}

/** Up to four comments on each live item, by writers, after the item was made. */
async function insertComments(tenantId: string, slug: string, w: World, rows: readonly Row[]): Promise<void> {
    const rng = stream(slug, 'comments');
    const idRng = stream(slug, 'comment-ids');
    const textRng = stream(slug, 'comment-texts');
    const data: Array<{ id: string; tenantId: string; workItemId: string; authorUserId: string; body: string; bodyJson: string; createdAt: Date }> = [];
    for (const row of rows) {
        if (row.deletedAt) continue;
        const n = rng.int(0, 4);
        for (let k = 0; k < n; k++) {
            const text = commentBody(textRng);
            data.push({
                id: idRng.id(),
                tenantId,
                workItemId: row.id,
                authorUserId: rng.pick(w.writerIds),
                body: text,
                bodyJson: JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] }),
                createdAt: new Date(row.createdAt.getTime() + (k + 1) * 3_600_000),
            });
        }
    }
    // Through the client, which encrypts each body under the workspace's own
    // key, as production does: not the `seed` source, which the encryption
    // extension writes under the global key (`KEK_BYPASS_SOURCES`).
    await runWithAuditContext({ tenantId, source: 'pm-seed-scale' }, async () => {
        for (let at = 0; at < data.length; at += CHUNK) {
            // guardrail-allow: n+1 — a bulk insert in chunks, once.
            await prisma.pmComment.createMany({ data: data.slice(at, at + CHUNK) });
        }
    });
    await insertVectors(tenantId, data.map((c) => ({ workItemId: c.workItemId, commentId: c.id, plaintext: c.body })));
}

/** What the work rows promise, as problems (none when they hold). */
export async function verifyWork(tenantId: string, slug: string, shape: Shape): Promise<string[]> {
    const problems: string[] = [];
    const count = shapeItemCount(shape);
    const projects = shape.projects.length;
    const total = await prisma.workItem.count({ where: { tenantId } });
    if (total !== count) problems.push(`${slug} has ${total} work items, the shape ${count}`);
    const projectCount = await prisma.project.count({ where: { tenantId, deletedAt: null } });
    if (projectCount !== projects) problems.push(`${slug} has ${projectCount} projects, the shape ${projects}`);
    // Each project's sequence covers its numbers, so a create claims the next one.
    const behind = await prisma.$queryRaw<Array<{ projectId: string }>>`
        SELECT p."id" AS "projectId"
          FROM "pm"."Project" p
          LEFT JOIN "pm"."ProjectKeySequence" s ON s."projectId" = p."id"
         WHERE p."tenantId" = ${tenantId}
           AND COALESCE(s."lastValue", 0) < (SELECT COALESCE(MAX(w."number"), 0) FROM "pm"."WorkItem" w WHERE w."projectId" = p."id")`;
    for (const b of behind) problems.push(`${slug}: the sequence of project ${b.projectId} is behind its items`);
    const deleted = await prisma.workItem.count({ where: { tenantId, deletedAt: { not: null } } });
    if (deleted !== deletedCount(shape)) problems.push(`${slug} has ${deleted} deleted items, the seed ${deletedCount(shape)}`);
    const nested = await prisma.workItem.count({ where: { tenantId, parentId: { not: null } } });
    if (nested === 0) problems.push(`${slug} has no sub-items`);
    const comments = await prisma.pmComment.count({ where: { tenantId, workItemId: { not: null } } });
    if (comments < count) problems.push(`${slug} has ${comments} comments, fewer than one an item on average`);
    const globalKey = await prisma.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM "pm"."PmComment" WHERE "tenantId" = ${tenantId} AND "body" NOT LIKE 'v2:%'`;
    if (Number(globalKey[0]?.n ?? 0) > 0) problems.push(`${slug} has comments not under the workspace's own key`);
    // A5b: every project carries the five fields, and about 60 % of items a value of each.
    const fields = await prisma.customField.count({ where: { tenantId } });
    if (fields !== projects * FIELD_DEFS.length) problems.push(`${slug} has ${fields} custom fields, the seed ${projects * FIELD_DEFS.length}`);
    const values = await prisma.customFieldValue.count({ where: { tenantId } });
    const expected = count * FIELD_DEFS.length * FIELD_FILL;
    if (values < expected * 0.9 || values > expected * 1.1) problems.push(`${slug} has ${values} field values, about ${Math.round(expected)} expected`);
    const ranked = await prisma.$queryRaw<Array<{ n: bigint }>>`
        SELECT count(*) AS n FROM "pm"."WorkItem" WHERE "tenantId" = ${tenantId}
           AND "priorityRank" <> CASE "priority" WHEN 'URGENT' THEN 1 WHEN 'HIGH' THEN 2 WHEN 'MEDIUM' THEN 3 WHEN 'LOW' THEN 4 ELSE 5 END`;
    if (Number(ranked[0]?.n ?? 0) > 0) problems.push(`${slug} has items whose priority rank does not follow their priority`);
    // A real workspace's row width: about seven items in ten described, each text under the workspace's own key.
    const [texts] = await prisma.$queryRaw<Array<{ described: bigint; plain: bigint }>>`
        SELECT count("description") AS described,
               count(*) FILTER (WHERE "description" NOT LIKE 'v2:%' OR "descriptionJson" NOT LIKE 'v2:%' OR ("description" IS NULL) <> ("descriptionJson" IS NULL)) AS plain
          FROM "pm"."WorkItem" WHERE "tenantId" = ${tenantId}`;
    const described = Number(texts?.described ?? 0);
    if (described < count * DESCRIBED * 0.9 || described > count * DESCRIBED * 1.1) problems.push(`${slug} has ${described} items with a description, about ${Math.round(count * DESCRIBED)} expected`);
    if (Number(texts?.plain ?? 0) > 0) problems.push(`${slug} has descriptions not under the workspace's own key, or without their document`);
    // A11a: every description and every comment has its search vector.
    const [vectors] = await prisma.$queryRaw<Array<{ descriptions: bigint; comments: bigint }>>`
        SELECT count(*) FILTER (WHERE "commentId" IS NULL) AS descriptions, count("commentId") AS comments
          FROM "pm"."SearchVector" WHERE "tenantId" = ${tenantId}`;
    if (Number(vectors?.descriptions ?? 0) !== described || Number(vectors?.comments ?? 0) !== comments) {
        problems.push(`${slug} has ${vectors?.descriptions ?? 0} description and ${vectors?.comments ?? 0} comment vectors, not ${described} and ${comments}`);
    }
    // A6a: every team's cycles, about half of the items in one, and one transition row an item at least.
    const teams = await prisma.team.count({ where: { tenantId } });
    if (teams !== shape.teams) problems.push(`${slug} has ${teams} teams, the shape ${shape.teams}`);
    const cycles = await prisma.cycle.count({ where: { tenantId } });
    if (cycles !== teams * CYCLES_PER_TEAM) problems.push(`${slug} has ${cycles} cycles, the seed ${teams * CYCLES_PER_TEAM}`);
    const planned = await prisma.workItem.count({ where: { tenantId, cycleId: { not: null } } });
    const milestones = await prisma.milestone.count({ where: { tenantId } });
    if (milestones !== projects * MILESTONES_PER_PROJECT) problems.push(`${slug} has ${milestones} milestones, the seed ${projects * MILESTONES_PER_PROJECT}`);
    // A14: the workspace's working calendar and one team's, each with its twelve holidays.
    const calendars = await prisma.workingCalendar.count({ where: { tenantId } });
    const holidays = await prisma.workingCalendarHoliday.count({ where: { tenantId } });
    if (calendars !== 2 || holidays !== 24) problems.push(`${slug} has ${calendars} working calendars with ${holidays} holidays, the seed 2 with 24`);
    const aimed = await prisma.workItem.count({ where: { tenantId, milestoneId: { not: null } } });
    if (aimed < count * IN_MILESTONE * 0.8 || aimed > count * IN_MILESTONE * 1.2) problems.push(`${slug} has ${aimed} items in a milestone, about ${Math.round(count * IN_MILESTONE)} expected`);
    // A10a: about a tenth of the open items wait on somebody, and no closed one does (the CHECK).
    const openItems = await prisma.workItem.count({ where: { tenantId, stateCategory: { in: ['BACKLOG', 'UNSTARTED', 'STARTED'] } } });
    const waiting = await prisma.workItem.count({ where: { tenantId, waitingOnUserId: { not: null } } });
    if (waiting < openItems * WAITING_ON * 0.7 || waiting > openItems * WAITING_ON * 1.3) problems.push(`${slug} has ${waiting} items waiting on somebody, about ${Math.round(openItems * WAITING_ON)} expected`);
    // 8.4h: the firms, and about three in a hundred of the open items that wait on one.
    problems.push(...(await verifyFirms(tenantId, slug, openItems)));
    if (planned < count * IN_CYCLE * 0.8 || planned > count * IN_CYCLE * 1.2) problems.push(`${slug} has ${planned} items in a cycle, about ${Math.round(count * IN_CYCLE)} expected`);
    // A6b: the back-dated record, ending on every item's picture.
    problems.push(...(await verifyHistory(tenantId, slug, count)));
    // A19c: about three entries a live item, none past a day's 24 hours.
    problems.push(...(await verifyTimeEntries(tenantId, slug)));
    // A15: about three blocks relations in ten items, none of them a cycle.
    problems.push(...(await verifyRelations(tenantId, slug)));
    // A41a: the goals, and about one item in twenty with one of its own.
    problems.push(...(await verifyGoals(tenantId, slug, count, projects)));
    // A21b: estimates, capacity and time off.
    problems.push(...(await verifyWorkload(tenantId, slug, shape)));
    return problems;
}

export const SEEDED = { TEAMS, LABELS, DELETED_IN } as const;
