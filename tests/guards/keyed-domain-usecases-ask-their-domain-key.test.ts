/**
 * A usecase of a domain that has permission keys asks for that domain's key.
 *
 * `ctx.permissions.canRead` and `canWrite` come from the role a custom role is
 * BASED on. The custom role's own choice is in `ctx.appPermissions.<domain>`,
 * so a usecase that asks only the coarse tier answers somebody whose role
 * switches the domain off. Every exported usecase function in a file of a keyed
 * domain (`DOMAIN_FILES`) that takes a `RequestContext` first must therefore
 * reach an `assert…` that reads its own domain's key, or refuse on that key
 * itself.
 *
 * Evidence is also read from the files of other records (a control's evidence
 * tab, a test run's list). A read elsewhere that is NAMED for evidence
 * (`EVIDENCE_READ`) must refuse on the evidence key, or read it and leave the
 * evidence out.
 *
 * Read from the source, never from a list of asserts: an assert counts when its
 * own code reads `appPermissions.<domain>`, in `policies/` or in the module.
 *
 * What it does not claim:
 *  - which action is asked (view for a read, edit for a write), nor that the
 *    assert runs first. `tests/integration/custom-role-domain-key-off.test.ts`
 *    asks the usecases themselves.
 *  - anything about a function that takes a transaction: it runs inside a
 *    caller's, and the caller has asked.
 *  - anything about a file whose functions serve several registers
 *    (`inherited-control-data`, `traceability`, `scanner-ingestion`,
 *    `dashboard`), or a domain with no view key (business continuity,
 *    processes, AI systems, by owner decision).
 *  - which evidence key is asked (view for a record, download for its bytes), nor
 *    that a record naming evidence among other things leaves it out.
 *    `tests/integration/evidence-grants-govern-reads.test.ts` asks for both.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';
import type { PermissionSet } from '@/lib/permissions';
import { REPO_ROOT, repoRelativeFiles } from '../helpers/repo-files';
import { createAnalyzer } from '../helpers/route-authorization-graph';

const USECASES = 'src/app-layer/usecases/';

/** The files of each keyed domain, by their path under `usecases/`. */
const DOMAIN_FILES = {
    risks: /^(?:risk(?:-.+)?|report|key-risk-indicator|loss-event|monte-carlo|bowtie-projection)$/,
    assets: /^(?:asset(?:-.+)?|vulnerability)$/,
    findings: /^finding(?:-.+)?$/,
    audits: /^(?:audit(?:-.+)?|audit-readiness\/.+|evidence-request-.+)$/,
    policies: /^policy(?:-.+)?$/,
    controls: /^(?:control\/(?!test-plans$).+|soa)$/,
    vendors: /^(?:vendor(?:-.+)?|aisvs-vendor-assessment)$/,
    frameworks: /^(?:framework(?:-.+)?|framework\/.+|clause|mapping)$/,
    tasks: /^task(?:-.+)?$/,
    tests: /^(?:test-.+|control\/test-plans|due-planning)$/,
    incidents: /^incident(?:-.+)?$/,
    evidence: /^(?:evidence(?!-request)(?:-.+)?|file-quarantine)$/,
} satisfies Partial<Record<keyof PermissionSet, RegExp>>;
type Domain = keyof typeof DOMAIN_FILES;
const DOMAINS = Object.keys(DOMAIN_FILES) as Domain[];

/**
 * Functions that ask no key of the domain, each with where the decision is made
 * instead. A read of the register a person can call never belongs here.
 */
