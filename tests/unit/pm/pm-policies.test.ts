/**
 * The PM module's policies (`src/app-layer/policies/pm/`), every export of
 * every file, so a predicate that drifts from its key fails here rather than
 * only in a route test:
 *
 *   - each `may…` predicate is true for the module's OWNER and false for a
 *     person with no role in the module;
 *   - each `assertCan…` assertion admits the OWNER and refuses a person with
 *     no role with a 403 and one `AUTHZ_DENIED` entry, after the module gate;
 *   - each `…Affordances` builder offers everything to the OWNER and nothing
 *     to a person with no role;
 *   - the project visibility helpers by case.
 *
 * The population is the directory itself, so a policy file added later is
 * held to the same rules without a line here. An export that takes more than
 * the context (a record it decides about) is tested case by case below and
 * named in `TESTED_CASE_BY_CASE`; one that is neither fails.
 */
import fs from 'node:fs';
import path from 'node:path';

const mockHolds = jest.fn(async () => undefined);
jest.mock('@/lib/server/module-grants.server', () => ({ assertTenantHoldsModule: (...args: unknown[]) => mockHolds(...(args as [])) }));
const mockAudit = jest.fn(async () => ({}));
jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), { appendAuditEntry: (...args: unknown[]) => mockAudit(...(args as [])) }),
);

// What a deployment opens by a switch is open here, so a builder is judged by the person alone.
jest.mock('@/lib/pm/chat/switch', () =>
    strictMock('@/lib/pm/chat/switch', jest.requireActual('@/lib/pm/chat/switch'), { isPmSlackAvailable: () => true }),
);

import type { Role } from '@prisma/client';

import { makeRequestContext } from '../../helpers/make-context';
import { strictMock } from '../../helpers/strict-mock';
import type { PrismaTx } from '@/lib/db-context';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { pmPermissionsForRole } from '@/lib/modules/pm/contract/roles';
import {
    JOB_PROJECT_VISIBILITY_WHERE,
    projectRowVisibilityWhere,
    projectVisibilityWhere,
    visibleProjects,
} from '@/app-layer/policies/pm/project-visibility';

const DIR = path.join(process.cwd(), 'src/app-layer/policies/pm');

function ctxOf(pmRole: string | null) {
    const moduleRoles = pmRole ? { PM: pmRole } : {};
    return makeRequestContext('OWNER', {
        tenantId: 'tn-1',
        tenantSlug: 'acme',
        userId: 'u-1',
        heldModules: ['PM'],
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole('OWNER'), moduleRoles as never),
    });
}

const OWNER = ctxOf('OWNER');
const NOBODY = ctxOf(null);

type Exported = Record<string, unknown>;
const modules: Array<[string, Exported]> = fs
    .readdirSync(DIR)
    .filter((f) => f.endsWith('.ts'))
    .sort()
    .map((f) => [f, jest.requireActual(path.join(DIR, f)) as Exported]);

type Fn = (...a: unknown[]) => unknown;
const exportedFns = modules.flatMap(([file, mod]) =>
    Object.entries(mod)
        .filter(([, v]) => typeof v === 'function')
        .map(([name, v]) => ({ file, name, fn: v as Fn })),
);
/** The context alone decides: the generic rules below hold them. */
const fns = (prefix: RegExp) => exportedFns.filter((e) => prefix.test(e.name) && e.fn.length <= 1).map((e) => [`${e.file} ${e.name}`, e.fn] as const);

/** Exports that decide about a record too, each with its own cases below (`file name`). */
const TESTED_CASE_BY_CASE: ReadonlySet<string> = new Set<string>([
    'analytics.ts maySaveDashboard',
    'analytics.ts mayChangeDashboard',
    'analytics.ts dashboardDeleteBasis',
    'analytics.ts dashboardAffordances',
    'calendar-sync.ts calendarFeedIsReadOnly',
    'checklist.ts mayManageChecklistsOf',
    'checklist.ts assertCanManageChecklistsOf',
    'comment.ts mayEditComment',
    'comment.ts commentDeleteBasis',
    'comment.ts commentAffordances',
    'comment.ts isMarkedAnswer',
    'first-steps.ts firstStepsFor',
    'file.ts assertCanAllowFiles',
    'file.ts assertCanAttach',
    'file.ts mayChangeItemFiles',
    'file.ts mayAttachToComment',
    'file.ts mayRemoveCommentFile',
    'file.ts assertCanAttachToPage',
    'file.ts mayChangePageFiles',
    'file.ts mayAttachToPageComment',
    'file.ts mayRemovePageCommentFile',
    'import.ts missingImportKey',
    'import.ts assertCanDeleteImported',
    'public-link.ts assertCanReadSubject',
    'public-link.ts assertCanShareWithAnyone',
    'recipient-list.ts assertCanManageListsOf',
    'review.ts reviewStandingBasis',
    'review.ts isOwnWork',
    'page.ts mayReadPagesByTool',
    'review.ts mayRespondToReview',
    'review.ts reviewAffordances',
    'saved-view.ts maySaveSavedView',
    'saved-view.ts mayChangeSavedView',
    'saved-view.ts savedViewDeleteBasis',
    'goal.ts assertCanSetHealth',
    'guests.ts assertCanManageGuests',
    'firms.ts assertCanManageFirms',
    'status-report.ts readsStatusReports',
    'status-report.ts writesStatusReports',
    'status-report.ts assertScheduledDraft',
    'time.ts assertCanDecideTime',
    'time.ts hasOwnWeek',
    'workload.ts mayReadTimeOffType',
    'workload.ts assertCanWriteTimeOff',
    'work-config.ts mayManageWhoSees',
]);
/** Exports the generic rules do not read (no `may`, `assertCan` or `Affordances` name), with why. */
const NOT_A_RULE: Readonly<Record<string, string>> = {
    'firms.ts namesFirms': 'Whether the caller is no guest (8.4h), tested by case below; the key of the item is asked beside it.',
    'guests.ts letsGuestsIn': "Whether the keys of an inviter's role let a guest in (8.4g), tested by case below.",
    'project-visibility.ts visibleProjects': 'The visibility, tested by case below and in project-visibility.test.ts.',
    'project-visibility.ts sightOf': 'The visibility of several people, tested by case in project-visibility.test.ts.',
    'project-visibility.ts peopleWhoSee': 'Those of several people who see a project, tested by case in project-visibility.test.ts.',
    'project-visibility.ts openProjects': 'What everybody sees, tested by case in project-visibility.test.ts.',
    'project-visibility.ts isOpenProject': 'Whether everybody sees a project, tested by case in project-visibility.test.ts.',
    'project-visibility.ts unseenProjects': 'The private projects a caller does not see, tested by case in project-visibility.test.ts.',
    'project-visibility.ts seesProject': 'Whether a visibility covers a project, tested by case in project-visibility.test.ts.',
    'project-visibility.ts seesEveryPrivateProject': "Whose role sees every private project, tested by case in project-visibility.test.ts.",
    'project-visibility.ts whoWouldSee': 'The rule asked of a project as it would stand (8.4d), tested by case in project-visibility.test.ts.',
    'project-visibility.ts guestsWhoSee': 'The guests of a project among several people (8.4f), tested by case in project-visibility.test.ts.',
    'project-visibility.ts seesTheWorkspacesOwn': 'Whether what belongs to no project may be read (8.4f), tested by case in project-visibility.test.ts.',
    'project-visibility.ts ofTheWorkspace': 'A part of a query fragment, tested by case in project-visibility.test.ts.',
    'project-visibility.ts seesProjectOrNone': 'The same of what may belong to no project, tested by case in project-visibility.test.ts.',
    'project-visibility.ts ofVisibleProjectWhere': 'A query fragment, tested by case in project-visibility.test.ts.',
    'project-visibility.ts projectRowVisibilityWhere': 'A query fragment, tested by case below.',
    'project-visibility.ts deletedProjectVisibilityWhere': 'A query fragment, tested by case in project-visibility.test.ts.',
    'project-visibility.ts projectVisibilityWhere': 'A query fragment, tested by case below.',
    'project-visibility.ts projectVisibilityArgs': "The visibility as the search functions' arguments (A11); tests/integration/pm-search-definer.test.ts holds it by case.",
};

