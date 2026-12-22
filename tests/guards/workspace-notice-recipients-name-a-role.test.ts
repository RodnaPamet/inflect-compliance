/**
 * A read that decides who is told about a workspace's records says which roles
 * it admits.
 *
 * An ACTIVE membership does not say its holder may read the workspace. The
 * roles in `CONFINED_ROLES` (`src/lib/roles.ts`) reach one namespace of their
 * own and nothing outside it, while a record goes on naming the person who
 * owned, approved or reviewed it after they come back in such a role. So
 * `status: 'ACTIVE'` alone addresses the title of an internal record to
 * somebody who may not open it.
 *
 * What a sender does about it is its own rule: most leave both roles out, the
 * evidence-request senders keep a Client who was asked, the Client summary is
 * for Clients only. This asks each of them to say so, by naming `role` in the
 * read: as a filter, or selected so the code can decide.
 *
 * WHICH READS. A `tenantMembership.find*` is a recipient read when
 *
 *   - it sits in the job, notification or automation layer and selects an
 *     address;
 *   - its function writes a bell or an outbox row itself, and the read brings
 *     back more than the row's id;
 *   - its function is named for what it does: `notify…`, `…Recipient…`,
 *     `…Audience…`, `…EmailParties`.
 *
 * and, in the first two places, a nested `tenantMemberships` filter on
 * `status` is one too. There is no exemption list. A read that only confirms
 * the member somebody just named (`select: { id: true }`) picks nobody and is
 * not in the population; neither is a read whose ids are handed to another
 * function to notify, which is judged where the sending is.
 */
import * as fs from 'node:fs';
import * as ts from 'typescript';

import { repoFiles, repoRelative } from '../helpers/repo-files';

const SENDING_LAYERS = /^src\/app-layer\/(jobs|notifications|automation)\//;
const SEND_CALL = /^(enqueueEmail|sendEmail|create\w*Notifications?)$/;
const SENDING_DELEGATES = new Set(['notification', 'notificationOutbox']);
const RECIPIENT_FUNCTION = /^(?:notify)|recipient|audience|EmailParties/i;

interface RecipientRead {
    where: string;
    namesRole: boolean;
}

function calledName(call: ts.CallExpression): string {
    const e = call.expression;
    if (ts.isIdentifier(e)) return e.text;
    return ts.isPropertyAccessExpression(e) ? e.name.text : '';
}

/** `tenantMembership` for `db.tenantMembership.findMany(...)`. */
function delegateOf(call: ts.CallExpression): string {
    const e = call.expression;
    return ts.isPropertyAccessExpression(e) && ts.isPropertyAccessExpression(e.expression) ? e.expression.name.text : '';
}

function some(node: ts.Node, test: (n: ts.Node) => boolean): boolean {
    if (test(node)) return true;
    return ts.forEachChild(node, (child) => some(child, test) || undefined) ?? false;
}

function sends(node: ts.Node): boolean {
    return some(node, (n) => {
        if (!ts.isCallExpression(n)) return false;
        const name = calledName(n);
        return SEND_CALL.test(name) || (SENDING_DELEGATES.has(delegateOf(n)) && name.startsWith('create'));
    });
}

function keyOf(n: ts.Node): string | null {
    if (!ts.isPropertyAssignment(n) && !ts.isShorthandPropertyAssignment(n)) return null;
    return ts.isIdentifier(n.name) || ts.isStringLiteral(n.name) ? n.name.text : null;
}

/** The named functions around a node, outermost first. */
function functionsAround(node: ts.Node): { node: ts.Node; name: string }[] {
    const found: { node: ts.Node; name: string }[] = [];
    for (let p = node.parent; p; p = p.parent) {
        if (!ts.isFunctionLike(p)) continue;
        const name = p.name ?? (ts.isVariableDeclaration(p.parent) ? p.parent.name : undefined);
        if (name) found.unshift({ node: p, name: name.getText() });
    }
    return found;
}

