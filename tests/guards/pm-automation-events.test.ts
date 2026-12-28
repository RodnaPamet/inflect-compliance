/**
 * EVERY CHANGE THAT HAS AN AUTOMATION EVENT RECORDS IT (Islestone module A35a;
 * Islestone's owner decision 618 and its guard
 * `automation-event-catalog-coherence`, same licensor, widened).
 *
 * `AUTOMATION_EVENTS` (`src/lib/pm/automation/events.ts`) is what a rule may
 * wait for. A name there nobody records is a trigger a person can save and
 * that never fires; a writer that forgets one is a change no rule ever sees,
 * and nothing else would notice either.
 *
 *   1. Every catalogue name is passed to a recorder (`record…Event`)
 *      somewhere under `src/`, no reserved name is, and no name is both.
 *   2. A usecase function that writes an audit entry of {@link EVENT_OF}
 *      records that entry's event, in the same function. Every other audit
 *      action on a work item, a comment, a page, a cycle or a request is in
 *      {@link NOT_AN_EVENT} with its reason, so a new one has to be placed.
 *   3. A usecase function that calls a repository method which writes a work
 *      item and raises its version records an event, or is in
 *      {@link SILENT_WRITERS} with its reason: the writers no per-item audit
 *      entry names.
 *
 * Nothing in the lists is stale. Calls and actions are read on the AST; the
 * detectors prove themselves on planted sources.
 */
import { readFileSync } from 'node:fs';

import * as ts from 'typescript';

import { AUTOMATION_EVENT_NAMES, RESERVED_AUTOMATION_EVENTS } from '@/lib/pm/automation/events';

import { repoFiles, repoRelative } from '../helpers/repo-files';

/** The recorders, and the functions that write an entry and its event for their callers. */
const RECORDER = /^record(?:Automation|WorkItem|Page|Checklist|Rule)Event$|^recordPageEdited$/;
const RECORDING_HELPERS = new Set(['applyStateAudit', 'auditLabels', 'auditTriage', 'recordWaitingOn']);

/** Which event an audited change is. */
const EVENT_OF: Readonly<Record<string, readonly string[]>> = {
    WORK_ITEM_CREATED: ['WORK_ITEM_CREATED'],
    WORK_ITEM_UPDATED: ['WORK_ITEM_UPDATED'],
    WORK_ITEM_STATE_CHANGED: ['WORK_ITEM_STATE_CHANGED'],
    WORK_ITEM_ASSIGNED: ['WORK_ITEM_ASSIGNED'],
    WORK_ITEM_WAITING_ON_CHANGED: ['WORK_ITEM_WAITING_ON_CHANGED'],
    WORK_ITEM_LABELS_CHANGED: ['WORK_ITEM_LABELS_CHANGED'],
    WORK_ITEM_CUSTOM_FIELD_SET: ['WORK_ITEM_FIELD_CHANGED'],
    WORK_ITEM_CYCLE_CHANGED: ['WORK_ITEM_CYCLE_CHANGED'],
    WORK_ITEM_MILESTONE_CHANGED: ['WORK_ITEM_MILESTONE_CHANGED'],
    WORK_ITEM_GOAL_CHANGED: ['WORK_ITEM_GOAL_CHANGED'],
    WORK_ITEM_ESTIMATE_CHANGED: ['WORK_ITEM_ESTIMATE_CHANGED'],
    WORK_ITEM_RELATION_ADDED: ['WORK_ITEM_RELATION_ADDED'],
    WORK_ITEM_RELATION_REMOVED: ['WORK_ITEM_RELATION_REMOVED'],
    WORK_ITEM_REPARENTED: ['WORK_ITEM_MOVED'],
    WORK_ITEM_MOVED: ['WORK_ITEM_MOVED'],
    WORK_ITEM_DELETED: ['WORK_ITEM_DELETED'],
    WORK_ITEM_RESTORED: ['WORK_ITEM_RESTORED'],
    WORK_ITEM_REVIEW_ROUND_STARTED: ['REVIEW_ROUND_SENT'],
    WORK_ITEM_REVIEW_ROUND_ENDED: ['REVIEW_ROUND_COMPLETED', 'REVIEW_ROUND_RETURNED'],
    COMMENT_ADDED: ['COMMENT_ADDED'],
    CYCLE_COMPLETED: ['CYCLE_COMPLETED'],
    INTAKE_REQUEST_RECEIVED: ['INTAKE_REQUEST_RECEIVED'],
    // `auditTriage` writes every triage action's entry; three of them decide.
    'ACTION_AUDIT[action]': ['INTAKE_REQUEST_DECIDED'],
    CHECKLIST_RECORD_STARTED: ['CHECKLIST_RECORD_STARTED'],
    CHECK_RESULT_RECORDED: ['CHECK_RESULT_RECORDED'],
    CHECKLIST_SECTION_SIGNED_OFF: ['CHECKLIST_SECTION_SIGNED'],
    CHECKLIST_RECORD_MOVED: ['CHECKLIST_RECORD_MOVED'],
    CHECKLIST_RECORD_COMPLETED: ['CHECKLIST_RECORD_COMPLETED'],
    CHECKLIST_RECORD_CANCELLED: ['CHECKLIST_RECORD_CANCELLED'],
    PAGE_CREATED: ['PAGE_CREATED'],
    PAGE_RENAMED: ['PAGE_RENAMED'],
    PAGE_MOVED: ['PAGE_MOVED'],
    PAGE_DELETED: ['PAGE_DELETED'],
    PAGE_RESTORED: ['PAGE_RESTORED'],
    // `recordPageEdited` names the event itself.
    PAGE_EDITED: [],
    PAGE_COMMENT_ADDED: ['PAGE_COMMENT_ADDED'],
};