beforeEach(() => {
    mockHolds.mockClear();
    mockAudit.mockClear();
});

describe("the PM module's policies", () => {
    it('reads every policy file of the module', () => {
        expect(modules.map(([f]) => f)).toContain('work-config.ts');
        expect(fns(/^may/).length).toBeGreaterThan(0);
        expect(fns(/^assertCan/).length).toBeGreaterThan(0);
    });

    it('holds every exported function to a rule: generic, case by case, or named as no rule', () => {
        const generic = (e: { name: string; fn: Fn }) => /^(may|assertCan)|Affordances$/.test(e.name) && e.fn.length <= 1;
        const loose = exportedFns.map((e) => ({ ...e, key: `${e.file} ${e.name}` })).filter((e) => !generic(e) && !TESTED_CASE_BY_CASE.has(e.key) && !(e.key in NOT_A_RULE));
        expect(loose.map((e) => e.key)).toEqual([]);
    });

    it.each(fns(/^may/))('%s: the OWNER holds it, a person with no role in the module does not', (_name, may) => {
        expect(may(OWNER)).toBe(true);
        expect(may(NOBODY)).toBe(false);
    });

    it.each(fns(/^assertCan/))('%s: admits the OWNER, refuses a person with no role with a 403 and an audit entry', async (_name, assert) => {
        await expect(assert(OWNER)).resolves.toBeUndefined();
        expect(mockAudit).not.toHaveBeenCalled();
        await expect(assert(NOBODY)).rejects.toMatchObject({ status: 403 });
        expect(mockHolds).toHaveBeenCalled();
        expect(mockAudit).toHaveBeenCalledTimes(1);
        expect(mockAudit.mock.calls[0]).toEqual([expect.objectContaining({ action: 'AUTHZ_DENIED', tenantId: 'tn-1', userId: 'u-1' })]);
    });

    it.each(fns(/Affordances$/))('%s: offers everything to the OWNER and nothing to a person with no role', (_name, affordances) => {
        const all = affordances(OWNER) as Record<string, boolean | readonly string[]>;
        const none = affordances(NOBODY) as Record<string, boolean | readonly string[]>;
        expect(Object.keys(all).length).toBeGreaterThan(0);
        // One that lists the keys a person holds (`heldKeys`) offers some, or none.
        expect(Object.values(all).every((v) => v === true || (Array.isArray(v) && v.length > 0))).toBe(true);
        expect(Object.values(none).every((v) => v === false || (Array.isArray(v) && v.length === 0))).toBe(true);
    });
});

describe("the first steps on My Work (8.2)", () => {
    const { assertCanMakeSampleProject, firstStepsFor, mayMakeSampleProject } = jest.requireActual('@/app-layer/policies/pm/first-steps') as typeof import('@/app-layer/policies/pm/first-steps');
    const saved = process.env.PM_IMPORTS;
    beforeEach(() => {
        process.env.PM_IMPORTS = '1';
    });
    afterEach(() => {
        if (saved === undefined) delete process.env.PM_IMPORTS;
        else process.env.PM_IMPORTS = saved;
    });

    /** The module role `pmRole` on the inflect role `role`. */
    const as = (pmRole: string | null, role: Role) => {
        const moduleRoles = pmRole ? { PM: pmRole } : {};
        return { ...ctxOf(pmRole), role, appPermissions: withModuleRoles(getPermissionsForRole(role), moduleRoles as never) };
    };

    it('each step is offered only to somebody who may take it, and none to a Viewer, a Guest or a stranger', () => {
        expect(firstStepsFor(as('OWNER', 'OWNER'))).toEqual(['project', 'item', 'people', 'import', 'view']);
        expect(firstStepsFor(as('ADMIN', 'ADMIN'))).toEqual(['project', 'item', 'people', 'import', 'view']);
        // The members' page is the Platform's: a module Admin who is an editor there is not sent to it.
        expect(firstStepsFor(as('ADMIN', 'EDITOR'))).toEqual(['project', 'item', 'import', 'view']);
        expect(firstStepsFor(as('MEMBER', 'EDITOR'))).toEqual(['project', 'item', 'view']);
        for (const none of [as('VIEWER', 'READER'), as('GUEST', 'EDITOR'), as(null, 'OWNER')]) expect(firstStepsFor(none)).toEqual([]);
        process.env.PM_IMPORTS = '0';
        expect(firstStepsFor(as('OWNER', 'OWNER'))).toEqual(['project', 'item', 'people', 'view']);
    });

    it('the sample project is for whoever may both make and delete one, in person', async () => {
        for (const yes of [as('OWNER', 'OWNER'), as('ADMIN', 'EDITOR')]) expect(mayMakeSampleProject(yes)).toBe(true);
        const key = { ...OWNER, apiKeyId: 'key-1' };
        for (const not of [as('MEMBER', 'EDITOR'), as('VIEWER', 'READER'), as('GUEST', 'EDITOR'), key]) expect(mayMakeSampleProject(not)).toBe(false);
        await expect(assertCanMakeSampleProject(as('MEMBER', 'EDITOR'))).rejects.toMatchObject({ status: 403 });
        await expect(assertCanMakeSampleProject(key)).rejects.toMatchObject({ status: 403, details: expect.objectContaining({ reason: 'NOT_A_PERSON' }) });
    });
});

describe("the PM module's recipient lists", () => {
    const { assertCanManageListsOf } = jest.requireActual('@/app-layer/policies/pm/recipient-list') as typeof import('@/app-layer/policies/pm/recipient-list');

    it("a workspace list takes the administration key, a project's the key that edits projects", async () => {
        for (const role of ['OWNER', 'ADMIN']) for (const scope of [null, 'p-1']) await expect(assertCanManageListsOf(ctxOf(role), scope)).resolves.toBeUndefined();
        await expect(assertCanManageListsOf(ctxOf('MEMBER'), 'p-1')).resolves.toBeUndefined();
        await expect(assertCanManageListsOf(ctxOf('MEMBER'), null)).rejects.toMatchObject({ status: 403 });
        for (const role of ['VIEWER', null]) for (const scope of [null, 'p-1']) await expect(assertCanManageListsOf(ctxOf(role), scope)).rejects.toMatchObject({ status: 403 });
        expect(mockAudit).toHaveBeenCalledTimes(5);
    });
});