const EXCEPTIONS: Record<string, string> = {
    // The caller has asked, and this is one of its steps.
    'audit-evidence-requests#notifyEvidenceRequestStep': 'tells the parties of a step the usecase before it admitted',
    'audit-evidence-requests#emailOpenedRequests': 'emails about requests the opening usecase admitted',
    'audit-evidence-requests#emailReturnedRequest': 'emails about a return the transition usecase admitted',
    'audit-hardening#readStoredFileIntegrity': 'hashes one stored file for the two verifying reads, which ask audits.view and tests.view and return no bytes',
    'evidence#refuseIfHashKnownInfected': 'refuses a known infected hash as one step of an admitted upload',
    'evidence-proposal#assertEvidenceProposalComposedByAPerson': 'checks that a person asks, and reads nothing',
    'evidence-proposal#prepareEvidenceApproval': "re-reads the run's own file after the approval check",
    'framework/coverage#isFrameworkInUse': 'asserts no permission of its own by its docblock: a cycle writer without frameworks.view keeps its own answer',
    'risk-automation-events#emitRiskCreatedEvent': 'emits the event of a risk its caller has just created',
    'soa#resolveInstalledFrameworkKey': 'returns one catalogue key for a report whose builder asks for the register it reads',
    'soa#listInstalledFrameworks': 'names installed frameworks, so it asks frameworks.view',
    'task-module#moduleTasksChanged': 'moves a cache version after a module has written its own task',
    'task-module#moduleTaskWhere': "builds a where clause for a module's own task reads, which ask the module's key",
    'task-module-membership#anyModuleTaskAmong': 'answers yes or no about task rows the caller has already read under tasks.view',
    'task-reminders#getTaskReminderPreferences': "a person's own reminder settings, no task",
    'task-reminders#setTaskReminderPreferences': "a person's own reminder settings, no task",
    // Run by a job or by the auditor agent, whose identity is the check.
    'audit-workpaper#recordAuditWorkpaper': 'written by the registered auditor agent alone, which the usecase checks',
    'audit-workpaper#linkFindingsToAuditWorkpaper': 'written by the registered auditor agent alone, which the usecase checks',
    'audit-workpaper#getBindingWorkpaperSample': 'read by the auditor procedure runner before it draws a sample',
    'audit-workpaper-narrative#captureAuditNarrative': "stores the auditor agent's own answer when its run settles",
    'audit-workpaper-narrative#captureAuditNarrativeAfterRun': "stores the auditor agent's own answer when its run settles",
    'audit-workpaper-sample-review#raiseDissentFindingProposal': 'queues the proposal of an answer already admitted, from the answer or the sweep',
    'policy-sharepoint-sync#getSharePointClientForTenant': 'opens the workspace connection for the pull job',
    'risk-appetite#recordBreaches': 'written by the daily appetite job',
    'risk-appetite#resolveStaleBreaches': 'written by the daily appetite job',
    // Another surface's key, by its own documented decision.
    'audit-pilot-setup#readPilotOwnerLineOfDefence': "the caller's own line of defence, for the pilot page",
    'audit-pilot-setup#setUpAuditPilotAsOwner': 'every write goes through the agent register and test plan usecases, which ask their keys',
    'evidence-request-export#exportClientEvidenceRequestsWorkbook': 'a Client holds no key: its own scope decides (`client-scope.ts`)',
    'evidence-request-my-day#getClientMyDay': 'a Client holds no key: its own scope decides (`client-scope.ts`)',
    'audit-workpaper-sample-review#getWorkpaperReviewRate': 'a count for the governance pack, which the agent register key opens',
    'evidence-control-links#assertMayChangeEvidenceControlLinks': "a link is the control's: asks controls.edit and records the refusal (#4326)",
    'evidence-proposal#assertMayApproveEvidenceProposal': 'asks evidence.upload, and records the refusal',
    'file-quarantine#listQuarantinedFiles': "the owner's own surface, on admin.tenant_lifecycle",
    'file-quarantine#clearFileQuarantine': "the owner's own surface, on admin.tenant_lifecycle",
};

/** A read named for evidence, wherever it lives. An evidence REQUEST is an audit's. */
const EVIDENCE_READ = /^(?:get|list|read|export|download|load|find)\w*Evidence(?!Request)/;

/** Reads named for evidence that read no evidence record, or whose reader holds no key. */
const EVIDENCE_READ_EXCEPTIONS: Record<string, string> = {
    'agent-recertification-evidence#readAgentRecertificationEvidence': 'register facts about agents, under admin.agent_registry',
    'crm/invoice-evidence-chain#getCrmInvoiceEvidenceChain': "CRM's own invoice records, under crm.finance_review",
    'external-audit-reads#listExternalAuditEvidence': 'an External auditor holds no key: its grant decides (`external-audit-scope.ts`)',
    'external-audit-reads#getExternalAuditEvidence': 'an External auditor holds no key: its grant decides (`external-audit-scope.ts`)',
    'external-audit-reads#downloadExternalAuditEvidenceFile': 'an External auditor holds no key: its grant decides (`external-audit-scope.ts`)',
    'pm/checklist-evidence#listCheckResultEvidence': "Islestone's own files on a check result, under pm_checklists.view and the record's project",
    'test-hardening#exportTestEvidenceBundle': "a test run's own attachment ids and hashes, under the tests key",
    'vendor-audit#listEvidenceBundles': "bundles of a vendor's documents and assessments, under the vendors key",
    'vendor-audit#getEvidenceBundle': "bundles of a vendor's documents and assessments, under the vendors key",
};

const TX_PARAM = /\bPrisma(?:Tx|Client)\b|Prisma\.TransactionClient/;