/**
 * The read's arguments, with a `where` built in a variable replaced by that
 * variable's initializer, so the rule is read wherever it was written.
 */
function readShape(call: ts.CallExpression, scope: ts.Node): ts.Node[] {
    const nodes: ts.Node[] = [...call.arguments];
    const names = new Set<string>();
    for (const arg of call.arguments) {
        if (!ts.isObjectLiteralExpression(arg)) continue;
        for (const p of arg.properties) {
            if (keyOf(p) !== 'where') continue;
            if (ts.isShorthandPropertyAssignment(p)) names.add('where');
            else if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.initializer)) names.add(p.initializer.text);
        }
    }
    some(scope, (n) => {
        if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && names.has(n.name.text) && n.initializer) {
            nodes.push(n.initializer);
        }
        return false;
    });
    return nodes;
}

const namesRole = (nodes: ts.Node[]) => nodes.some((node) => some(node, (n) => keyOf(n) === 'role'));
const selectsAddress = (nodes: ts.Node[]) =>
    nodes.some((node) => some(node, (n) => keyOf(n) === 'email' || (ts.isPropertyAssignment(n) && keyOf(n) === 'user' && n.initializer.kind === ts.SyntaxKind.TrueKeyword)));

/** `select: { id: true }` and nothing else: a check on somebody already named. */
function onlyConfirms(call: ts.CallExpression): boolean {
    const [arg] = call.arguments;
    if (!arg || !ts.isObjectLiteralExpression(arg)) return false;
    const select = arg.properties.find((p) => keyOf(p) === 'select');
    if (!select || !ts.isPropertyAssignment(select) || !ts.isObjectLiteralExpression(select.initializer)) return false;
    return select.initializer.properties.map(keyOf).join() === 'id';
}

