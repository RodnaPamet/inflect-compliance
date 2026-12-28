/**
 * NO WRITE OF THE PM MODULE NAMES A RECORD IN THE AUDIT LOG WITHOUT ASKING WHETHER
 * IT MAY (Islestone module 8.4c).
 *
 * The audit log is read by people who are in no project: administrators, Auditors, and
 * whatever system its stream goes to. So an entry about a private project names keys and
 * ids alone, and every write that puts a name into its entry says it through
 * `auditWords` (`src/app-layer/usecases/pm/audit-words.ts`). This guard finds one that
 * does not:
 *
 *   1. in `details`, `detailsJson` and `metadata` of every `logEvent` of the module, each
 *      value whose name says that it holds words (`page.title`, `field.name`, `label`)
 *      is said through `say(…)`, or is named here with why it may stand: it is no word of
 *      a project's record. A constant is followed to what it was made from, and a
 *      parameter to what each caller in the file hands over, so a title does not pass
 *      under another name;
 *   2. the Platform writes an entry of its own beside each Prisma write, and for an
 *      `update` or an `upsert` of one row it keeps the values before and after. The
 *      module writes by `updateMany`, which keeps none, but for the writes named here,
 *      each of which holds no name of a project's record.
 *
 * Whether the entries are right is `tests/integration/pm-project-canary.test.ts`'s.
 *
 * Population: the module's server files from git; the detectors prove themselves
 * against planted sources.
 */
import { readFileSync } from 'node:fs';
import ts from 'typescript';

import { repoFiles, repoRelative } from '../helpers/repo-files';

const PM = ['src/app-layer/usecases/pm', 'src/app-layer/repositories/pm', 'src/app-layer/notifications/pm', 'src/app-layer/policies/pm', 'src/lib/pm', 'src/lib/modules/pm', 'src/app/api/t/[tenantSlug]/pm'];

/** A value with a name like these holds words, unless this list says what it holds. */
const HOLDS_WORDS = /(name|title|label|host|url|(?<!con)text|body|description|subject|summary|email|address|signature|skipped|value|words|note|explanation|filename|quote|line|answer|question|details|metadata|extra|input|message|path)s?$/i;

const WORKSPACE = "the workspace's own record, or a team's: everybody of the module sees it";
const NO_WORDS = 'numbers, codes, ids and names of columns';