describe("the PM module's checklists (A33)", () => {
    const { assertCanManageChecklistsOf, mayManageChecklistsOf, mayRecordChecklists } = jest.requireActual('@/app-layer/policies/pm/checklist') as typeof import('@/app-layer/policies/pm/checklist');

    it("a workspace checklist takes the administration key too, a project's the checklist key alone; a Viewer only reads", async () => {
        for (const role of ['OWNER', 'ADMIN']) for (const scope of [null, 'p-1']) await expect(assertCanManageChecklistsOf(ctxOf(role), scope)).resolves.toBeUndefined();
        await expect(assertCanManageChecklistsOf(ctxOf('MEMBER'), 'p-1')).resolves.toBeUndefined();
        await expect(assertCanManageChecklistsOf(ctxOf('MEMBER'), null)).rejects.toMatchObject({ status: 403 });
        for (const role of ['VIEWER', null]) for (const scope of [null, 'p-1']) await expect(assertCanManageChecklistsOf(ctxOf(role), scope)).rejects.toMatchObject({ status: 403 });
        expect(mockAudit).toHaveBeenCalledTimes(5);
        expect(['OWNER', 'MEMBER', 'VIEWER'].map((r) => [mayManageChecklistsOf(ctxOf(r), null), mayManageChecklistsOf(ctxOf(r), 'p-1'), mayRecordChecklists(ctxOf(r))])).toEqual([
            [true, true, true],
            [false, true, true],
            [false, false, false],
        ]);
    });
});

describe('firms (8.4h)', () => {
    const firms = jest.requireActual('@/app-layer/policies/pm/firms') as typeof import('@/app-layer/policies/pm/firms');
    const ROLES = ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER', 'GUEST', null] as const;

    it('an Owner and an Admin keep them, and only a signed-in person; the page is read with the settings', async () => {
        expect(ROLES.filter((r) => firms.mayManageFirms(ctxOf(r)))).toEqual(['OWNER', 'ADMIN']);
        for (const role of ['OWNER', 'ADMIN']) await expect(firms.assertCanManageFirms(ctxOf(role), 'f-1')).resolves.toBeUndefined();
        for (const role of ['MEMBER', 'VIEWER', 'GUEST', null]) await expect(firms.assertCanManageFirms(ctxOf(role), 'f-1')).rejects.toMatchObject({ status: 403 });
        for (const over of [{ apiKeyId: 'key-1' }, { agentId: 'agent-1' }, { actorType: 'JOB' as const }]) {
            expect(firms.mayManageFirms({ ...OWNER, ...over })).toBe(false);
            await expect(firms.assertCanManageFirms({ ...OWNER, ...over })).rejects.toMatchObject({ status: 403 });
        }
        await expect(firms.assertCanReadFirms(ctxOf('MEMBER'))).rejects.toMatchObject({ status: 403 });
    });

    it('a guest says of no item that it waits on a firm', () => {
        expect([firms.namesFirms(OWNER), firms.namesFirms({ ...ctxOf('GUEST'), projectGuest: { needs: 'CONTRIBUTE' } })]).toEqual([true, false]);
    });
});

describe("guests of a project (8.4g)", () => {
    const guests = jest.requireActual('@/app-layer/policies/pm/guests') as typeof import('@/app-layer/policies/pm/guests');
    const ROLES = ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER', 'GUEST', null] as const;
    const NOT_PEOPLE = [{ apiKeyId: 'key-1' }, { agentId: 'agent-1' }, { actorType: 'JOB' as const }];

    it('an Owner and an Admin invite, change and end; only an Owner turns guests on', async () => {
        expect(ROLES.filter((r) => guests.mayManageGuests(ctxOf(r)))).toEqual(['OWNER', 'ADMIN']);
        expect(ROLES.filter((r) => guests.mayChangeGuestSettings(ctxOf(r)))).toEqual(['OWNER']);
        expect((['OWNER', 'ADMIN', 'MEMBER', 'VIEWER', 'GUEST'] as const).filter((r) => guests.letsGuestsIn(pmPermissionsForRole(r)))).toEqual(['OWNER', 'ADMIN']);
        for (const role of ['OWNER', 'ADMIN']) await expect(guests.assertCanManageGuests(ctxOf(role), 'p-1')).resolves.toBeUndefined();
        for (const role of ['MEMBER', 'VIEWER', 'GUEST', null]) await expect(guests.assertCanManageGuests(ctxOf(role), 'p-1')).rejects.toMatchObject({ status: 403 });
        for (const role of ['ADMIN', 'MEMBER']) await expect(guests.assertCanChangeGuestSettings(ctxOf(role))).rejects.toMatchObject({ status: 403 });
        expect(mockAudit).toHaveBeenCalledTimes(6);
    });

    it("an API key, an agent and a job open no door to the outside, whatever their owner's role", async () => {
        for (const over of NOT_PEOPLE) {
            const ctx = { ...OWNER, ...over };
            expect([guests.mayManageGuests(ctx), guests.mayChangeGuestSettings(ctx)]).toEqual([false, false]);
            for (const asked of [guests.assertCanManageGuests(ctx, 'p-1'), guests.assertCanChangeGuestSettings(ctx)]) await expect(asked).rejects.toMatchObject({ status: 403, details: { reason: 'NOT_A_PERSON' } });
        }
    });
});

describe("the PM module's status reports (7.4b)", () => {
    const reports = jest.requireActual('@/app-layer/policies/pm/status-report') as typeof import('@/app-layer/policies/pm/status-report');
    const { assertCanReadStatusReports, assertCanWriteStatusReports, assertScheduledDraft, readsStatusReports, writesStatusReports } = reports;
    const refusalOf = async (asked: Promise<void>) => asked.then(() => 'passed', (err: { details?: { reason?: string }; status?: number }) => err.details?.reason ?? err.status);

    it('whoever may see the Status page and edit the project writes them; each of the four keys counts', () => {
        expect(['OWNER', 'ADMIN', 'MEMBER', 'VIEWER', 'GUEST'].map((r) => writesStatusReports(ctxOf(r).appPermissions))).toEqual([true, true, true, false, false]);
        const without = (domain: 'pm_projects' | 'pm_work_items' | 'pm_analytics', action: 'view' | 'edit') => {
            const permissions = structuredClone(ctxOf('OWNER').appPermissions);
            (permissions[domain] as Record<string, boolean>)[action] = false;
            return writesStatusReports(permissions);
        };
        expect([without('pm_projects', 'view'), without('pm_projects', 'edit'), without('pm_work_items', 'view'), without('pm_analytics', 'view')]).toEqual([false, false, false, false]);
    });

    it('an API key, an agent and a job are refused with every key held', async () => {
        const asked = [{ apiKeyId: 'k' }, { agentId: 'a' }, { actorType: 'JOB' as const }].flatMap((who) => [assertCanReadStatusReports, assertCanWriteStatusReports].map((ask) => ask({ ...ctxOf('OWNER'), ...who })));
        const refused = (await Promise.allSettled(asked)).map((r) => (r.status === 'rejected' ? r.reason.details?.reason : 'passed'));
        expect(refused).toEqual(Array.from({ length: 6 }, () => 'NOT_A_PERSON'));
    });

    it('whoever may see the Status page is sent one, a Guest never (7.4c)', () => {
        expect(['OWNER', 'ADMIN', 'MEMBER', 'VIEWER', 'GUEST'].map((r) => readsStatusReports(ctxOf(r).appPermissions))).toEqual([true, true, true, true, false]);
    });

    it("the schedule's door opens for a job with a writer's rights, and for nobody else (7.4c)", async () => {
        const JOB = { actorType: 'JOB' as const };
        const asked = [
            { ...ctxOf('OWNER'), ...JOB },
            { ...ctxOf('MEMBER'), ...JOB },
            { ...ctxOf('VIEWER'), ...JOB },
            { ...ctxOf('GUEST'), ...JOB },
            ctxOf('OWNER'),
            { ...ctxOf('OWNER'), apiKeyId: 'k' },
            { ...ctxOf('OWNER'), ...JOB, apiKeyId: 'k' },
            { ...ctxOf('OWNER'), ...JOB, agentId: 'a' },
        ].map((ctx) => refusalOf(assertScheduledDraft(ctx, 'definition-1')));
        const refused = await Promise.all(asked);
        expect([refused.slice(0, 2), refused.slice(4)]).toEqual([['passed', 'passed'], ['NOT_THE_SCHEDULE', 'NOT_THE_SCHEDULE', 'NOT_THE_SCHEDULE', 'NOT_THE_SCHEDULE']]);
        expect(refused.slice(2, 4)).not.toContain('passed');
    });
});