const NOT_OFFERED = 'Not in the catalogue (decision 618 names what a rule may wait for).';
/** Audited acts on an entity the catalogue names that are no event, each with its reason. */
const NOT_AN_EVENT: Readonly<Record<string, string>> = {
    WORK_ITEM_REORDERED: "A place in the list's order: the item's version does not change.",
    WORK_ITEMS_RESCHEDULED: "The drag's summary; each item it moved has its own WORK_ITEM_UPDATED.",
    WORK_ITEMS_CREATED_FROM_CANVAS: "The canvas's summary; each item it made has its own WORK_ITEM_CREATED.",
    WORK_ITEM_ANSWER_MARKED: 'The state the mark moves the item to is the event; the mark is none, as in Islestone.',
    WORK_ITEM_ANSWER_CLEARED: NOT_OFFERED,
    WORK_ITEM_LINKED: NOT_OFFERED,
    WORK_ITEM_UNLINKED: NOT_OFFERED,
    WORK_ITEM_MENTIONED: 'A mention rings the person it names; it is no event, as in Islestone.',
    WORK_ITEM_MENTIONS_REMOVED: NOT_OFFERED,
    WORK_ITEM_WATCHER_ADDED: NOT_OFFERED,
    WORK_ITEM_WATCHER_REMOVED: NOT_OFFERED,
    WORK_ITEM_WATCHERS_ADDED_FROM_LIST: NOT_OFFERED,
    WORK_ITEM_PEOPLE_TAKEN_OFF: 'People who lost sight of the project (8.4d): nobody decided anything about the work, as when a member is removed.',
    WORK_ITEM_REVIEWERS_CHANGED: 'A step inside a round; the round sent, completed and returned are the events.',
    WORK_ITEM_REVIEWER_WITHDRAWN: 'As above.',
    WORK_ITEM_REVIEW_STEPS_CHANGED: 'As above.',
    WORK_ITEM_REVIEW_STEP_OPENED: 'As above.',
    WORK_ITEM_REVIEW_STEP_SKIPPED: 'As above.',
    WORK_ITEM_REVIEW_RESPONDED: 'As above.',
    WORK_ITEM_REVIEW_RESPONSE_CHANGED: 'As above.',
    WORK_ITEM_DELEGATED: NOT_OFFERED,
    WORK_ITEM_DELEGATE_STOPPED: NOT_OFFERED,
    WORK_ITEM_DELEGATE_SESSION_ENDED: NOT_OFFERED,
    COMMENT_EMAIL_POSTED: "Beside the reply's own COMMENT_ADDED, which is the event (A38a).",
    COMMENT_EDITED: NOT_OFFERED,
    COMMENT_DELETED: NOT_OFFERED,
    COMMENT_MODERATED: NOT_OFFERED,
    PAGE_COMMENT_EDITED: NOT_OFFERED,
    PAGE_COMMENT_DELETED: NOT_OFFERED,
    PAGE_COMMENT_RESOLVED: NOT_OFFERED,
    PAGE_COMMENT_REOPENED: NOT_OFFERED,
    PAGE_EXPORTED: 'A read.',
    PAGE_MENTIONED: 'As WORK_ITEM_MENTIONED.',
    PAGE_MENTIONS_REMOVED: NOT_OFFERED,
    PAGE_VERSION_SAVED: NOT_OFFERED,
    PAGE_VERSION_RESTORED: "The restore is an edit of the page's content: its store records PAGE_EDITED.",
    PAGE_WATCHER_ADDED: NOT_OFFERED,
    PAGE_WATCHER_REMOVED: NOT_OFFERED,
    INTAKE_FOLLOW_UP_RECEIVED: NOT_OFFERED,
    INTAKE_REQUESTS_PURGED: 'Retention: the rows are gone.',
    INTAKE_REQUESTS_WOKEN: NOT_OFFERED,
    INTAKE_REQUEST_REQUESTER_CONFIRMED: NOT_OFFERED,
    CHECKLIST_RECORD_UPDATED: "The record's own name or recipient list, as in Islestone.",
    CHECKLIST_RECORD_PDF_EXPORTED: 'A read.',
    CHECKLIST_RECORD_PDF_FILED: "The module's own copy of a completion that was an event already (A32f).",
    CHECKLIST_RECORD_SENT: 'Telling the people of a completion that was an event already (A33e).',
    ELECTRICAL_PACK_PDF_FILED: "A copy of the drawing a person asked for (A34j).",
    CHECKLIST_SIGNER_NAMED: 'Who is asked to sign; the section signed off is the event.',
    // `auditCycle(…, action, …)`: a cycle created, changed or deleted by a person.
    action: 'A cycle made, changed or deleted by a person; its completion is the event (decision 618).',
};
const ENTITIES = new Set(['WorkItem', 'PmComment', 'Page', 'Cycle', 'IntakeRequest', 'ChecklistRecord', 'CheckResult', 'ChecklistSignOff']);

