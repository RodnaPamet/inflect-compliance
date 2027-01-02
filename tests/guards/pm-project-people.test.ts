/**
 * WHOEVER IS CHOSEN IS CHOSEN FOR A PROJECT, AND NO READ SEES EVERY PROJECT
 * UNLESS IT SAYS WHY (Islestone module 8.4a; Islestone's roadmap 8.4, same
 * licensor).
 *
 * A private project's records may name, ask and tell nobody who cannot open them.
 * That holds only while every function that chooses people is told which project it
 * is about, and while the one answer to "which projects does this person see"
 * (`visibleProjects`, `src/app-layer/policies/pm/project-visibility.ts`) is asked
 * rather than written down. So:
 *
 *   1. every function of `PmMemberRepository` takes `projectId`, or answers with what
 *      each person sees, or chooses nobody;
 *   2. every caller that says `null` for the project (it is about none) is named here
 *      with the reason;
 *   3. every `{ kind: 'ALL' }` handed to a read is named here with the reason: a
 *      job's own reading, whose people are chosen after it by (1);
 *   4. whether a project is private, and who is in it, is read by the one repository
 *      that answers (2) and (3) with it (8.4b), so no second rule grows beside the
 *      policy's.
 *
 * Whether the answers are right is `tests/integration/pm-project-canary.test.ts`'s.
 *
 * Population: the module's server files from git; the detectors prove themselves
 * against planted sources.
 */
import { readFileSync } from 'node:fs';
import ts from 'typescript';

import { repoFiles, repoRelative } from '../helpers/repo-files';

const REPOSITORY = 'src/app-layer/repositories/pm/PmMemberRepository.ts';
const PM = ['src/app-layer/usecases/pm', 'src/app-layer/repositories/pm', 'src/app-layer/notifications/pm', 'src/app-layer/policies/pm', 'src/app/api/t/[tenantSlug]/pm'];

/** Functions that answer each person with the projects they see: the caller asks per record (`seesProject`). */
const ANSWERS_SIGHT = ['activeSight', 'rolePage', 'sightOfHolders'];
/** Functions that choose nobody. */
const CHOOSES_NOBODY: Readonly<Record<string, string>> = {
    lockMembers: 'people a form names already, held while it is saved: they stay until somebody takes them off (8.1d)',
    lockMembership: 'one person, about their own row',
    guests: "the workspace's guests, whom a move or a clean-up asks about beside its people (8.4g): who of them does not see the project",
    contactsOf: 'the name and address of people already chosen, or who did something',
    lackOnlyASeat: 'people a write has just refused: whether a seat is why (8.1d)',
    lockLackingOnlyASeat: 'reviewers a type or a returned review names already: they stay named, and each is asked as their step opens (8.1d)',
    lacksOnlyASeatAt: 'whoever an email that waits to leave is for: whether a seat keeps them out (8.1d)',
    listNamed: 'whoever a page names; of them it offers those who are not marked, the people listNameable gives (8.1d)',
    namedIn: "the names of people a guest's own projects name already and who see them (8.4f)",
    partiesOf: 'the names of people a record names already',
    withoutSeat: 'people named already: for whom the module is closed for want of a seat (8.1d)',
    viewersAmong: 'people a project names already, with their roles: who of them does not see it (8.4d)',
    workloadPeople: "the workspace's people and their hours; those of a project the reader does not see have no name (C 12 of the plan)",
};