/** What is written unasked, as `file#function: what, and what else`. */
const MAY_STAND: Readonly<Record<string, string>> = {
    'src/lib/pm/api/v1/context.ts#refuseScope: req.nextUrl.pathname': 'the address of the call: ids and keys',
    'usecases/pm/automation-execution.ts#runAutomationRuleByHand: input': NO_WORDS,
    'usecases/pm/automation-rule.ts#setAutomationSettings: input': NO_WORDS,
    'usecases/pm/checklist-record.ts#moveChecklistRecordToVersion: plan.needsNewAnswer': 'the ids of results',
    'usecases/pm/checklist-record.ts#recordCheckResult: existing?.value, input.value': 'which of the three results a check has',
    'usecases/pm/cycle-rollover.ts#rolloverTeamInTx: cycleLabel(cycle), cycleLabel(next)': WORKSPACE,
    'usecases/pm/cycle.ts#auditCycle: cycleLabel(c)': WORKSPACE,
    'usecases/pm/cycle.ts#setCycleSchedule: team.name': WORKSPACE,
    'usecases/pm/dashboard.ts#createDashboard: cleanName(input.name)': WORKSPACE,
    'usecases/pm/dashboard.ts#deleteDashboard: row.name': WORKSPACE,
    'usecases/pm/dashboard.ts#setDashboardWidgets: row.name': WORKSPACE,
    'usecases/pm/dashboard.ts#updateDashboard: data.name, row.name': WORKSPACE,
    'usecases/pm/field-set.ts#setTypeField: type.name': WORKSPACE,
    'usecases/pm/file-check.ts#storeAndPromote: answer.signature': 'what the malware check calls what it found',
    'usecases/pm/goal-health.ts#setGoalHealth: goal.title': WORKSPACE,
    'usecases/pm/goal-health.ts#setInitiativeHealth: row.name': WORKSPACE,
    'usecases/pm/goal.ts#createGoal: checkedTitle(sanitizePlainText(input.title))': WORKSPACE,
    'usecases/pm/goal.ts#deleteGoal: goal.title': WORKSPACE,
    'usecases/pm/goal.ts#restoreGoal: goal.title': WORKSPACE,
    'usecases/pm/goal.ts#setGoalArchived: goal.title': WORKSPACE,
    'usecases/pm/goal.ts#updateGoal: goal.title, patch.title': WORKSPACE,
    'usecases/pm/import-run.ts#labelIdsFor: sanitizePlainText(name)': WORKSPACE,
    'usecases/pm/import-source.ts#auditSource: row.sourceHost': WORKSPACE,
    'usecases/pm/import-source.ts#createIssueImport: opts.details, opts.metadata': 'which kind of source, and counts: the callers write both out',
    'usecases/pm/import-source.ts#storeSource: source.metadata': 'which kind of source, and counts: the callers write it out',
    'usecases/pm/initiative.ts#createInitiative: checkedName(sanitizePlainText(input.name))': WORKSPACE,
    'usecases/pm/initiative.ts#deleteInitiative: row.name': WORKSPACE,
    'usecases/pm/initiative.ts#restoreInitiative: row.name': WORKSPACE,
    'usecases/pm/initiative.ts#setInitiativeArchived: row.name': WORKSPACE,
    'usecases/pm/initiative.ts#updateInitiative: patch.name, row.name': WORKSPACE,
    'usecases/pm/label.ts#createLabel: sanitizePlainText(input.name)': WORKSPACE,
    'usecases/pm/label.ts#deleteLabel: label.name': WORKSPACE,
    'usecases/pm/label.ts#updateLabel: label.name': WORKSPACE,
    'usecases/pm/member-removal.ts#clearPmRowsNamingMember: goal.title, initiative.name': WORKSPACE,
    'usecases/pm/project-template.ts#deleteProjectTemplate: row.name': WORKSPACE,
    'usecases/pm/project-template.ts#saveProjectAsTemplate: cleanName(input.name)': WORKSPACE,
    'usecases/pm/project-template.ts#updateProjectTemplate: data.name, row.name': WORKSPACE,
    'usecases/pm/project-access.ts#act: written.words': 'which of four acts it was: each writes its words out',
    'usecases/pm/project.ts#createProject: fromTemplate.skipped': 'names a template of the workspace holds, before the project has a record',
    'usecases/pm/recipient-list.ts#changeMembers: scopeLabel(project)': 'the project\'s key, or "the workspace"',
    'usecases/pm/recipient-list.ts#createRecipientList: scopeLabel(project)': 'the same',
    'usecases/pm/recipient-list.ts#setRecipientListArchived: scopeLabel(project)': 'the same',
    'usecases/pm/recipient-list.ts#updateRecipientList: scopeLabel(project)': 'the same',
    'usecases/pm/search-index.ts#rebuildSearchIndex: result.descriptions, result.fileNames': 'how many of each were read again',
    'usecases/pm/status-report.ts#changeDraft: done.details, done.metadata': 'a sentence of three, and the names of sections: the callers write both out',
    'usecases/pm/status-report.ts#startDraft: said.details, said.metadata': 'a sentence of two: the callers write it out',
    'usecases/pm/team.ts#createTeamInTx: name': WORKSPACE,
    'usecases/pm/team.ts#deleteUnusedTeamInTx: team.name': WORKSPACE,
    'usecases/pm/team.ts#updateTeam: before.name, data.name': WORKSPACE,
    'usecases/pm/time-entry.ts#auditEntry: extra.metadata': NO_WORDS,
    'usecases/pm/work-item-estimate.ts#setWorkItemEstimate: input.value': 'the estimate, a number',
    'usecases/pm/work-item-reschedule.ts#writeDatesOfLocked: details, metadata': "a sentence with the items' keys, and ids: its two callers write both out",
    'usecases/pm/work-item-review-defaults.ts#setTypeReviewSteps: type.name': WORKSPACE,
    'usecases/pm/work-item-type.ts#addQuestionType: sanitizePlainText(input.name ?? QUESTION_TYPE_PRESET.name)': WORKSPACE,
    'usecases/pm/work-item-type.ts#createWorkItemType: sanitizePlainText(input.name)': WORKSPACE,
    'usecases/pm/work-item-type.ts#updateWorkItemType: type.name': WORKSPACE,
    'usecases/pm/work-item.ts#createWorkItemInTx: checked.skipped, copiedReviewDefaultsMetadata(reviewDefaults), fromTemplate.skipped, opts.metadata, writeInitialCustomFieldValues(db, ctx, { id: row.id, projectId: project.id }, plan.customFields ?? {})': NO_WORDS,
    'usecases/pm/work-item.ts#insertTemplateItemInTx: checked.skipped, copiedReviewDefaultsMetadata(reviewDefaults)': NO_WORDS,
    'usecases/pm/workflow-state.ts#createWorkflowState: sanitizePlainText(input.name)': WORKSPACE,
    'usecases/pm/workflow-state.ts#deleteWorkflowState: state.name': WORKSPACE,
    'usecases/pm/workflow-state.ts#updateWorkflowState: state.name': WORKSPACE,
    'usecases/pm/working-calendar.ts#addHolidays: label': WORKSPACE,
    'usecases/pm/working-calendar.ts#removeHoliday: team.name': WORKSPACE,
    'usecases/pm/working-calendar.ts#removeTeamWorkingCalendar: team.name': WORKSPACE,
    'usecases/pm/working-calendar.ts#setCalendar: team.name': WORKSPACE,
};