/** Functions that write a work item and raise its version without an event, each with its reason. */
const SILENT_WRITERS: Readonly<Record<string, string>> = {
    'work-item.ts softDeleteSubtrees': 'Its caller, `deleteWorkItem`, records the root: one event for the group, as in Islestone.',
    'work-item-answer.ts clearWorkItemAnswer': 'Taking an answer back is no event (WORK_ITEM_ANSWER_CLEARED).',
    'label.ts deleteLabel': "A label's removal from the workspace is the label's change, with one entry of its own; no event, as in Islestone.",
    'member-removal.ts clearPmRowsNamingMember':
        "A member's removal, in Platform's transaction: their items lose them with a counted entry each. No event, as in Islestone.",
    'project-outsiders.ts takeOutsidersOffItems': 'People who lost sight of the project (8.4d), with an entry an item. No event, as for a removed member.',
    'delegate-ask.ts askAgentInTx': 'The agent beside the assignee: not in the catalogue (WORK_ITEM_DELEGATED). An assignee it sets is recorded where every assignment is.',
    'delegate.ts removeDelegate': 'As above (WORK_ITEM_DELEGATE_STOPPED).',
    'work-item.ts softDeleteImportedItemsInTx': 'An import undone: no rule runs on what an import wrote or took back, as in Islestone (its decision 734).',
};

/** Audited changes that are an event anywhere else, `file.ts name ACTION`, each with why they record none here. */
const AUDITED_WITHOUT_EVENT: Readonly<Record<string, string>> = {
    'work-item-collab.ts addImportedCommentInTx COMMENT_ADDED': "A comment an import brought: no rule runs on it, as in Islestone (its decision 734).",
    'work-item-relations.ts addImportedRelationInTx WORK_ITEM_RELATION_ADDED': 'A relation an import brought: no rule runs on it, as in Islestone (its decision 734).',
};

interface Source {
    rel: string;
    text: string;
}
interface Fn {
    /** `file.ts name`. */
    at: string;
    actions: Array<{ entity: string; action: string }>;
    /** Names passed to a recorder, at any depth. */
    recorded: Set<string>;
    records: boolean;
    calls: Set<string>;
}

const calleeOf = (node: ts.CallExpression): string => {
    const e = node.expression;
    if (ts.isIdentifier(e)) return e.text;
    return ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression) ? `${e.expression.text}.${e.name.text}` : '';
};

function literalsIn(node: ts.Node): string[] {
    const out: string[] = [];
    const walk = (n: ts.Node) => {
        if (ts.isStringLiteralLike(n)) out.push(n.text);
        ts.forEachChild(n, walk);
    };
    walk(node);
    return out;
}