describe("the PM module's time rules", () => {
    const time = jest.requireActual('@/app-layer/policies/pm/time') as typeof import('@/app-layer/policies/pm/time');
    const ROLES = ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER', 'GUEST', null] as const;
    const holders = (may: (ctx: ReturnType<typeof ctxOf>) => boolean) => ROLES.filter((r) => may(ctxOf(r)));

    it('each role: who sees, records and decides time, and who changes the settings', () => {
        expect(holders(time.mayViewTime)).toEqual(['OWNER', 'ADMIN', 'MEMBER', 'VIEWER']);
        expect(holders(time.mayRecordTime)).toEqual(['OWNER', 'ADMIN', 'MEMBER']);
        expect(holders(time.mayDecideTime)).toEqual(['OWNER', 'ADMIN']);
        expect(holders(time.mayManageTimeSettings)).toEqual(['OWNER', 'ADMIN']);
    });

    it('a week of their own is offered to whoever records time, and to whoever sees it while the module may only be read', () => {
        expect(holders(time.hasOwnWeek)).toEqual(['OWNER', 'ADMIN', 'MEMBER']);
        const canceled = (role: (typeof ROLES)[number]) => ({ ...ctxOf(role), readOnlyModules: ['PM' as const] });
        expect(ROLES.filter((r) => time.hasOwnWeek(canceled(r)))).toEqual(['OWNER', 'ADMIN', 'MEMBER', 'VIEWER']);
    });

    it.each([
        ['OWNER', true],
        ['ADMIN', true],
        ['MEMBER', false],
        ['VIEWER', false],
        ['GUEST', false],
        [null, false],
    ] as const)('rates and amounts, role %s: %s (A20b; decision 274)', async (role, reads) => {
        expect(time.mayManageRates(ctxOf(role))).toBe(reads);
        const asked = time.assertCanManageRates(ctxOf(role));
        if (reads) return expect(asked).resolves.toBeUndefined();
        await expect(asked).rejects.toMatchObject({ status: 403 });
        expect(mockAudit).toHaveBeenCalledTimes(1);
    });

    it("an API key, an agent or a job never records time nor decides a week, whatever its owner's role", async () => {
        for (const over of [{ apiKeyId: 'key-1' }, { agentId: 'agent-1' }, { actorType: 'JOB' as const }]) {
            const ctx = { ...OWNER, ...over };
            expect([time.mayRecordTime(ctx), time.mayDecideTime(ctx)]).toEqual([false, false]);
            await expect(time.assertCanDecideTime(ctx, 'sheet-1')).rejects.toMatchObject({ status: 403, details: { reason: 'NOT_A_PERSON' } });
        }
        await expect(time.assertCanDecideTime(OWNER, 'sheet-1')).resolves.toBeUndefined();
        await expect(time.assertCanDecideTime(ctxOf('MEMBER'), 'sheet-1')).rejects.toMatchObject({ status: 403 });
        expect(mockAudit).toHaveBeenCalledTimes(4);
    });
});

describe("the PM module's calendar sync (A18a; Islestone's decisions 234 and 235)", () => {
    const calendar = jest.requireActual('@/app-layer/policies/pm/calendar-sync') as typeof import('@/app-layer/policies/pm/calendar-sync');
    const ROLES = ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER', 'GUEST', null] as const;
    const holders = (may: (ctx: ReturnType<typeof ctxOf>) => boolean) => ROLES.filter((r) => may(ctxOf(r)));

    it('each role: who turns it on, who connects a calendar, and whose is a read-only feed', () => {
        expect(holders(calendar.mayManageCalendarSync)).toEqual(['OWNER', 'ADMIN']);
        expect(holders(calendar.mayConnectCalendar)).toEqual(['OWNER', 'ADMIN', 'MEMBER', 'VIEWER']);
        expect(holders((ctx) => calendar.mayConnectCalendar(ctx) && calendar.calendarFeedIsReadOnly(ctx))).toEqual(['VIEWER']);
    });

    it("a calendar is a person's: an API key, an agent and a job are refused, audited", async () => {
        const refused = await Promise.all(
            [{ apiKeyId: 'key-1' }, { agentId: 'agent-1' }, { actorType: 'JOB' as const }].map((over) =>
                calendar.assertCanConnectCalendar({ ...OWNER, ...over }).catch((e: { details?: { reason?: string } }) => e.details?.reason),
            ),
        );
        expect(refused).toEqual(['NOT_A_PERSON', 'NOT_A_PERSON', 'NOT_A_PERSON']);
        expect(mockAudit).toHaveBeenCalledTimes(3);
    });
});