/** The writes of one row by `update` or `upsert`, as `file#function: model.write`, and what the row holds. */
const KEEPS_VALUES: Readonly<Record<string, string>> = {
    'repositories/pm/AutomationExecutionRepository.ts#saveSettings: tenantAutomationSettings.upsert': "the workspace's limits of its rules",
    'repositories/pm/CalendarSyncRepository.ts#lockSettings: tenantCalendarSettings.upsert': 'a switch of the workspace',
    'repositories/pm/CalendarSyncRepository.ts#recordUnconfirmed: calendarSyncedEvent.update': 'the state of one event in a calendar',
    'repositories/pm/CalendarSyncRepository.ts#setSyncEnabled: tenantCalendarSettings.update': 'a switch of the workspace',
    'repositories/pm/CalendarSyncRepository.ts#upsertConnected: calendarConnection.upsert': "a person's own calendar",
    'repositories/pm/CycleRepository.ts#upsertSchedule: cycleSchedule.upsert': "how long a team's cycles are",
    'repositories/pm/FileRepository.ts#setUsage: tenantFileUsage.update': 'how much room files take',
    'repositories/pm/FirmRepository.ts#putIn: firmMember.upsert': 'which firm somebody is from, by id',
    'repositories/pm/IntakeEmailRepository.ts#setProjectEmail: projectIntake.update': 'whether a project takes mail, and since when',
    'repositories/pm/IntakeRepository.ts#upsertProjectIntake: projectIntake.upsert': 'whether a project takes requests',
    'repositories/pm/PmNotificationPreferenceRepository.ts#set: pmNotificationPreference.upsert': 'what a person wants to be told',
    'repositories/pm/ProjectRepository.ts#claimNumber: projectKeySequence.upsert': 'the last number a project gave',
    'repositories/pm/ProjectRepository.ts#claimNumbers: projectKeySequence.upsert': 'the same',
};

interface Source {
    rel: string;
    text: string;
}
const parse = ({ rel, text }: Source) => ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true);
const short = (rel: string) => rel.replace(/^src\/app-layer\//, '');
const said = (node: ts.Node) => node.getText().replace(/\s+/g, ' ');

/** The named function a node stands in: a declaration, a method or a constant that holds one. */
function functionOf(node: ts.Node): { name: string; at: ts.SignatureDeclaration } | null {
    for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
        if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && n.name) return { name: n.name.getText(), at: n };
        if (ts.isArrowFunction(n) && ts.isVariableDeclaration(n.parent) && ts.isIdentifier(n.parent.name)) return { name: n.parent.name.text, at: n };
    }
    return null;
}
/** The same, by the declaration a reader would look for. */
function placeOf(node: ts.Node): string {
    let place = '<top level>';
    for (let n: ts.Node | undefined = node.parent; n; n = n.parent) if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && n.name) place = n.name.getText();
    return place;
}

type Origin = { kind: 'made'; from: ts.Expression } | { kind: 'given'; name: string; index: number; exported: boolean } | null;
/** Where a name comes from: a constant's initializer, or a parameter of a function of the file. */
function originOf(id: ts.Identifier): Origin {
    for (let n: ts.Node | undefined = id.parent; n; n = n.parent) {
        if (ts.isFunctionLike(n)) {
            const index = n.parameters.findIndex((p) => p.name.getText() === id.text);
            if (index >= 0) {
                const own = functionOf(n.parameters[index]!);
                if (!own || own.at !== n) return null;
                return { kind: 'given', name: own.name, index, exported: ts.isFunctionDeclaration(n) && (n.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false) };
            }
        }
        const statements = ts.isBlock(n) || ts.isSourceFile(n) || ts.isCaseClause(n) ? n.statements : [];
        for (const s of statements) {
            if (!ts.isVariableStatement(s)) continue;
            for (const d of s.declarationList.declarations) {
                if (ts.isIdentifier(d.name) && d.name.text === id.text) return d.initializer && s.declarationList.flags & ts.NodeFlags.Const ? { kind: 'made', from: d.initializer } : null;
            }
        }
    }
    return null;
}