/** The audit actions an entry may carry: its literals, or the expression when it has none. */
function entryOf(call: ts.CallExpression): Array<{ entity: string; action: string }> {
    const arg = call.arguments[2];
    if (!arg || !ts.isObjectLiteralExpression(arg)) return [];
    const valueOf = (name: string): ts.Node | undefined => {
        const p = arg.properties.find((x) => x.name?.getText() === name);
        return p && ts.isPropertyAssignment(p) ? p.initializer : p?.name;
    };
    const entity = valueOf('entityType');
    const action = valueOf('action');
    if (!entity || !action) return [];
    const actions = ts.isConditionalExpression(action) ? [...literalsIn(action.whenTrue), ...literalsIn(action.whenFalse)] : ts.isStringLiteralLike(action) ? [action.text] : [action.getText()];
    return actions.map((a) => ({ entity: ts.isStringLiteralLike(entity) ? entity.text : entity.getText(), action: a }));
}

/** Every top-level function of the sources, with what it audits, records and calls. */
function functionsOf(sources: readonly Source[]): Fn[] {
    const out: Fn[] = [];
    for (const src of sources) {
        const sf = ts.createSourceFile(src.rel, src.text, ts.ScriptTarget.Latest, true);
        for (const st of sf.statements) {
            if (!ts.isFunctionDeclaration(st) || !st.name) continue;
            const fn: Fn = { at: `${src.rel.split('/').pop()} ${st.name.text}`, actions: [], recorded: new Set(), records: false, calls: new Set() };
            const walk = (n: ts.Node) => {
                if (ts.isCallExpression(n)) {
                    const callee = calleeOf(n);
                    fn.calls.add(callee);
                    if (callee === 'logEvent') fn.actions.push(...entryOf(n));
                    if (RECORDER.test(callee)) {
                        fn.records = true;
                        for (const l of n.arguments.flatMap(literalsIn)) fn.recorded.add(l);
                    }
                }
                ts.forEachChild(n, walk);
            };
            walk(st);
            out.push(fn);
        }
    }
    return out;
}