describe("the PM module's files (A31; Islestone's decisions 453 and 456)", () => {
    const file = jest.requireActual('@/app-layer/policies/pm/file') as typeof import('@/app-layer/policies/pm/file');
    const ROLES = ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER', 'GUEST', null] as const;
    const holders = async (assert: (ctx: ReturnType<typeof ctxOf>) => Promise<void>) => {
        const asked = await Promise.all(ROLES.map((role) => assert(ctxOf(role)).then(() => role, () => 'refused')));
        return asked.filter((r) => r !== 'refused');
    };

    it("attaching to an item takes the item's edit key, attaching to a comment being written the comment's", async () => {
        expect(await holders((ctx) => file.assertCanAttach(ctx, 'WORK_ITEM', 'item-1'))).toEqual(['OWNER', 'ADMIN', 'MEMBER']);
        const comment = await holders((ctx) => file.assertCanAttach(ctx, 'COMMENT', 'item-1'));
        const mayComment = ROLES.filter((role) => ctxOf(role).appPermissions.pm_work_items?.comment === true);
        expect(comment).toEqual(mayComment);
        expect(mockAudit).toHaveBeenCalledTimes(ROLES.length * 2 - 3 - mayComment.length);
    });

    it("an item's files are changed by its editors, a comment's by its author, neither in an archived project nor under the marked answer", () => {
        const live = { answerCommentId: null, project: { archivedAt: null } };
        const archived = { answerCommentId: null, project: { archivedAt: new Date() } };
        const may = (ask: (ctx: ReturnType<typeof ctxOf>) => boolean) => ROLES.filter((role) => ask(ctxOf(role)));
        expect(may((ctx) => file.mayChangeItemFiles(ctx, live))).toEqual(['OWNER', 'ADMIN', 'MEMBER']);
        const mayComment = ROLES.filter((role) => ctxOf(role).appPermissions.pm_work_items?.comment === true);
        expect(may((ctx) => file.mayAttachToComment(ctx, live))).toEqual(mayComment);
        expect([may((ctx) => file.mayChangeItemFiles(ctx, archived)), may((ctx) => file.mayAttachToComment(ctx, archived))]).toEqual([[], []]);
        const own = (ctx: ReturnType<typeof ctxOf>) => ({ id: 'c1', authorUserId: ctx.userId });
        expect(may((ctx) => file.mayRemoveCommentFile(ctx, own(ctx), live))).toEqual(mayComment);
        expect(may((ctx) => file.mayRemoveCommentFile(ctx, { id: 'c1', authorUserId: 'someone-else' }, live))).toEqual([]);
        expect(may((ctx) => file.mayRemoveCommentFile(ctx, own(ctx), { ...live, answerCommentId: 'c1' }))).toEqual([]);
    });

    it("a page's files are its editors', a comment's its author's, and an archived project's pages take none (A32a)", async () => {
        const held = (key: 'edit' | 'comment') => ROLES.filter((role) => ctxOf(role).appPermissions.pm_pages?.[key] === true);
        expect(held('edit')).toEqual(['OWNER', 'ADMIN', 'MEMBER']);
        expect(await holders((ctx) => file.assertCanAttachToPage(ctx, 'LISTED', 'page-1'))).toEqual(held('edit'));
        expect(await holders((ctx) => file.assertCanAttachToPage(ctx, 'COMMENT', 'page-1'))).toEqual(held('comment'));
        const live = { archived: false };
        const archived = { archived: true };
        const may = (ask: (ctx: ReturnType<typeof ctxOf>) => boolean) => ROLES.filter((role) => ask(ctxOf(role)));
        const own = (ctx: ReturnType<typeof ctxOf>) => ({ authorUserId: ctx.userId });
        expect([may((ctx) => file.mayChangePageFiles(ctx, live)), may((ctx) => file.mayAttachToPageComment(ctx, live)), may((ctx) => file.mayRemovePageCommentFile(ctx, own(ctx), live))]).toEqual([held('edit'), held('comment'), held('comment')]);
        expect([may((ctx) => file.mayChangePageFiles(ctx, archived)), may((ctx) => file.mayAttachToPageComment(ctx, archived)), may((ctx) => file.mayRemovePageCommentFile(ctx, own(ctx), archived)), may((ctx) => file.mayRemovePageCommentFile(ctx, { authorUserId: 'someone-else' }, live))]).toEqual([[], [], [], []]);
    });

    it('a held file is let out by the module’s Owner alone (A32b)', async () => {
        expect(await holders((ctx) => file.assertCanAllowFiles(ctx, 'attachment-1'))).toEqual(['OWNER']);
        expect(ROLES.filter((role) => file.mayAllowFiles(ctxOf(role)))).toEqual(['OWNER']);
    });

    it('the limits and the usage are an administrator’s', async () => {
        expect(await holders(file.assertCanManageFileSettings)).toEqual(['OWNER', 'ADMIN']);
        expect(await holders(file.assertCanReadFileSettings)).toEqual(ROLES.filter((role) => ctxOf(role).appPermissions.pm_admin?.view === true));
    });
});

describe("what a PM canvas offers (A30a, A30c; Islestone's decisions 381, 384 and 392 to 394)", () => {
    const { canvasAffordances } = jest.requireActual('@/app-layer/policies/pm/canvas') as typeof import('@/app-layer/policies/pm/canvas');

    it('follows the keys the routes ask: a viewer is offered the export alone', () => {
        expect(canvasAffordances(ctxOf('MEMBER'))).toEqual({ placeItems: true, createWorkItems: true, addDependencies: true, tidyUp: true, export: true });
        expect(canvasAffordances(ctxOf('VIEWER'))).toEqual({ placeItems: false, createWorkItems: false, addDependencies: false, tidyUp: false, export: true });
    });

    it("an archived project's canvas takes no write, and a dependency is the items' own", () => {
        expect(canvasAffordances(ctxOf('MEMBER'), { archived: true })).toEqual({ placeItems: false, createWorkItems: false, addDependencies: true, tidyUp: false, export: true });
    });
});

describe("the PM module's capacity and time off", () => {
    const workload = jest.requireActual('@/app-layer/policies/pm/workload') as typeof import('@/app-layer/policies/pm/workload');
    const ROLES = ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER', 'GUEST', null] as const;
    const holders = (may: (ctx: ReturnType<typeof ctxOf>) => boolean) => ROLES.filter((r) => may(ctxOf(r)));

    it('each role: who sees the page, records their own time off and manages everybody', () => {
        expect(holders(workload.mayViewWorkload)).toEqual(['OWNER', 'ADMIN', 'MEMBER', 'VIEWER']);
        expect(holders(workload.mayRecordOwnTimeOff)).toEqual(['OWNER', 'ADMIN', 'MEMBER', 'VIEWER']);
        expect(holders(workload.mayManageWorkload)).toEqual(['OWNER', 'ADMIN']);
        expect(workload.workloadAffordances(ctxOf('VIEWER'))).toEqual({ view: true, recordOwnTimeOff: true, manage: false });
    });

    it('the type is read by the person and by who manages workload, never by anyone else, a key or an agent', () => {
        expect(holders((ctx) => workload.mayReadTimeOffType(ctx, 'u-2'))).toEqual(['OWNER', 'ADMIN']);
        expect(workload.mayReadTimeOffType(ctxOf('VIEWER'), 'u-1')).toBe(true);
        expect(workload.mayReadTimeOffType({ ...OWNER, apiKeyId: 'key-1' }, 'u-1')).toBe(false);
        expect(workload.mayReadTimeOffType({ ...OWNER, agentId: 'agent-1' }, 'u-2')).toBe(false);
    });

    it("one's own time off asks the key, another's asks to manage; neither is a key's, an agent's or a job's", async () => {
        await expect(workload.assertCanWriteTimeOff(ctxOf('VIEWER'), 'u-1')).resolves.toBeUndefined();
        await expect(workload.assertCanWriteTimeOff(OWNER, 'u-2')).resolves.toBeUndefined();
        expect(mockAudit).not.toHaveBeenCalled();
        await expect(workload.assertCanWriteTimeOff(ctxOf('GUEST'), 'u-1')).rejects.toMatchObject({ status: 403, details: { reason: 'PM_WORKLOAD_TIME_OFF_REQUIRED' } });
        await expect(workload.assertCanWriteTimeOff(ctxOf('MEMBER'), 'u-2')).rejects.toMatchObject({ status: 403, details: { reason: 'PM_WORKLOAD_MANAGE_REQUIRED' } });
        const refused = await Promise.all([{ apiKeyId: 'key-1' }, { agentId: 'agent-1' }, { actorType: 'JOB' as const }].map((over) => workload.assertCanWriteTimeOff({ ...OWNER, ...over }, 'u-1').catch((e: { details?: { reason?: string } }) => e.details?.reason)));
        expect(refused).toEqual(['NOT_A_PERSON', 'NOT_A_PERSON', 'NOT_A_PERSON']);
        expect(mockAudit).toHaveBeenCalledTimes(5);
    });
});