/** What an expression would put into an entry that nobody was asked about, each with where it stands. */
function unasked(e: ts.Expression, file: ts.SourceFile, depth = 0): Array<{ place: string; what: string }> {
    const of = (x: ts.Expression) => unasked(x, file, depth);
    const itself = (name: string) => (HOLDS_WORDS.test(name) ? [{ place: placeOf(e), what: said(e) }] : []);
    if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isAwaitExpression(e) || ts.isSatisfiesExpression(e)) return of(e.expression);
    if (ts.isTemplateExpression(e)) return e.templateSpans.flatMap((s) => of(s.expression));
    if (ts.isConditionalExpression(e)) return [...of(e.whenTrue), ...of(e.whenFalse)];
    if (ts.isBinaryExpression(e)) {
        const { kind } = e.operatorToken;
        if (kind === ts.SyntaxKind.AmpersandAmpersandToken) return of(e.right);
        return [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.PlusToken].includes(kind) ? [...of(e.left), ...of(e.right)] : [];
    }
    if (ts.isObjectLiteralExpression(e)) {
        return e.properties.flatMap((p) => (ts.isShorthandPropertyAssignment(p) ? of(p.name) : ts.isSpreadAssignment(p) ? of(p.expression) : ts.isPropertyAssignment(p) ? of(p.initializer) : [{ place: placeOf(p), what: said(p) }]));
    }
    if (ts.isArrayLiteralExpression(e)) return e.elements.flatMap((x) => of(ts.isSpreadElement(x) ? x.expression : x));
    if (ts.isCallExpression(e)) {
        const called = said(e.expression);
        if (called === 'say') return [];
        // `names.join(', ')`, `rows.map((r) => r.title)`: what it is made from, and what is made of each.
        if (ts.isPropertyAccessExpression(e.expression)) {
            const on = said(e.expression.expression);
            if (called === 'Object.keys') return [];
            if (['Object', 'Array', 'JSON'].includes(on)) return e.arguments.flatMap((a) => of(a));
            // A repository's answer goes by what was asked of it.
            if (/^[A-Z]/.test(on)) return itself(e.expression.name.text);
            return [...of(e.expression.expression), ...e.arguments.flatMap((a) => (ts.isArrowFunction(a) && !ts.isBlock(a.body) ? of(a.body) : []))];
        }
        return itself(called);
    }
    if (ts.isPropertyAccessExpression(e)) return e.name.text === 'length' ? [] : itself(e.name.text);
    if (ts.isIdentifier(e)) {
        const origin = depth < 5 ? originOf(e) : null;
        if (origin?.kind === 'made') return unasked(origin.from, file, depth + 1);
        if (origin?.kind === 'given' && !origin.exported) {
            const out: Array<{ place: string; what: string }> = [];
            const visit = (node: ts.Node) => {
                const handed = ts.isCallExpression(node) && said(node.expression) === origin.name ? node.arguments[origin.index] : undefined;
                if (handed) out.push(...unasked(handed, file, depth + 1));
                ts.forEachChild(node, visit);
            };
            visit(file);
            return out;
        }
        return itself(e.text);
    }
    return [];
}

/** Every such value of every entry, as `file#function: what, and what else`. */
function unaskedWords(sources: readonly Source[]): { entries: number; found: string[] } {
    let entries = 0;
    const at = new Map<string, Set<string>>();
    for (const source of sources) {
        if (!/\b(logEvent|appendAuditEntry)\b/.test(source.text)) continue;
        const file = parse(source);
        const add = ({ place, what }: { place: string; what: string }) => {
            const key = `${short(source.rel)}#${place}`;
            at.set(key, (at.get(key) ?? new Set()).add(what));
        };
        const visit = (node: ts.Node) => {
            if (ts.isCallExpression(node) && /^(logEvent|appendAuditEntry)$/.test(said(node.expression))) {
                entries++;
                const entry = node.arguments[node.arguments.length - 1];
                if (entry && ts.isObjectLiteralExpression(entry)) {
                    for (const p of entry.properties) {
                        if (!p.name || !/^(details|detailsJson|metadata|metadataJson)$/.test(p.name.getText())) continue;
                        const value = ts.isPropertyAssignment(p) ? p.initializer : ts.isShorthandPropertyAssignment(p) ? p.name : null;
                        for (const found of value ? unasked(value, file) : []) add(found);
                    }
                } else add({ place: placeOf(node), what: said(node) });
            }
            ts.forEachChild(node, visit);
        };
        visit(file);
    }
    return { entries, found: [...at].map(([place, what]) => `${place}: ${[...what].sort().join(', ')}`).sort() };
}