/** Who says there is no project, as `file#function: how many times`. */
const ABOUT_NO_PROJECT: Readonly<Record<string, string>> = {
    'usecases/pm/agent-reads.ts#getAgentWorkSetup: 1': "the workspace's people, by name",
    'usecases/pm/ai-use.ts#tellOfAiUse: 1': "the workspace's month of AI, to those who look after the module's settings (8.1c)",
    'usecases/pm/api-v1.ts#listApiMembers: 1': "the workspace's people, by name",
    'usecases/pm/work-item-views.ts#listPmMembers: 1': "the workspace's people where no project is asked for (8.4d's pickers ask for one)",
    'usecases/pm/bells.ts#ringTimesheetSubmitted: 2': "a person's week, over all their projects",
    'usecases/pm/bells.ts#ringTimesheetDecided: 1': "a person's own week",
    'usecases/pm/bells.ts#ringTimeOffChanged: 1': "a person's own days",
    'usecases/pm/bells.ts#tellRuleManagers: 1': 'a rule of the workspace, or the hour limit over all rules',
    'usecases/pm/bells.ts#ringChatConnectionStopped: 1': "the workspace's connection to Slack",
    'usecases/pm/bells.ts#ringChatChannelStopped: 1': 'a channel, which the bell does not name',
    'usecases/pm/bells.ts#ringImportEnded: 1': 'counts or a code, to whoever started the import',
    'usecases/pm/billable-rate.ts#setMemberRate: 1': "a person's own rate",
    'usecases/pm/chat-identity.ts#completeSlackLink: 1': 'the caller themselves',
    'usecases/pm/firms.ts#peopleSeen: 1': 'the people of the workspace on the Firms page, which names no project; a guest is told only to whoever sees a project of theirs (8.4h)',
    'usecases/pm/goal-shared.ts#assertLeadMember: 1': "a goal or an initiative, which are the workspace's",
    'usecases/pm/project-access.ts#assertMayBeIn: 1': 'whom a private project takes in: they do not see it yet (8.4d)',
    'usecases/pm/project-access.ts#peopleOfImportedProject: 1': 'whom a new private project takes in, of those who were in the earlier one (8.4d)',
    'usecases/pm/project-access.ts#whatChanges: 1': 'everybody, to say who loses a project and who gains it (8.4d)',
    'usecases/pm/project-crossing.ts#askWhoSees: 1': 'everybody, to say who loses what is moved and who gains it (8.4d)',
    'usecases/pm/project-outsiders.ts#everyOutsider: 1': 'everybody, for those who do not see the project: their bells about it end (8.4d)',
    'usecases/pm/timesheet-reminder.ts#remindWorkspaceToSubmit: 1': "a person's own week",
    'usecases/pm/work-item-review-defaults.ts#cleanDefaultSteps: 1': "a type's default reviewers, who are asked again for an item's project as a review opens",
    'usecases/pm/workload-shared.ts#lockActivePerson: 1': "a person's own hours and days",
    'usecases/pm/workload.ts#namedPeople: 1': "a filter of the workload page, by a list of the workspace",
};