describe("the PM module's comment rules", () => {
    const { commentAffordances, commentDeleteBasis, isMarkedAnswer, mayEditComment } = jest.requireActual('@/app-layer/policies/pm/comment') as typeof import('@/app-layer/policies/pm/comment');
    const own = { id: 'c-own', authorUserId: 'u-1' };
    const other = { id: 'c-other', authorUserId: 'u-2' };
    const noAnswer = { answerCommentId: null, mayMark: true };

    it('only the author edits, whatever their role', () => {
        expect(mayEditComment(OWNER, own)).toBe(true);
        expect(mayEditComment(NOBODY, own)).toBe(true);
        expect(mayEditComment(OWNER, other)).toBe(false);
    });

    it("the author deletes their own; the module's admins moderate another's; nobody else", () => {
        expect(commentDeleteBasis(NOBODY, own)).toBe('author');
        expect(commentDeleteBasis(OWNER, other)).toBe('moderation');
        expect(commentDeleteBasis(ctxOf('ADMIN'), other)).toBe('moderation');
        expect(commentDeleteBasis(ctxOf('MEMBER'), other)).toBeNull();
        expect(commentDeleteBasis(NOBODY, other)).toBeNull();
    });

    it('the buttons follow the same rules', () => {
        expect(commentAffordances(OWNER, other, noAnswer)).toEqual({ edit: false, delete: true, markAnswer: true, isAnswer: false });
        expect(commentAffordances(ctxOf('MEMBER'), own, noAnswer)).toEqual({ edit: true, delete: true, markAnswer: true, isAnswer: false });
        expect(commentAffordances(ctxOf('MEMBER'), other, { answerCommentId: null, mayMark: false })).toEqual({ edit: false, delete: false, markAnswer: false, isAnswer: false });
    });

    it('the marked answer is locked for its author and for an admin; the other comments are not (A10c)', () => {
        const marked = { answerCommentId: 'c-own', mayMark: true };
        expect(isMarkedAnswer(own, marked)).toBe(true);
        expect(isMarkedAnswer(other, marked)).toBe(false);
        expect(isMarkedAnswer(own, noAnswer)).toBe(false);
        expect(commentAffordances(OWNER, own, marked)).toEqual({ edit: false, delete: false, markAnswer: false, isAnswer: true });
        expect(commentAffordances(OWNER, other, marked)).toEqual({ edit: false, delete: true, markAnswer: true, isAnswer: false });
    });
});

describe("the PM module's saved-view rules", () => {
    const { mayChangeSavedView, maySaveSavedView, savedViewDeleteBasis } = jest.requireActual('@/app-layer/policies/pm/saved-view') as typeof import('@/app-layer/policies/pm/saved-view');
    const mine = (visibility: 'PERSONAL' | 'SHARED') => ({ createdByUserId: 'u-1', visibility });
    const theirs = (visibility: 'PERSONAL' | 'SHARED') => ({ createdByUserId: 'u-2', visibility });
    const VIEWER = ctxOf('VIEWER');

    it("saves a personal view with the create key, a shared one with the share key too; a Viewer saves personal views only", () => {
        expect(maySaveSavedView(OWNER, 'SHARED')).toBe(true);
        expect(maySaveSavedView(VIEWER, 'PERSONAL')).toBe(true);
        expect(maySaveSavedView(VIEWER, 'SHARED')).toBe(false);
        expect(maySaveSavedView(NOBODY, 'PERSONAL')).toBe(false);
    });

    it('only the creator changes a view, and a shared one (or making one shared) needs the share key', () => {
        expect(mayChangeSavedView(OWNER, mine('SHARED'))).toBe(true);
        expect(mayChangeSavedView(OWNER, theirs('SHARED'))).toBe(false);
        expect(mayChangeSavedView(VIEWER, mine('PERSONAL'))).toBe(true);
        expect(mayChangeSavedView(VIEWER, mine('PERSONAL'), 'SHARED')).toBe(false);
        expect(mayChangeSavedView(VIEWER, mine('SHARED'))).toBe(false);
        expect(mayChangeSavedView(NOBODY, mine('PERSONAL'))).toBe(false);
    });

    it("the creator deletes; the module's admins moderate another's shared view, never a personal one", () => {
        expect(savedViewDeleteBasis(VIEWER, mine('PERSONAL'))).toBe('creator');
        expect(savedViewDeleteBasis(OWNER, theirs('SHARED'))).toBe('moderation');
        expect(savedViewDeleteBasis(OWNER, theirs('PERSONAL'))).toBeNull();
        expect(savedViewDeleteBasis(ctxOf('MEMBER'), theirs('SHARED'))).toBeNull();
    });
});

describe("the PM module's pages, read by a tool (6.4e, 6.5d)", () => {
    const { mayReadPagesByTool } = jest.requireActual('@/app-layer/policies/pm/page') as typeof import('@/app-layer/policies/pm/page');
    const ASSISTANT = { askedInAssistant: true } as const;

    it('a person who asks the assistant and may read pages; no key, agent or job, and nobody by another way', () => {
        for (const role of ['OWNER', 'VIEWER']) expect(mayReadPagesByTool(ctxOf(role), ASSISTANT)).toBe(true);
        for (const role of ['GUEST', null]) expect(mayReadPagesByTool(ctxOf(role), ASSISTANT)).toBe(false);
        expect(mayReadPagesByTool(OWNER, {})).toBe(false);
        for (const by of [{ apiKeyId: 'k-1' }, { agentId: 'a-1' }, { actorType: 'JOB' as const }]) expect(mayReadPagesByTool({ ...OWNER, ...by }, ASSISTANT)).toBe(false);
    });
});

describe('who changes who sees a project (8.4d)', () => {
    const { mayManageWhoSees } = jest.requireActual('@/app-layer/policies/pm/work-config') as typeof import('@/app-layer/policies/pm/work-config');

    it.each([
        ['OWNER', true, true],
        ['ADMIN', true, true],
        ['MEMBER', false, true],
        ['VIEWER', false, false],
        ['GUEST', false, false],
        [null, false, false],
    ] as const)('role %s: of a project they see %s, of one they put themselves in %s', (role, seen, own) => {
        expect([mayManageWhoSees(ctxOf(role), false), mayManageWhoSees(ctxOf(role), true)]).toEqual([seen, own]);
    });

    it('never a key, an agent or a job, whatever it holds', () => {
        for (const by of [{ apiKeyId: 'k-1' }, { agentId: 'a-1' }, { actorType: 'JOB' as const }]) expect(mayManageWhoSees({ ...OWNER, ...by }, true)).toBe(false);
    });
});