function recipientReads(rel: string, source: string): RecipientRead[] {
    const file = ts.createSourceFile(rel, source, ts.ScriptTarget.Latest, true);
    const inSendingLayer = SENDING_LAYERS.test(rel);
    const reads: RecipientRead[] = [];
    const add = (node: ts.Node, fn: string, roleNamed: boolean) => {
        const line = file.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        reads.push({ where: `${rel}:${line} (${fn || 'module'})`, namesRole: roleNamed });
    };

    const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node) && delegateOf(node) === 'tenantMembership' && calledName(node).startsWith('find')) {
            const around = functionsAround(node);
            const outer = around[0];
            const shape = readShape(node, outer?.node ?? file);
            const picksForASend = outer !== undefined && sends(outer.node) && !onlyConfirms(node);
            if (
                (inSendingLayer && selectsAddress(shape)) ||
                picksForASend ||
                around.some((f) => RECIPIENT_FUNCTION.test(f.name))
            ) {
                add(node, around.map((f) => f.name).join('.'), namesRole(shape));
            }
        }
        if (ts.isPropertyAssignment(node) && keyOf(node) === 'tenantMemberships' && some(node.initializer, (n) => keyOf(n) === 'status')) {
            const around = functionsAround(node);
            if (inSendingLayer || (around[0] !== undefined && sends(around[0].node))) {
                add(node, around.map((f) => f.name).join('.'), namesRole([node.initializer]));
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(file);
    return reads;
}

const JOB = 'src/app-layer/jobs/example.ts';
const USECASE = 'src/app-layer/usecases/example.ts';
const verdicts = (rel: string, source: string) => recipientReads(rel, source).map((r) => r.namesRole);

describe('a read that picks who is told about a workspace record names a role', () => {
    const files = repoFiles({ under: 'src', extensions: ['.ts'] });
    const reads = files.flatMap((abs) => {
        const source = fs.readFileSync(abs, 'utf8');
        return source.includes('tenantMembership') ? recipientReads(repoRelative(abs), source) : [];
    });

    it('finds the senders the product has, in each place a sender lives', () => {
        // Every assertion below is over `reads`, so an empty or shrunken
        // population would pass it by checking nothing.
        expect(reads.length).toBeGreaterThanOrEqual(25);
        const found = reads.map((r) => r.where).join('\n');
        for (const sender of [
            'jobs/client-request-digest.ts',
            'jobs/exception-expiry-monitor.ts',
            'jobs/access-review-reminder.ts',
            'notifications/digest-dispatcher.ts',
            'notifications/workspace-recipient.ts',
            'automation/action-executor.ts',
            'usecases/policy-attestation.ts',
            'usecases/report-recipients.ts',
            'usecases/task.ts',
        ]) {
            expect(found).toContain(sender);
        }
    });

    it('every one of them names a role', () => {
        expect(reads.filter((r) => !r.namesRole).map((r) => r.where)).toEqual([]);
    });

    it('reports a read that asks for an ACTIVE membership and nothing about its role', () => {
        // An address read in a job, a member list a usecase then rings, and a
        // resolver named for what it returns.
        expect(verdicts(JOB, `async function pick(db) {
            return db.tenantMembership.findMany({ where: { tenantId, status: 'ACTIVE' }, select: { user: { select: { email: true } } } });
        }`)).toEqual([false]);
        expect(verdicts(USECASE, `export async function tell(db) {
            const members = await db.tenantMembership.findMany({ where: { tenantId, status: 'ACTIVE' }, select: { userId: true } });
            await db.notification.createMany({ data: members });
        }`)).toEqual([false]);
        expect(verdicts(USECASE, `const resolveRecipients = async (db) =>
            db.tenantMembership.findFirst({ where: { userId, status: 'ACTIVE' }, select: { id: true } });`)).toEqual([false]);
        // Through the relation, and a mention in a comment is not a rule.
        expect(verdicts(JOB, `async function due(db) {
            return db.accessReview.findMany({ select: { reviewer: { select: {
                // role is not asked here
                tenantMemberships: { where: { status: 'ACTIVE' } },
            } } } });
        }`)).toEqual([false]);
        // A `where` built above the read is read where it was built.
        expect(verdicts(JOB, `async function pick(db) {
            const where = { status: 'ACTIVE' };
            return db.tenantMembership.findMany({ where, select: { user: { select: { email: true } } } });
        }`)).toEqual([false]);
    });

    it('accepts each way a sender says it', () => {
        expect(verdicts(JOB, `async function pick(db) {
            return db.tenantMembership.findMany({ where: { status: 'ACTIVE', role: { notIn: [...CONFINED_ROLES] } }, select: { user: { select: { email: true } } } });
        }`)).toEqual([true]);
        expect(verdicts(JOB, `async function pick(db) {
            return db.tenantMembership.findMany({ where: { status: 'ACTIVE' }, select: { role: true, user: { select: { email: true } } } });
        }`)).toEqual([true]);
        expect(verdicts(JOB, `async function pick(db) {
            const readers = { status: 'ACTIVE', role: { equals: 'CLIENT' } };
            return db.tenantMembership.findMany({ where: readers, select: { user: { select: { email: true } } } });
        }`)).toEqual([true]);
        expect(verdicts(JOB, `async function due(db) {
            return db.accessReview.findMany({ select: { reviewer: { select: {
                tenantMemberships: { where: { status: 'ACTIVE', role: { notIn: [...CONFINED_ROLES] } } },
            } } } });
        }`)).toEqual([true]);
    });

    it('leaves out a check on a member somebody named, and a read that tells nobody', () => {
        expect(verdicts(USECASE, `export async function setOwner(db) {
            await db.tenantMembership.findFirst({ where: { userId, status: 'ACTIVE' }, select: { id: true } });
            await createAssignmentNotification(db, 'CONTROL_ASSIGNED', target);
        }`)).toEqual([]);
        expect(verdicts(USECASE, `export async function count(db) {
            return db.tenantMembership.findMany({ where: { status: 'ACTIVE' }, select: { userId: true } });
        }`)).toEqual([]);
    });
});