/** Reads with a fixed `ALL`, as `file#function: how many`. The people each then tells are chosen for the record's project. */
const SEES_EVERY_PROJECT: Readonly<Record<string, string>> = {
    'policies/pm/project-visibility.ts#<top level>: 1': 'the one place that answers it',
    'policies/pm/project-visibility.ts#projectVisibilityWhere: 1': 'the part of a fragment that leaves out deleted projects; the ids stand beside it',
    'usecases/pm/bells.ts#writeWorkItemBells: 1': "the name of the rule that handed an item over, told to the item's own people as it does",
    'usecases/pm/checklist-record.ts#ringSignOffsAfterEvidence: 1': "the job that checked a file asks a section's signer",
    'usecases/pm/checklist-record-email.ts#finishChecklistRecordEmail: 1': 'the outbox, which asks again whether the reader may read the record',
    'usecases/pm/checklist-record-pdf-file.ts#readForPdf: 1': "the job that draws a record's PDF",
    'usecases/pm/checklist-record-send.ts#sendCompletedChecklistRecord: 1': "the job that tells a record's people",
    'usecases/pm/cycle-rollover.ts#rolloverTeamInTx: 1': "a team's cycle closes over all its projects: the trail's counts",
    'usecases/pm/owner-export.ts#exportedProject: 1': "the export of all the workspace's project data, which only the module's Owners may take (8.3a)",
    'usecases/pm/guest-invitation.ts#offersThatOpen: 1': "the projects a guest's invitation offers; whether whoever offered sees each is asked beside it (8.4g)",
    'usecases/pm/notification-digest.ts#mailPage: 3': "the digest's records in one read, each reader's asked after it with `seesProject`",
    'usecases/pm/status-report-email.ts#finishStatusReportEmail: 1': 'the outbox, which asks again whether the reader may read the report',
    'usecases/pm/status-report-send.ts#sendFiledStatusReport: 1': "the job that sends a report to its list",
    'usecases/pm/work-item-review-engine.ts#endOpenRoundsInState: 1': 'a state is deleted: every item of it closes',
    'usecases/pm/work-item-review-engine.ts#endOpenRoundsOnClose: 1': 'the items the caller has just closed',
    'usecases/pm/work-item-review-engine.ts#withdrawReviewerRowsOfUser: 1': 'a member leaves: every review that asks them goes on without them',
    'usecases/pm/work-item-review-engine.ts#withdrawReviewersWhoLostSight: 1': 'reviewers who lost the project: every review of it that asks them goes on without them (8.4d)',
    'usecases/pm/work-item-review-engine.ts#withdrawRowsAndSettle: 1': 'the items of the rows just withdrawn; a waiting step is settled with the sight its caller gives',
    'usecases/pm/workflow-state.ts#moveItemsBetweenStates: 1': 'who deletes a state moves every item of it',
    'usecases/pm/workload.ts#readCounted: 1': "a person's hours, whoever reads them: work of a project the reader does not see is told as hours alone (C 12 of the plan)",
};

const SHOWN = 'said to somebody who sees the project, beside its name (8.4d)';
/** Where the two tables' answer to "who sees it" is touched. Those that decide by it are the first; the others write it, or show it to whoever sees the project. */
const READS_WHO_IS_IN: Readonly<Record<string, string>> = {
    'policies/pm/project-visibility.ts#whoWouldSee': 'the rule itself, asked of a project as it would stand (8.4d)',
    'repositories/pm/PmMemberRepository.ts#namedIn': "the people of a guest's projects, among those the projects name (8.4f); the policy is asked whether each sees one",
    'repositories/pm/ProjectAccessRepository.ts#readAccess': 'the one place that reads it',
    'repositories/pm/ProjectAccessRepository.ts#countPlaces': 'in how many projects each guest is, for the limit and the lists of people (8.4g)',
    'repositories/pm/ProjectAccessRepository.ts#countPrivateHeld': 'how many private projects there are, for the limit (8.4d)',
    'repositories/pm/ProjectAccessRepository.ts#guestsAmong': 'the guests of the projects a reader sees, for the list of firms (8.4h)',
    'repositories/pm/ProjectAccessRepository.ts#guestsIn': 'which projects name a guest, and at what level: the other half of the one place (8.4f)',
    'repositories/pm/ProjectAccessRepository.ts#guestsOf': "a project's guests, for its page and for an act (8.4g)",
    'repositories/pm/ProjectAccessRepository.ts#hold': 'the row an act on who sees it holds (8.4d)',
    'repositories/pm/ProjectAccessRepository.ts#levelsOf': "a guest's own projects and levels, for what a page offers them (8.4g)",
    'repositories/pm/ProjectAccessRepository.ts#peopleOf': 'its people, for its page and for an act (8.4d)',
    'repositories/pm/ProjectAccessRepository.ts#placesOf': 'the projects of one guest, for an act on them (8.4g)',
    'repositories/pm/ProjectAccessRepository.ts#putGuestIn': 'an act: a guest let in, or let in again at another level (8.4g)',
    'repositories/pm/ProjectAccessRepository.ts#putIn': 'an act (8.4d)',
    'repositories/pm/ProjectAccessRepository.ts#setPrivate': 'an act: the one write of the flag on a project that stands (8.4d)',
    'repositories/pm/ProjectAccessRepository.ts#takeGuestOut': "an act: a guest's access ended (8.4g)",
    'repositories/pm/ProjectAccessRepository.ts#takeOut': 'an act (8.4d)',
    'repositories/pm/ProjectAccessRepository.ts#takeOutOfAll': "a member's removal",
    'repositories/pm/ProjectRepository.ts#<top level>': "a project's own columns",
    'repositories/pm/ProjectRepository.ts#create': 'a project that is private from its first moment (8.4d)',
    'repositories/pm/ProjectRepository.ts#listDeleted': SHOWN,
    'repositories/pm/SavedViewRepository.ts#<top level>': SHOWN,
    'repositories/pm/WebhookRepository.ts#<top level>': SHOWN,
    'repositories/pm/WorkItemRepository.ts#tombstoneProject': "a purged project's row is written back as it was",
    'src/app/api/t/[tenantSlug]/pm/projects/[projectId]/access/route.ts#<top level>': 'the request of the act (8.4d)',
    'usecases/pm/ai-use.ts#getAiUse': SHOWN,
    'usecases/pm/checklist.ts#<top level>': SHOWN,
    'usecases/pm/checklist.ts#listChecklistProjects': SHOWN,
    'usecases/pm/initiative.ts#getInitiative': SHOWN,
    'usecases/pm/intake-form.ts#listOpenIntakeForms': SHOWN,
    'usecases/pm/intake-settings.ts#listProjectIntakeSettings': SHOWN,
    'usecases/pm/intake-settings.ts#setProjectIntake': SHOWN,
    'usecases/pm/page.ts#findTree': SHOWN,
    'usecases/pm/project.ts#createImportedProjectInTx': "an import made afresh, of a source whose earlier project was private (8.4d)",
    'usecases/pm/project.ts#createProject': 'whoever makes a project may make it private at once (8.4d)',
    'usecases/pm/project.ts#listDeletedProjects': SHOWN,
    'usecases/pm/saved-view.ts#toSavedViewDto': SHOWN,
    'usecases/pm/webhook.ts#toData': SHOWN,
    'usecases/pm/work-import.ts#toDto': SHOWN,
    'usecases/pm/work-item-views.ts#getPmWorkItemViewConfig': SHOWN,
};