describe("the PM module's review rules (A13a)", () => {
    const { isOwnWork, mayRespondToReview, reviewAffordances, reviewStandingBasis } = jest.requireActual('@/app-layer/policies/pm/review') as typeof import('@/app-layer/policies/pm/review');
    const item = (assigneeId: string | null = 'u-mia') => ({ assigneeId, closed: false, projectArchived: false });
    const round = (status: string, over: Partial<{ startedByUserId: string | null; stepCount: number; openStep: { id: string; namesViewer: boolean } | null }> = {}) => ({
        status,
        startedByUserId: 'u-sender',
        stepCount: 2,
        openStep: null,
        ...over,
    });
    const MEMBER = ctxOf('MEMBER');
    const VIEWER = ctxOf('VIEWER');

    it('the assignee, the sender or an admin may skip, and each only with the edit key; nobody else', () => {
        expect(reviewStandingBasis(MEMBER, item('u-1'), round('OPEN'))).toBe('assignee');
        expect(reviewStandingBasis(MEMBER, item(), round('OPEN', { startedByUserId: 'u-1' }))).toBe('sender');
        expect(reviewStandingBasis(ctxOf('ADMIN'), item(), round('OPEN'))).toBe('admin');
        expect(reviewStandingBasis(MEMBER, item(), round('OPEN'))).toBeNull();
        expect(reviewStandingBasis(MEMBER, item(null), null)).toBeNull();
        expect(reviewStandingBasis(VIEWER, item('u-1'), round('OPEN'))).toBeNull();
        expect(reviewAffordances(MEMBER, item('u-1'), round('OPEN')).skip).toBe(true);
        expect(reviewAffordances(MEMBER, item(), round('OPEN')).skip).toBe(false);
    });

    it('a named person answers for themselves, a Viewer included; never the assignee, a key, or a person with no role', () => {
        expect(isOwnWork('u-1', item('u-1'))).toBe(true);
        expect(isOwnWork('u-1', item(null))).toBe(false);
        expect(mayRespondToReview(VIEWER, item(), true)).toBe(true);
        expect(mayRespondToReview(VIEWER, item(), false)).toBe(false);
        expect(mayRespondToReview(OWNER, item('u-1'), true)).toBe(false);
        expect(mayRespondToReview({ ...OWNER, apiKeyId: 'k-1' }, item(), true)).toBe(false);
        expect(mayRespondToReview(NOBODY, item(), true)).toBe(false);
        expect(reviewAffordances(VIEWER, item(), round('OPEN', { openStep: { id: 'st-1', namesViewer: true } })).respondStepId).toBe('st-1');
        expect(reviewAffordances(VIEWER, item(), round('OPEN', { openStep: { id: 'st-1', namesViewer: false } })).respondStepId).toBeNull();
        expect(reviewAffordances(MEMBER, item('u-1'), round('OPEN', { openStep: { id: 'st-1', namesViewer: true } })).respondStepId).toBeNull();
    });

    it('anyone who edits plans steps, with a live round, none, or a new one after one ended', () => {
        for (const r of [null, round('PLANNED'), round('OPEN'), round('COMPLETED'), round('RETURNED'), round('WITHDRAWN')]) {
            expect(reviewAffordances(MEMBER, item(), r).editSteps).toBe(true);
            expect(reviewAffordances(VIEWER, item(), r).editSteps).toBe(false);
        }
    });

    it('sends a planned round with steps on an open item only, and withdraws an open one', () => {
        expect(reviewAffordances(MEMBER, item(), round('PLANNED')).send).toBe(true);
        expect(reviewAffordances(MEMBER, item(), round('PLANNED', { stepCount: 0 })).send).toBe(false);
        expect(reviewAffordances(MEMBER, { ...item(), closed: true }, round('PLANNED')).send).toBe(false);
        expect(reviewAffordances(MEMBER, item(), round('OPEN')).withdraw).toBe(true);
        expect(reviewAffordances(MEMBER, item(), round('PLANNED')).withdraw).toBe(false);
    });

    it('offers nothing to a person with no role, or on an archived project', () => {
        const opened = round('OPEN', { startedByUserId: 'u-1', openStep: { id: 'st-1', namesViewer: true } });
        const nothing = { editSteps: false, send: false, withdraw: false, skip: false, respondStepId: null };
        expect(reviewAffordances(NOBODY, item(), opened)).toEqual(nothing);
        expect(reviewAffordances(OWNER, { ...item(), projectArchived: true }, opened)).toEqual(nothing);
    });
});

describe("the PM module's goal rules", () => {
    const { assertCanSetHealth, goalAffordances, maySetHealth } = jest.requireActual('@/app-layer/policies/pm/goal') as typeof import('@/app-layer/policies/pm/goal');

    it('a Viewer reads goals and changes nothing; a Member manages them and links projects and items', () => {
        expect(goalAffordances(ctxOf('VIEWER'))).toEqual({ view: true, manage: false, setHealth: false, linkProject: false, setItemGoal: false });
        expect(goalAffordances(ctxOf('MEMBER'))).toEqual({ view: true, manage: true, setHealth: true, linkProject: true, setItemGoal: true });
        expect(goalAffordances(ctxOf('GUEST'))).toEqual({ view: false, manage: false, setHealth: false, linkProject: false, setItemGoal: false });
    });

    it('health is set by a person holding the key; an API key, an agent and a job are refused, audited', async () => {
        await expect(assertCanSetHealth(OWNER, 'Goal', 'g-1')).resolves.toBeUndefined();
        for (const extra of [{ apiKeyId: 'k-1' }, { agentId: 'a-1' }, { actorType: 'JOB' as const }]) {
            const actor = { ...OWNER, ...extra };
            mockAudit.mockClear();
            expect(maySetHealth(actor)).toBe(false);
            await expect(assertCanSetHealth(actor, 'Goal', 'g-1')).rejects.toMatchObject({ status: 403, details: { reason: 'NOT_A_PERSON' } });
            expect(mockAudit).toHaveBeenCalledTimes(1);
        }
        await expect(assertCanSetHealth(ctxOf('VIEWER'), 'Initiative', 'i-1')).rejects.toMatchObject({ status: 403 });
    });
});

describe("the PM module's public links (8.4e)", () => {
    const links = jest.requireActual('@/app-layer/policies/pm/public-link') as typeof import('@/app-layer/policies/pm/public-link');
    const ROLES = ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER', 'GUEST', null];
    const PROJECT = { projectId: 'p-1' };
    const PAGE = { pageId: 'page-1' };
    async function holders(ask: (ctx: ReturnType<typeof ctxOf>) => Promise<void>) {
        const out: Array<string | null> = [];
        for (const role of ROLES) if (await ask(ctxOf(role)).then(() => true, () => false)) out.push(role);
        return out;
    }

    it('an Owner or an Admin makes and ends one, an Owner alone turns them on, and whoever reads the subject reads of its link', async () => {
        for (const of of [PROJECT, PAGE]) expect(await holders((ctx) => links.assertCanShareWithAnyone(ctx, of))).toEqual(['OWNER', 'ADMIN']);
        expect(ROLES.filter((role) => links.mayShareWithAnyone(ctxOf(role)))).toEqual(['OWNER', 'ADMIN']);
        expect(await holders(links.assertCanSwitchPublicLinks)).toEqual(['OWNER']);
        expect(ROLES.filter((role) => links.maySwitchPublicLinks(ctxOf(role)))).toEqual(['OWNER']);
        expect(await holders((ctx) => links.assertCanReadSubject(ctx, PROJECT))).toEqual(ROLES.filter((role) => ctxOf(role).appPermissions.pm_projects?.view === true));
        expect(await holders((ctx) => links.assertCanReadSubject(ctx, PAGE))).toEqual(ROLES.filter((role) => ctxOf(role).appPermissions.pm_pages?.view === true));
    });

    it('an API key, an agent and a job never open a door to the outside, whoever made them; each refusal is audited', async () => {
        for (const extra of [{ apiKeyId: 'k-1' }, { agentId: 'a-1' }, { actorType: 'JOB' as const }]) {
            const actor = { ...OWNER, ...extra };
            expect([links.mayShareWithAnyone(actor), links.maySwitchPublicLinks(actor)]).toEqual([false, false]);
            for (const ask of [() => links.assertCanShareWithAnyone(actor, PROJECT), () => links.assertCanShareWithAnyone(actor, PAGE), () => links.assertCanSwitchPublicLinks(actor)]) {
                mockAudit.mockClear();
                await expect(ask()).rejects.toMatchObject({ status: 403, details: { reason: 'NOT_A_PERSON' } });
                expect(mockAudit).toHaveBeenCalledTimes(1);
            }
        }
    });
});