/** Every write of one row that the Platform's own entry keeps the values of, as `file#function: model.write`. */
function writesOfOneRow(sources: readonly Source[]): string[] {
    const at = new Set<string>();
    for (const source of sources) {
        const visit = (node: ts.Node) => {
            if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && /^(update|upsert)$/.test(node.expression.name.text)) {
                const model = node.expression.expression;
                if (ts.isPropertyAccessExpression(model) && /^(db|tx|prisma)$/.test(said(model.expression))) at.add(`${short(source.rel)}#${placeOf(node)}: ${model.name.text}.${node.expression.name.text}`);
            }
            ts.forEachChild(node, visit);
        };
        visit(parse(source));
    }
    return [...at].sort();
}

const files = [...new Set(PM.flatMap((under) => repoFiles({ under, extensions: ['.ts'] })))].map((abs) => ({ rel: repoRelative(abs), text: readFileSync(abs, 'utf8') }));

describe('what the module says in the audit log', () => {
    it('reads the module (the population is real)', () => {
        expect(files.length).toBeGreaterThan(700);
        expect(unaskedWords(files).entries).toBeGreaterThan(280);
    });

    it('every name a write puts there is asked about, or is known with why it may stand', () => {
        expect(unaskedWords(files).found).toEqual(Object.keys(MAY_STAND).sort());
    });

    it('every write that the Platform keeps the values of is known, with what it holds', () => {
        expect(writesOfOneRow(files)).toEqual(Object.keys(KEEPS_VALUES).sort());
    });

    it('finds a name in a planted source, by whichever way it gets there', () => {
        const planted = (body: string) => unaskedWords([{ rel: 'src/app-layer/usecases/pm/planted.ts', text: body }]).found;
        const write = (details: string, more = '') => `export async function change(db, ctx, page) { ${more} await logEvent(db, ctx, { action: 'A', details: ${details}, metadata: { pageId: page.id } }); }`;
        const found = (what: string) => [`usecases/pm/planted.ts#change: ${what}`];

        expect(planted(write('`Renamed page ${page.title}`'))).toEqual(found('page.title'));
        expect(planted(write("moved ? `Moved ${page.title}` : 'Moved a page'"))).toEqual(found('page.title'));
        expect(planted(write('`Changed ${where}`', 'const where = page.title ?? page.id;'))).toEqual(found('page.title'));
        expect(planted(write('`Tagged ${tags}`', 'const tags = rows.map((r) => r.name).join(", ");'))).toEqual(found('r.name'));
        expect(planted("export async function change(db, ctx, page) { await logEvent(db, ctx, { action: 'A', details: 'Renamed a page', metadata: { from: page.title, to: name } }); }")).toEqual(found('name, page.title'));
        // Through a helper of the file: each caller answers for what it hands over.
        expect(
            planted(`async function audit(db, ctx, what) { await logEvent(db, ctx, { action: 'A', details: \`Changed \${what}\` }); }
                     export async function good(db, ctx, item) { await audit(db, ctx, keyOf(item)); }
                     export async function change(db, ctx, item) { await audit(db, ctx, item.title); }`),
        ).toEqual(found('item.title'));

        // Asked about, keys and counts, and a word that only looks like one.
        expect(planted(write('`Renamed page ${say(page.title)}`', 'const say = await auditWords(db, ctx, page.projectId);'))).toEqual([]);
        expect(planted(write('`Changed ${keyOf(item)} in ${project.keyPrefix}, ${rows.length} rows, ${changedFields.join(", ")}`', 'const changedFields = Object.keys({ title: page.title });'))).toEqual([]);
        expect(planted("export async function change(db, ctx, page) { logger.info('renamed', { title: page.title }); }")).toEqual([]);
    });

    it('finds a write whose values are kept in a planted source', () => {
        const planted = (text: string) => writesOfOneRow([{ rel: 'src/app-layer/repositories/pm/Planted.ts', text: `class R { static rename(db, id, title) { ${text} } }` }]);
        expect(planted('return db.page.update({ where: { id }, data: { title } });')).toEqual(['repositories/pm/Planted.ts#rename: page.update']);
        expect(planted('return db.page.upsert({ where: { id }, create: {}, update: { title } });')).toEqual(['repositories/pm/Planted.ts#rename: page.upsert']);
        expect(planted('return db.page.updateMany({ where: { id }, data: { title } }); // db.page.update(')).toEqual([]);
    });
});