const analyzer = createAnalyzer(REPO_ROOT);
const abs = (rel: string) => path.join(REPO_ROOT, rel);
const read = (rel: string) => fs.readFileSync(abs(rel), 'utf8');
const parse = (text: string) => ts.createSourceFile('source.ts', text, ts.ScriptTarget.Latest, true);

/** Whether `node` reads `appPermissions.<domain>`, optional chaining included. */
function readsKeyOf(node: ts.Node, domain: Domain): boolean {
    if (ts.isPropertyAccessExpression(node) && node.name.text === domain) {
        const on = node.expression;
        const bag = ts.isIdentifier(on) ? on.text : ts.isPropertyAccessExpression(on) ? on.name.text : '';
        if (bag === 'appPermissions') return true;
    }
    return ts.forEachChild(node, (child) => readsKeyOf(child, domain) || undefined) ?? false;
}

/** Whether the code refuses on the key where it stands: `if (…appPermissions.<domain>…) throw …`. */
function throwsOnKeyOf(node: ts.Node, domain: Domain): boolean {
    if (ts.isIfStatement(node) && readsKeyOf(node.expression, domain) && containsThrow(node.thenStatement)) return true;
    return ts.forEachChild(node, (child) => throwsOnKeyOf(child, domain) || undefined) ?? false;
}
const containsThrow = (node: ts.Node): boolean =>
    ts.isThrowStatement(node) || (ts.forEachChild(node, (child) => containsThrow(child) || undefined) ?? false);

const assertVerdicts = new Map<string, boolean>();
/** Whether the assert `name` of `file`, or a helper it calls, reads the domain's key. */
function isAssertOf(file: string, name: string, domain: Domain): boolean {
    const id = `${file}#${name}#${domain}`;
    let verdict = assertVerdicts.get(id);
    if (verdict === undefined) {
        verdict = analyzer.reachedBodies(file, { roots: [name] }).some((body) => readsKeyOf(parse(body.text), domain));
        assertVerdicts.set(id, verdict);
    }
    return verdict;
}

function asksItsDomain(rel: string, name: string, domain: Domain, source?: string): boolean {
    return analyzer.reachedBodies(abs(rel), { roots: [name], source }).some((body) => {
        const trail = body.trail.split('/');
        if (trail.length === 1) return throwsOnKeyOf(parse(body.text), domain);
        // Asking through `canRead…` answers a boolean: the caller decides what
        // to leave out, and nothing refuses.
        if (trail.slice(1, -1).some((step) => /^can[A-Z]/.test(step))) return false;
        const last = trail[trail.length - 1];
        return /^assert/.test(last) && isAssertOf(body.file, last, domain);
    });
}

interface Usecase {
    domain: Domain;
    rel: string;
    /** `control/roi#getControlRoi`. */
    id: string;
    name: string;
}

/** The exported functions of `text` that take a `RequestContext` first and no transaction. */
function exportedUsecases(text: string): string[] {
    const names: string[] = [];
    const add = (name: string, params: ts.NodeArray<ts.ParameterDeclaration>) => {
        if (params[0]?.type?.getText() !== 'RequestContext') return;
        if (params.some((p) => TX_PARAM.test(p.type?.getText() ?? ''))) return;
        names.push(name);
    };
    for (const st of parse(text).statements) {
        const exported = ts.canHaveModifiers(st) && ts.getModifiers(st)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
        if (!exported) continue;
        if (ts.isFunctionDeclaration(st) && st.name) add(st.name.text, st.parameters);
        if (!ts.isVariableStatement(st)) continue;
        for (const d of st.declarationList.declarations) {
            const init = d.initializer;
            if (ts.isIdentifier(d.name) && init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) {
                add(d.name.text, init.parameters);
            }
        }
    }
    return names;
}

const POPULATION: Usecase[] = repoRelativeFiles()
    .filter((rel) => rel.startsWith(USECASES) && rel.endsWith('.ts'))
    .flatMap((rel) => {
        const file = rel.slice(USECASES.length, -'.ts'.length);
        const domain = DOMAINS.find((d) => DOMAIN_FILES[d].test(file));
        if (!domain) return [];
        return exportedUsecases(read(rel)).map((name) => ({ domain, rel, id: `${file}#${name}`, name }));
    });

const EVIDENCE_READS_ELSEWHERE: Usecase[] = repoRelativeFiles()
    .filter((rel) => rel.startsWith(USECASES) && rel.endsWith('.ts'))
    .flatMap((rel) => {
        const file = rel.slice(USECASES.length, -'.ts'.length);
        if (DOMAIN_FILES.evidence.test(file)) return [];
        return exportedUsecases(read(rel))
            .filter((name) => EVIDENCE_READ.test(name))
            .map((name) => ({ domain: 'evidence' as const, rel, id: `${file}#${name}`, name }));
    });
