/**
 * WHOEVER READS WHAT AGENTS PROPOSED OR DID, TO SHOW IT, ASKS WHAT THE READER MAY SEE
 * (Islestone module 8.4c).
 *
 * A proposal and a run can be about a record a module has closed to some of its people
 * (a private project of PM). `src/app-layer/usecases/module-record-visibility.ts` says
 * which, and every server file that reads such rows asks it, or is named here with why
 * its reads show nobody anything of one. A new reader fails this until it does either,
 * because a list that forgot to ask looks right to whoever wrote it: nothing is private
 * in their workspace.
 *
 * What a file that asks makes of the answer is held by
 * `tests/integration/module-record-visibility.test.ts` and by the canary
 * (`pm-project-canary.test.ts`).
 *
 * Population: the server's files from git; the detector proves itself on planted text.
 */
import { readFileSync } from 'node:fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';

const READS = /\.(?:workflowRun|workflowStep|agentProposal|agentProposalSampleAudit|aiDecisionLog|agentRunCodeArtefact)\s*\.(?:find\w+|count|groupBy|aggregate)\(|FROM\s+"(?:WorkflowRun|WorkflowStep|AgentProposal|AgentProposalSampleAudit|AiDecisionLog|AgentRunCodeArtefact)"/;
const ASKS = /from '(?:@\/app-layer\/usecases|\.)\/module-record-visibility'/;

const ENGINE = 'the engine, on the run or the proposal it drives, or on how many there are';
const SWEEP = 'a job, which shows nobody what it reads';
const FIGURES = 'counts, codes and ids: no text of a run or a proposal';
const CALLER = 'only the run an outside system or a person started themselves, and never one a module asked for';
const GATED = 'the rows of a run or a proposal whose reader was asked before';
const MODULE = "the module's own rows, asked by the module, which has already asked who sees the record";
const ANSWERED = 'which model gave an answer that this same person was shown';
const OWN_KIND = 'proposals and runs of one kind of work of the Platform, which no module asks for';

/** The files that read such rows and do not ask, as `path from src: why`. */
const SHOW_NOTHING: Readonly<Record<string, string>> = {
    'app-layer/ai/decision-log/index.ts': SWEEP,
    'app-layer/integrations/code-execution-artefacts.ts': ENGINE,
    'app-layer/integrations/openshell-sandbox-leases.ts': SWEEP,
    'app-layer/jobs/agent-proposal-expiry.ts': SWEEP,
    'app-layer/jobs/agent-proposal-sample-audit.ts': SWEEP,
    'app-layer/jobs/agent-run-reaper.ts': SWEEP,
    'app-layer/jobs/audit-narrative-dispatch.ts': SWEEP,
    'app-layer/services/audit-procedures/agent-authority-conformance.ts': FIGURES,
    'app-layer/services/audit-procedures/index.ts': FIGURES,
    'app-layer/services/personal-run-text.ts': GATED,
    'app-layer/usecases/a2a-inbound.ts': CALLER,
    'app-layer/usecases/a2a-outbound.ts': ENGINE,
    'app-layer/usecases/a2a-push.ts': CALLER,
    'app-layer/usecases/a2a-reply-delivery.ts': ENGINE,
    'app-layer/usecases/a2a-run-answer.ts': CALLER,
    'app-layer/usecases/a2a-synchronous-wait.ts': CALLER,
    'app-layer/usecases/access-review-agent.ts': OWN_KIND,
    'app-layer/usecases/agent-365-message-replies.ts': CALLER,
    'app-layer/usecases/agent-365-work-iq.ts': ENGINE,
    'app-layer/usecases/agent-behaviour-fingerprint-ledger.ts': FIGURES,
    'app-layer/usecases/agent-governance-reports.ts': FIGURES,
    'app-layer/usecases/agent-harness-attribution.ts': OWN_KIND,
    'app-layer/usecases/agent-harness-register-operation.ts': FIGURES,
    'app-layer/usecases/agent-harness-register-read.ts': FIGURES,
    'app-layer/usecases/agent-proposal-automatic.ts': ENGINE,
    'app-layer/usecases/agent-recertification-evidence.ts': FIGURES,
    'app-layer/usecases/agent-retirement-cascade.ts': SWEEP,
    'app-layer/usecases/agent-review-quality.ts': FIGURES,
    'app-layer/usecases/agentic-evidence-emission.ts': FIGURES,
    'app-layer/usecases/ai-system-conformity.ts': OWN_KIND,
    'app-layer/usecases/audit-workpaper-narrative.ts': OWN_KIND,
    'app-layer/usecases/audit-workpaper-sample-review.ts': OWN_KIND,
    'app-layer/usecases/audit-workpaper.ts': OWN_KIND,
    'app-layer/usecases/automation-executions.ts': OWN_KIND,
    'app-layer/usecases/code-sandbox-reconcile.ts': SWEEP,
    'app-layer/usecases/evidence-proposal.ts': GATED,
    'app-layer/usecases/hosted-managed-agents-own-workspace.ts': FIGURES,
    'app-layer/usecases/managed-agents-cleanup.ts': SWEEP,
    'app-layer/usecases/module-agent-proposals.ts': MODULE,
    'app-layer/usecases/module-agent-run-results.ts': MODULE,
    'app-layer/usecases/module-agent-usage.ts': FIGURES,
    'app-layer/usecases/module-agents.ts': MODULE,
    'app-layer/usecases/module-answers.ts': ANSWERED,
    'app-layer/usecases/module-skill-brake.ts': FIGURES,
    'app-layer/usecases/workflow-run-deferral-views.ts': GATED,
    'app-layer/usecases/workflow-run-deferrals.ts': ENGINE,
    'lib/agentic/agent-driver-stored-mode.ts': GATED,
    'lib/agentic/circuit-breaker-store.ts': FIGURES,
    'lib/agentic/code-execution/run-code-tool.ts': ENGINE,
    'lib/agentic/drivers/checkpoint-store.ts': ENGINE,
    'lib/agentic/drivers/deferral-store.ts': ENGINE,
    'lib/agentic/drivers/run-settlement.ts': ENGINE,
    'lib/agentic/drivers/run-store.ts': ENGINE,
    'lib/agentic/drivers/static-driver.ts': ENGINE,
    'lib/agentic/managed-agents/store.ts': ENGINE,
    'lib/agentic/memory/recall-tool.ts': ENGINE,
    'lib/agentic/module-ai-use.ts': FIGURES,
    'lib/agentic/monthly-budget-policy.ts': FIGURES,
    'lib/agentic/run-budgets-policy.ts': FIGURES,
    'lib/agentic/run-concurrency-policy.ts': FIGURES,
    'lib/agentic/run-lease.ts': ENGINE,
};

const THE_ONE = 'app-layer/usecases/module-record-visibility.ts';

describe('the readers of what agents proposed and did', () => {
    const files = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] }).map((file) => ({ name: repoRelative(file).slice('src/'.length), source: readFileSync(file, 'utf8') }));
    const readers = files.filter(({ name, source }) => name !== THE_ONE && READS.test(source));

    it('ask what the reader may see, or show nobody anything', () => {
        expect(readers.length).toBeGreaterThan(50);
        const silent = readers.filter(({ source }) => !ASKS.test(source)).map(({ name }) => name);
        expect(silent.sort()).toEqual(Object.keys(SHOW_NOTHING).sort());
    });

    it('those that show rows are the queue, the runs, the decisions and the counts beside them', () => {
        expect(readers.filter(({ source }) => ASKS.test(source)).map(({ name }) => name.replace('app-layer/usecases/', '')).sort()).toEqual([
            'ad-hoc-question-result.ts',
            'agent-365-telemetry-export.ts',
            'agent-proposal-sample-audit.ts',
            'agent-proposals.ts',
            'agent-registry.ts',
            'agent-run-code.ts',
            'ai-decision-log.ts',
            'run-checkpoint-review.ts',
            'workflow-run-steps.ts',
            'workflow-runs.ts',
        ]);
    });

    it('the detector finds a reader however it is written', () => {
        for (const read of ['db.workflowRun.findMany({', 'tx.agentProposal\n    .count({', 'prisma.aiDecisionLog.findFirstOrThrow(', 'FROM "WorkflowStep" s', 'db.agentRunCodeArtefact.aggregate(']) expect(READS.test(read)).toBe(true);
        for (const other of ['db.workflowRun.updateMany({', 'db.agentProposalApproval.findMany({', 'UPDATE "WorkflowRun"', 'db.workflowRunLease.findFirst(']) expect(READS.test(other)).toBe(false);
        for (const asks of ["from './module-record-visibility'", "from '@/app-layer/usecases/module-record-visibility'"]) expect(ASKS.test(asks)).toBe(true);
        expect(ASKS.test("jest.mock('./module-record-visibility')")).toBe(false);
    });
});