/** The one use case whose business it is (8.4d): it says who is in a project, and changes it. */
const THE_ACTS = 'usecases/pm/project-access.ts';

/** The writes that put a record that stands into another project, each with the use case that makes it. */
const MOVES: ReadonlyArray<{ write: RegExp; mover: string }> = [
    { write: /\bWorkItemRepository\.moveRow\(/, mover: 'usecases/pm/work-item-moves.ts' },
    { write: /\bPageRepository\.setTree\(/, mover: 'usecases/pm/page.ts' },
    { write: /\bclaim\(db, ctx, r, 'move'/, mover: 'usecases/pm/intake-request.ts' },
];
/** What each of them calls, in this order (`project-crossing.ts`). */
const CROSSING = ['holdBothEnds(', 'askWhoSees(', 'settleArrival('];

interface Source {
    rel: string;
    text: string;
}
const parse = ({ rel, text }: Source) => ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true);
const short = (rel: string) => rel.replace(/^src\/app-layer\//, '');

/** The named function or method a node stands in. */
function placeOf(node: ts.Node): string {
    for (let n: ts.Node | undefined = node.parent; n; n = n.parent) if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && n.name) return n.name.getText();
    return '<top level>';
}

const counted = (at: readonly string[]) => [...new Set(at)].map((place) => `${place}: ${at.filter((a) => a === place).length}`).sort();

interface Chooser {
    name: string;
    /** The type of its `projectId`, and where in the call it stands; null when it takes none. */
    project: { type: string; index: number } | null;
}
/** The static functions of the repository, with the project each takes. */
function choosers(source: Source): Chooser[] {
    const out: Chooser[] = [];
    const visit = (node: ts.Node) => {
        if (ts.isMethodDeclaration(node) && node.modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword) && !node.modifiers.some((m) => m.kind === ts.SyntaxKind.PrivateKeyword)) {
            const index = node.parameters.findIndex((p) => p.name.getText() === 'projectId');
            const p = node.parameters[index];
            out.push({ name: node.name.getText(), project: p ? { type: `${p.type?.getText() ?? ''}${p.questionToken || p.initializer ? ' optional' : ''}`, index } : null });
        }
        ts.forEachChild(node, visit);
    };
    visit(parse(source));
    return out;
}

/** Whether an expression says there is no project: `null`, or something that falls back to it. */
const saysNone = (e: ts.Expression | undefined): boolean =>
    e !== undefined && (e.kind === ts.SyntaxKind.NullKeyword || (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken && e.right.kind === ts.SyntaxKind.NullKeyword));

/** Every call of a chooser, or of the lists' resolver, that says there is no project. */
function aboutNone(sources: readonly Source[], taking: ReadonlyMap<string, number>): string[] {
    const at: string[] = [];
    for (const source of sources) {
        const visit = (node: ts.Node) => {
            if (ts.isCallExpression(node)) {
                const callee = node.expression.getText();
                const index = taking.get(callee.replace(/^PmMemberRepository\./, ''));
                const [, , input] = node.arguments;
                const listed = callee === 'resolveListRecipients' && input && ts.isObjectLiteralExpression(input) && input.properties.some((p) => ts.isPropertyAssignment(p) && p.name.getText() === 'projectId' && saysNone(p.initializer));
                if (listed || (callee.startsWith('PmMemberRepository.') && index !== undefined && saysNone(node.arguments[index]))) at.push(`${short(source.rel)}#${placeOf(node)}`);
            }
            ts.forEachChild(node, visit);
        };
        visit(parse(source));
    }
    return counted(at);
}

/** Every `{ kind: 'ALL' }` written as a value. */
function fixedSight(sources: readonly Source[]): string[] {
    const at: string[] = [];
    for (const source of sources) {
        const visit = (node: ts.Node) => {
            if (ts.isObjectLiteralExpression(node) && node.properties.some((p) => ts.isPropertyAssignment(p) && p.name.getText() === 'kind' && ts.isStringLiteralLike(p.initializer) && p.initializer.text === 'ALL')) at.push(`${short(source.rel)}#${placeOf(node)}`);
            ts.forEachChild(node, visit);
        };
        visit(parse(source));
    }
    return counted(at);
}

/** Every place that names `Project.isPrivate` or `ProjectMember`, in code or in SQL. */
function readsWhoIsIn(sources: readonly Source[]): string[] {
    const at = new Set<string>();
    for (const source of sources) {
        const visit = (node: ts.Node) => {
            const named = ts.isIdentifier(node) && ['isPrivate', 'projectMember'].includes(node.text);
            const inSql = (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) && /"(isPrivate|ProjectMember)"/.test(node.text);
            if (named || inSql) at.add(`${short(source.rel)}#${placeOf(node)}`);
            ts.forEachChild(node, visit);
        };
        visit(parse(source));
    }
    return [...at].sort();
}

const files = [...new Set(PM.flatMap((under) => repoFiles({ under, extensions: ['.ts'] })))].map((abs) => ({ rel: repoRelative(abs), text: readFileSync(abs, 'utf8') }));
const functions = choosers(files.find((f) => f.rel === REPOSITORY)!);
const taking = new Map(functions.flatMap((f) => (f.project ? [[f.name, f.project.index] as const] : [])));

describe('the people of a project', () => {
    it('reads the module (the population is real)', () => {
        expect(files.length).toBeGreaterThan(250);
        expect(functions.length).toBeGreaterThan(15);
        expect(taking.size).toBeGreaterThan(10);
    });

    it('every function that chooses people takes the project they are chosen for', () => {
        const other = [...ANSWERS_SIGHT, ...Object.keys(CHOOSES_NOBODY)].sort();
        expect(functions.filter((f) => f.project === null).map((f) => f.name).sort()).toEqual(other);
        // Never left out by accident: a caller with no project says so.
        expect(functions.filter((f) => f.project && !['string', 'string | null', 'OfProjects'].includes(f.project.type)).map((f) => `${f.name}: ${f.project!.type}`)).toEqual([]);
    });

    it('every caller that names no project is known, with why', () => {
        expect(aboutNone(files, taking)).toEqual(Object.keys(ABOUT_NO_PROJECT).sort());
    });

    it('every read that sees every project is known, with why', () => {
        expect(fixedSight(files)).toEqual(Object.keys(SEES_EVERY_PROJECT).sort());
    });

    it('whatever moves between projects says first who loses it and who gains it', () => {
        for (const { write, mover } of MOVES) {
            expect(files.filter((f) => write.test(f.text)).map((f) => short(f.rel))).toEqual([mover]);
            const text = files.find((f) => short(f.rel) === mover)!.text;
            const at = [...CROSSING.slice(0, 2).map((call) => text.indexOf(call)), text.search(write), text.indexOf(CROSSING[2]!)];
            expect(at.every((n) => n > 0)).toBe(true);
            expect([...at].sort((a, b) => a - b)).toEqual(at);
        }
        // And nobody else crosses: a fourth mover is named above with its write.
        expect(files.filter((f) => f.text.includes('askWhoSees(')).map((f) => short(f.rel)).sort()).toEqual([...MOVES.map((m) => m.mover), 'usecases/pm/project-crossing.ts'].sort());
    });

    it('whether a project is private, and who is in it, is read in one place', () => {
        expect(readsWhoIsIn(files).filter((at) => !at.startsWith(`${THE_ACTS}#`))).toEqual(Object.keys(READS_WHO_IS_IN).sort());
    });

    it('finds each of them in a planted source', () => {
        const planted = [
            {
                rel: 'src/app-layer/usecases/pm/planted.ts',
                text: `
                    // PmMemberRepository.roster(db, ctx, null) in a comment is no call.
                    export async function names(db, ctx, projectId) { return PmMemberRepository.roster(db, ctx, projectId); }
                    export async function all(db, ctx, projectId) { return [PmMemberRepository.roster(db, ctx, null), PmMemberRepository.roster(db, ctx, projectId ?? null)]; }
                    export async function list(db, ctx) { return resolveListRecipients(db, ctx, { listIds: [], projectId: null, may }); }
                    type V = { kind: 'ALL' };
                    export async function read(db, ctx) { return PageRepository.refsByIds(db, ctx, { kind: 'ALL' }, []); }`,
            },
        ];
        expect(aboutNone(planted, new Map([['roster', 2]]))).toEqual(['usecases/pm/planted.ts#all: 2', 'usecases/pm/planted.ts#list: 1']);
        expect(fixedSight(planted)).toEqual(['usecases/pm/planted.ts#read: 1']);
        const second = (text: string) => readsWhoIsIn([{ rel: 'src/app-layer/usecases/pm/planted.ts', text: `export async function own(db, id) { ${text} }` }]);
        expect(second('return db.project.findMany({ where: { isPrivate: false } });')).toEqual(['usecases/pm/planted.ts#own']);
        expect(second('return db.projectMember.findMany({});')).toEqual(['usecases/pm/planted.ts#own']);
        expect(second('return db.$queryRaw`SELECT ${id} FROM pm."ProjectMember"`;')).toEqual(['usecases/pm/planted.ts#own']);
        expect(second('return null; // ProjectMember, isPrivate')).toEqual([]);
        expect(choosers({ rel: 'x.ts', text: `class R { static a(db, ctx, projectId?: string) {} static b(db, ctx, ids: string[]) {} private static c(db) {} }` })).toEqual([
            { name: 'a', project: { type: 'string optional', index: 2 } },
            { name: 'b', project: null },
        ]);
    });
});