/** Whether the usecase, or anything it calls, reads the evidence key at all. */
const consultsEvidenceKey = (rel: string, name: string, source?: string): boolean =>
    analyzer.reachedBodies(abs(rel), { roots: [name], source }).some((body) => readsKeyOf(parse(body.text), 'evidence'));

const UNASKED = POPULATION.filter((u) => !asksItsDomain(u.rel, u.name, u.domain));

describe('a usecase of a keyed domain asks for its domain key', () => {
    it('finds usecases in every domain', () => {
        const counts = Object.fromEntries(DOMAINS.map((d) => [d, POPULATION.filter((u) => u.domain === d).length]));
        expect(Object.entries(counts).filter(([, n]) => n < 3)).toEqual([]);
    });

    it('every exported usecase reaches an assert that reads the key', () => {
        const failures = UNASKED.filter((u) => !(u.id in EXCEPTIONS)).map(
            (u) => `${u.rel} ${u.name}: asks no assert that reads appPermissions.${u.domain}`,
        );
        expect(failures).toEqual([]);
    });

    it('has no stale exception', () => {
        const unasked = new Set(UNASKED.map((u) => u.id));
        expect(Object.keys(EXCEPTIONS).filter((id) => !unasked.has(id))).toEqual([]);
    });
});

describe('a read named for evidence in another file', () => {
    const unconsulted = EVIDENCE_READS_ELSEWHERE.filter((u) => !consultsEvidenceKey(u.rel, u.name));

    it('finds the evidence tabs of the records that have one', () => {
        expect(EVIDENCE_READS_ELSEWHERE.map((u) => u.id)).toEqual(
            expect.arrayContaining(['control/evidence#getControlEvidenceTab', 'risk#getRiskEvidenceTab', 'asset#getAssetEvidenceTab']),
        );
    });

    it('refuses on the evidence key, or leaves the evidence out by it', () => {
        expect(unconsulted.filter((u) => !(u.id in EVIDENCE_READ_EXCEPTIONS)).map((u) => u.id)).toEqual([]);
    });

    it('has no stale exception', () => {
        const ids = new Set(unconsulted.map((u) => u.id));
        expect(Object.keys(EVIDENCE_READ_EXCEPTIONS).filter((id) => !ids.has(id))).toEqual([]);
    });
});

describe('the detector', () => {
    const FINDING = `${USECASES}finding.ts`;
    const verdict = (from: string, to: string) => {
        const source = read(FINDING).replaceAll(from, to);
        expect(source).not.toBe(read(FINDING));
        return asksItsDomain(FINDING, 'getFinding', 'findings', source);
    };

    it('accepts the usecase as it stands', () => {
        expect(asksItsDomain(FINDING, 'getFinding', 'findings')).toBe(true);
    });

    it('refuses the coarse tier alone', () => {
        expect(verdict('assertCanReadFindings(ctx);', 'if (!ctx.permissions.canRead) throw new Error();')).toBe(false);
    });

    it('refuses a key that is read without refusing', () => {
        expect(verdict('assertCanReadFindings(ctx);', 'const shown = ctx.appPermissions.findings.view;')).toBe(false);
        expect(verdict('assertCanReadFindings(ctx);', 'if (!ctx.appPermissions.findings.view) return null;')).toBe(false);
    });

    it("refuses another domain's key", () => {
        expect(verdict('assertCanReadFindings(ctx);', 'if (!ctx.appPermissions.risks.view) throw new Error();')).toBe(false);
    });

    it('refuses an assert asked only for its boolean', () => {
        const CONTROLS = `${USECASES}control/queries.ts`;
        const source = read(CONTROLS)
            .replaceAll('assertCanReadControls(ctx);', 'canReadControls(ctx);')
            .replaceAll('assertCanReadControls', 'canReadControls');
        expect(asksItsDomain(CONTROLS, 'getControl', 'controls')).toBe(true);
        expect(asksItsDomain(CONTROLS, 'getControl', 'controls', source)).toBe(false);
    });

    it('reads arrow usecases, and leaves out a function given a transaction', () => {
        const source = `
            export const a = async (ctx: RequestContext) => 1;
            export async function b(ctx: RequestContext, db: PrismaTx) {}
            export function c(tenantId: string) {}
            async function d(ctx: RequestContext) {}
        `;
        expect(exportedUsecases(source)).toEqual(['a']);
    });
});