/** `Class.method` of each repository method that writes a work item and raises its version. */
function versionedWriters(sources: readonly Source[]): string[] {
    const out: string[] = [];
    for (const src of sources) {
        const sf = ts.createSourceFile(src.rel, src.text, ts.ScriptTarget.Latest, true);
        for (const st of sf.statements) {
            if (!ts.isClassDeclaration(st) || !st.name) continue;
            for (const m of st.members) {
                if (!ts.isMethodDeclaration(m)) continue;
                const text = m.getText();
                const writes = /\bworkItem\.(?:create|createMany|update|updateMany|upsert)\(/.test(text) || /(?:UPDATE|INSERT INTO)\s+"?pm"?\."WorkItem"/.test(text);
                const raises = /version: \{ increment: 1 \}|"version" = [\w".]*"version" \+ 1|\bworkItem\.create\(/.test(text);
                if (writes && raises) out.push(`${st.name.text}.${m.name.getText()}`);
            }
        }
    }
    return out;
}

const read = (under: string): Source[] =>
    repoFiles({ under, extensions: ['.ts', '.tsx'] })
        .map((abs) => ({ rel: repoRelative(abs), text: readFileSync(abs, 'utf8') }))
        .filter((s) => !s.rel.endsWith('.d.ts'));

const unrecorded = (fns: readonly Fn[]): string[] =>
    fns.flatMap((f) =>
        f.actions
            .filter(({ action }) => action in EVENT_OF && !(`${f.at} ${action}` in AUDITED_WITHOUT_EVENT))
            .filter(({ action }) => !f.records || EVENT_OF[action]!.some((e) => !f.recorded.has(e)))
            .map(({ action }) => `${f.at} audits ${action} and records no ${EVENT_OF[action]!.join(' or ') || 'event'}`),
    );
const unplaced = (fns: readonly Fn[]): string[] =>
    fns.flatMap((f) => f.actions.filter((a) => ENTITIES.has(a.entity) && !(a.action in EVENT_OF) && !(a.action in NOT_AN_EVENT)).map((a) => `${f.at} audits ${a.action}`));
const silent = (fns: readonly Fn[], writers: readonly string[]): string[] =>
    fns.filter((f) => writers.some((w) => f.calls.has(w)) && !f.records && ![...f.calls].some((c) => RECORDING_HELPERS.has(c))).map((f) => f.at);

describe('the automation events and the places that record them (decision 618)', () => {
    const everything = functionsOf(read('src'));
    const usecases = functionsOf(read('src/app-layer/usecases/pm'));
    const writers = versionedWriters(read('src/app-layer/repositories/pm'));

    it('reads a population that can fail', () => {
        expect(usecases.length).toBeGreaterThan(400);
        expect(writers).toContain('WorkItemRepository.updateVersioned');
        expect(writers).toContain('TeamRepository.moveItemsToState');
        expect(AUTOMATION_EVENT_NAMES.length).toBeGreaterThan(25);
    });

    it('every trigger is recorded somewhere, and no reserved name is', () => {
        const recorded = new Set(everything.flatMap((f) => [...f.recorded]));
        expect(AUTOMATION_EVENT_NAMES.filter((n) => !recorded.has(n))).toEqual([]);
        const reserved = Object.keys(RESERVED_AUTOMATION_EVENTS);
        expect(reserved.filter((n) => recorded.has(n) || (AUTOMATION_EVENT_NAMES as string[]).includes(n))).toEqual([]);
    });

    it('every audited change that is an event records it, in the same function', () => {
        expect(unrecorded(usecases)).toEqual([]);
        const written = new Set(usecases.flatMap((f) => f.actions.map((a) => a.action)));
        expect(Object.keys(EVENT_OF).filter((a) => !written.has(a))).toEqual([]);
        const audited = new Set(usecases.flatMap((f) => f.actions.map((a) => `${f.at} ${a.action}`)));
        expect(Object.keys(AUDITED_WITHOUT_EVENT).filter((at) => !audited.has(at))).toEqual([]);
    });

    it('every other audited act on those entities is placed, and no placement is stale', () => {
        expect(unplaced(usecases)).toEqual([]);
        const written = new Set(usecases.flatMap((f) => f.actions.filter((a) => ENTITIES.has(a.entity)).map((a) => a.action)));
        expect(Object.keys(NOT_AN_EVENT).filter((a) => !written.has(a))).toEqual([]);
    });

    it("every writer that raises an item's version records an event, or says why it does not", () => {
        expect(silent(usecases, writers).filter((at) => !(at in SILENT_WRITERS))).toEqual([]);
        const quiet = new Set(silent(usecases, writers));
        expect(Object.keys(SILENT_WRITERS).filter((at) => !quiet.has(at))).toEqual([]);
    });

    it('the detectors find what they look for (planted sources)', () => {
        const planted = functionsOf([
            {
                rel: 'src/app-layer/usecases/pm/a.ts',
                text: [
                    "export async function told(db, ctx) { await logEvent(db, ctx, { action: 'WORK_ITEM_ASSIGNED', entityType: 'WorkItem' }); recordWorkItemEvent(db, ctx, 'WORK_ITEM_ASSIGNED', item, {}); }",
                    "export async function mute(db, ctx) { await logEvent(db, ctx, { action: 'WORK_ITEM_ASSIGNED', entityType: 'WorkItem' }); }",
                    "export async function wrong(db, ctx) { await logEvent(db, ctx, { action: 'WORK_ITEM_DELETED', entityType: 'WorkItem' }); recordWorkItemEvent(db, ctx, 'WORK_ITEM_UPDATED', item, {}); }",
                    "export async function fresh(db, ctx) { await logEvent(db, ctx, { action: on ? 'WORK_ITEM_PINNED' : 'WORK_ITEM_REORDERED', entityType: 'WorkItem' }); }",
                    "async function quiet(db) { await WorkItemRepository.touch(db); } // recordWorkItemEvent('WORK_ITEM_UPDATED')",
                ].join('\n'),
            },
        ]);
        expect(unrecorded(planted)).toEqual([
            'a.ts mute audits WORK_ITEM_ASSIGNED and records no WORK_ITEM_ASSIGNED',
            'a.ts wrong audits WORK_ITEM_DELETED and records no WORK_ITEM_DELETED',
        ]);
        expect(unplaced(planted)).toEqual(['a.ts fresh audits WORK_ITEM_PINNED']);
        const repo = versionedWriters([
            {
                rel: 'src/app-layer/repositories/pm/WorkItemRepository.ts',
                text: 'export class WorkItemRepository { static async touch(db) { return db.workItem.updateMany({ data: { version: { increment: 1 } } }); } static async order(db) { return db.workItem.updateMany({ data: { sortKey } }); } }',
            },
        ]);
        expect(repo).toEqual(['WorkItemRepository.touch']);
        expect(silent(planted, repo)).toEqual(['a.ts quiet']);
    });
});