describe("the PM module's project visibility", () => {
    // No project is private here; project-visibility.test.ts has the private ones.
    const NONE_PRIVATE = { $queryRaw: async () => [] } as unknown as PrismaTx;

    it("sees every live project for a role that sees them all, none for anyone else", async () => {
        for (const role of ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER']) await expect(visibleProjects(ctxOf(role), NONE_PRIVATE)).resolves.toEqual({ kind: 'ALL' });
        await expect(visibleProjects(ctxOf(null), NONE_PRIVATE)).resolves.toEqual({ kind: 'GRANTED', projectIds: [] });
        await expect(visibleProjects(ctxOf('GUEST'), NONE_PRIVATE)).resolves.toEqual({ kind: 'GRANTED', projectIds: [], projectsOnly: true });
    });

    it('builds the project and item fragments, archived projects only when asked', () => {
        expect(projectRowVisibilityWhere({ kind: 'ALL' })).toEqual({ deletedAt: null, archivedAt: null });
        expect(projectRowVisibilityWhere({ kind: 'ALL' }, { includeArchived: true })).toEqual({ deletedAt: null });
        expect(projectRowVisibilityWhere({ kind: 'GRANTED', projectIds: ['p1'] })).toEqual({ deletedAt: null, archivedAt: null, id: { in: ['p1'] } });
        expect(projectVisibilityWhere({ kind: 'ALL' })).toEqual({ project: { deletedAt: null, archivedAt: null } });
        expect(projectVisibilityWhere({ kind: 'GRANTED', projectIds: [] }, { includeArchived: true })).toEqual({ project: { deletedAt: null }, projectId: { in: [] } });
        expect(JOB_PROJECT_VISIBILITY_WHERE).toEqual({ project: { deletedAt: null, archivedAt: null } });
    });
});

describe("the PM module's imports (A39a)", () => {
    const imports = jest.requireActual('@/app-layer/policies/pm/import') as typeof import('@/app-layer/policies/pm/import');

    it.each([
        ['OWNER', true, true],
        ['ADMIN', true, true],
        ['MEMBER', false, false],
        ['VIEWER', false, false],
        [null, false, false],
    ] as const)('role %s: imports %s, undoes an import %s', async (role, may, undo) => {
        const ctx = ctxOf(role);
        expect([imports.mayImport(ctx), imports.mayUndoImport(ctx)]).toEqual([may, undo]);
        expect(await imports.assertCanDeleteImported(ctx, 'import-1').then(() => true, (err: { status: number }) => err.status)).toBe(role === 'OWNER' || role === 'ADMIN' ? true : 403);
    });

    it('is a person’s: an API key acting for an owner imports nothing', async () => {
        const key = { ...OWNER, apiKeyId: 'key-1' };
        expect(imports.mayImport(key)).toBe(false);
        await expect(imports.assertCanImport(key)).rejects.toMatchObject({ status: 403, details: { reason: 'NOT_A_PERSON' } });
    });

    it('names the first key a person lacks for what an import writes, a project create only when it makes one', () => {
        expect(imports.missingImportKey(OWNER, { createsProject: true })).toBeNull();
        const keys = (over: Record<string, Record<string, boolean>>) => ({ appPermissions: { ...OWNER.appPermissions, ...over } as never });
        const noCreate = keys({ pm_projects: { ...(OWNER.appPermissions.pm_projects as never as Record<string, boolean>), create: false } });
        expect(imports.missingImportKey(noCreate, { createsProject: false })).toBeNull();
        expect(imports.missingImportKey(noCreate, { createsProject: true })).toContain('CREATE');
        expect(imports.missingImportKey(ctxOf('MEMBER'), { createsProject: false })).toContain('MANAGE');
    });

    it("asks a Jira import for its cycles' and its milestones' keys besides (A39d)", () => {
        const without = (domain: 'pm_cycles' | 'pm_projects', action: string) => ({ appPermissions: { ...OWNER.appPermissions, [domain]: { ...(OWNER.appPermissions[domain] as never as Record<string, boolean>), [action]: false } } as never });
        const asked = (ctx: Parameters<typeof imports.missingImportKey>[0]) => [imports.missingImportKey(ctx, { createsProject: false }), imports.missingImportKey(ctx, { createsProject: false, tracker: true })];
        expect(asked(OWNER)).toEqual([null, null]);
        expect(asked(without('pm_cycles', 'manage'))).toEqual([null, 'PM_CYCLES_MANAGE_REQUIRED']);
        expect(asked(without('pm_projects', 'edit'))).toEqual([null, 'PM_PROJECTS_EDIT_REQUIRED']);
    });
});

describe("the PM module's analytics", () => {
    const analytics = jest.requireActual('@/app-layer/policies/pm/analytics') as typeof import('@/app-layer/policies/pm/analytics');

    it.each([
        ['OWNER', { view: true, share: true, people: true }],
        ['ADMIN', { view: true, share: true, people: true }],
        ['MEMBER', { view: true, share: true, people: false }],
        ['VIEWER', { view: true, share: false, people: false }],
        ['GUEST', { view: false, share: false, people: false }],
        [null, { view: false, share: false, people: false }],
    ] as const)("role %s: %o (A22; the people key is the workspace's administrators')", (role, held) => {
        expect(analytics.analyticsAffordances(ctxOf(role))).toEqual(held);
    });
});

describe("the PM module's dashboard rules (A23b)", () => {
    const { dashboardAffordances, dashboardDeleteBasis, dashboardPageAffordances, mayChangeDashboard, maySaveDashboard } = jest.requireActual('@/app-layer/policies/pm/analytics') as typeof import('@/app-layer/policies/pm/analytics');
    const mine = (visibility: 'PERSONAL' | 'SHARED') => ({ createdByUserId: 'u-1', visibility });
    const theirs = (visibility: 'PERSONAL' | 'SHARED') => ({ createdByUserId: 'u-2', visibility });
    const MEMBER = ctxOf('MEMBER');
    const VIEWER = ctxOf('VIEWER');

    it.each([
        ['OWNER', true, true, 'moderation'],
        ['ADMIN', true, true, 'moderation'],
        ['MEMBER', true, true, null],
        ['VIEWER', true, false, null],
        ['GUEST', false, false, null],
        [null, false, false, null],
    ] as const)("role %s: saves a personal one %s, a shared one %s; deletes another's shared one as %s", (role, createPersonal, createShared, basis) => {
        expect(dashboardPageAffordances(ctxOf(role))).toEqual({ createPersonal, createShared });
        expect(dashboardDeleteBasis(ctxOf(role), theirs('SHARED'))).toBe(basis);
        expect(mayChangeDashboard(ctxOf(role), theirs('SHARED'))).toBe(false);
    });

    it('only the creator changes one, and a shared one (or making one shared) needs the share key', () => {
        expect(mayChangeDashboard(MEMBER, mine('SHARED'))).toBe(true);
        expect(mayChangeDashboard(VIEWER, mine('PERSONAL'))).toBe(true);
        expect(mayChangeDashboard(VIEWER, mine('PERSONAL'), 'SHARED')).toBe(false);
        expect(mayChangeDashboard(VIEWER, mine('SHARED'))).toBe(false);
        expect(mayChangeDashboard(NOBODY, mine('PERSONAL'))).toBe(false);
    });

    it("the creator deletes; the module's admins moderate a shared one, never a personal one", () => {
        expect(dashboardDeleteBasis(VIEWER, mine('PERSONAL'))).toBe('creator');
        expect(dashboardDeleteBasis(OWNER, theirs('PERSONAL'))).toBeNull();
        expect(dashboardAffordances(OWNER, theirs('SHARED'))).toEqual({ change: false, delete: true, share: true });
        expect(maySaveDashboard(VIEWER, 'SHARED')).toBe(false);
    });
});
