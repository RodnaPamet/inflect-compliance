/**
 * MCP propose-not-commit coverage ratchet (Phase 3) — the single most important
 * MCP guard.
 *
 * The load-bearing safety property of the whole MCP effort: an external agent
 * can PROPOSE but never COMMIT. A propose tool writes a PENDING AgentProposal; a
 * human approves it before the real create-usecase runs. A hallucinating or
 * prompt-injected agent therefore cannot create a live compliance record.
 *
 * ONE EXCEPTION, of Islestone's alone (module 6.3e): on the work item its
 * assignee handed to it, an agent's proposal may be made at once, where the
 * workspace's Owner turned that on for this agent and this tool and the approval
 * ladder asks nobody. It is no compliance record, and it is a proposal first. The
 * last block below holds the exception to one door and to that module.
 *
 * This guard locks:
 *   - propose tools NEVER import an entity create/update/delete usecase — they
 *     only call `createAgentProposal` (the queue);
 *   - the approval usecase runs the REAL create usecases (create*), audited as
 *     a HUMAN action with agent attribution;
 *   - propose tools require the `mcp:propose` capability scope (strictly >
 *     `mcp:read`); there is no `mcp:write` / write-direct scope;
 *   - proposed content is validated against the create-schema + sanitised
 *     (Epic D) before queueing;
 *   - the AgentProposal model is RLS-protected + encrypted + index-covered.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { VALID_SCOPES } from '@/lib/auth/api-key-auth';
import { moduleProposalActions } from '@/lib/modules/agent-proposals';
import { ENCRYPTED_FIELDS } from '@/lib/security/encrypted-fields';
import { repoFiles, repoRelative } from '../helpers/repo-files';
import { readPrismaSchema } from '../helpers/prisma-schema';
import { codeOf, functionBodyOf } from '../helpers/source-blocks';

const ROOT = path.resolve(__dirname, '../..');
// SOURCE reads are comment-masked at the seam: neither the propose-not-commit
// negative nor the "runs the real create usecases" positive may be decided by
// a comment. Markdown and migration SQL stay raw.
const CODE_FILE = /\.(?:tsx?|jsx?|mjs|cjs|prisma)$/;
const read = (rel: string) => {
    const raw = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    return CODE_FILE.test(rel) ? codeOf(raw) : raw;
};

const proposeTools = read('src/lib/mcp/tools/propose-tools.ts');
const usecase = read('src/app-layer/usecases/agent-proposals.ts');

describe('MCP propose — the propose-not-commit lock', () => {
    it('propose tools NEVER import an entity create/update/delete usecase', () => {
        // The one thing this PR cannot ship: a propose tool that creates a real
        // record. It may only call `createAgentProposal` (the queue).
        const entityMutators = /\b(createRisk|createControl|createPolicy|createFinding|updateRisk|deleteRisk|applySession|createProcessMap|saveProcessMap|createProcessMapWithGraph|applyApprovedProcessMap)\b/;
        expect(proposeTools).not.toMatch(entityMutators);
        // Nor a module's record (P11.3c3): a module proposal action is only
        // ever applied by the approval, never by the tool that proposes it.
        expect(proposeTools).not.toMatch(/\.apply\(/);
        expect(proposeTools).not.toMatch(/\bcreateCrm\w*\(/);
        // It DOES go through the proposal queue.
        expect(proposeTools).toMatch(/createAgentProposal/);
        expect(proposeTools).toMatch(/from ['"]@\/app-layer\/usecases\/agent-proposals['"]/);
    });

    it('the approval usecase runs the REAL create usecases (the commit happens on human approval)', () => {
        for (const fn of ['createRisk', 'createControl', 'createPolicy', 'createFinding']) {
            expect(usecase).toMatch(new RegExp(`\\b${fn}\\b`));
        }
        // A process map (#5053) is created through its own applier, which runs
        // `createProcessMapWithGraph` as the approver. Bound to the approval's
        // body: the import alone would satisfy a whole-file needle.
        expect(functionBodyOf(usecase, 'approveAgentProposal')).toMatch(/\bapplyApprovedProcessMap\(/);
        // A module's record (P11.3c3) is created by the module's own action,
        // run by the approval as the approver.
        expect(functionBodyOf(usecase, 'approveAgentProposal')).toMatch(/\bpreparedModule\.action\.apply\(/);
        // Approval is a privileged human action.
        expect(usecase).toMatch(/assertCanWrite/);
    });

    it('approval audits the commit as a HUMAN action with agent attribution', () => {
        const approveBlock = usecase.slice(usecase.indexOf('approveAgentProposal'));
        expect(approveBlock).toMatch(/actorType:\s*['"]USER['"]/);
        expect(approveBlock).toMatch(/AGENT_PROPOSAL_APPROVED/);
        expect(approveBlock).toMatch(/proposedByApiKeyId/);
    });
});

describe('the one exception: an Islestone change made at once (module 6.3e)', () => {
    const automatic = read('src/app-layer/usecases/agent-proposal-automatic.ts');

    it('has one caller, the propose tools, and there only behind a module action that allows it', () => {
        const callers = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] }).map((f) => repoRelative(f)).filter((f) => /\bmakeProposalAutomatically\(/.test(read(f)));
        expect(callers.sort()).toEqual(['src/app-layer/usecases/agent-proposal-automatic.ts', 'src/lib/mcp/tools/propose-tools.ts']);
        const body = functionBodyOf(proposeTools, 'runProposeToolAskingUser');
        // The proposal is written first; what may be made at once is asked of the row.
        expect(body.indexOf('createAgentProposal(')).toBeLessThan(body.indexOf('makeProposalAutomatically('));
        expect(body).toMatch(/tool\.moduleAction\?\.automatic && \(await makeProposalAutomatically\(/);
    });

    it('is no compliance record’s: only a module’s proposal, and only the module Islestone’s', () => {
        expect(functionBodyOf(automatic, 'attempt')).toMatch(/row\.kind !== 'MODULE'/);
        for (const mutator of ['createRisk', 'createControl', 'createPolicy', 'createFinding']) expect(automatic).not.toContain(mutator);
        // One item or one comment. A plan, new dates and the answer to a form are drafts to read first.
        expect(moduleProposalActions().filter((a) => a.automatic).map((a) => `${a.module} ${a.action}`)).toEqual(['PM work_item', 'PM work_item_change', 'PM assignment', 'PM comment']);
    });

    it('asks the ladder and claims no human: no signature, no reviewer, its own audit action', () => {
        const attempt = functionBodyOf(automatic, 'attempt');
        expect(attempt).toMatch(/\.rung !== 'AUTO_APPROVAL'/);
        expect(automatic).not.toMatch(/agentProposalApproval|approveAgentProposal|reviewedByUserId|actorType: 'USER'/);
        expect(attempt).toMatch(/AGENT_PROPOSAL_AUTOMATIC/);
    });
});

describe('MCP propose — scope model', () => {
    it('propose tools require the mcp:propose capability (strictly more privileged than read)', () => {
        // The capability moved from an inline call in the runner into the one
        // gate, where it sits beside the exposure allowlist, the resource scope
        // and the principal's create permission — so a refusal at any of them
        // writes exactly one audit row, in one place. The runner DECLARES the
        // capability and the gate ENFORCES it; both halves are asserted, each
        // bounded to the function that owns it, because either alone would pass
        // while the other was gone. The declaration lives in
        // `runProposeToolAskingUser` (#6121, the elicitation path), and
        // `runProposeTool` is only its non-asking wrapper, so the wrapper is
        // held to delegating there rather than to a path of its own.
        expect(functionBodyOf(proposeTools, 'runProposeToolAskingUser')).toMatch(
            /capability:\s*['"]propose['"]/,
        );
        expect(functionBodyOf(proposeTools, 'runProposeTool')).toMatch(/\brunProposeToolAskingUser\(/);
        const gate = functionBodyOf(read('src/lib/mcp/authorize.ts'), 'authorizeToolCall');
        expect(gate).toMatch(/enforceMcpCapability\(/);
    });

    it('mcp:propose is a valid scope; there is NO write-direct scope', () => {
        expect(VALID_SCOPES).toContain('mcp:propose');
        expect(VALID_SCOPES).not.toContain('mcp:write');
        expect(VALID_SCOPES).not.toContain('mcp:write-direct');
    });
});

describe('MCP propose — boundary validation + sanitisation', () => {
    it('proposed content is validated against the create-schema before queueing', () => {
        expect(usecase).toMatch(/CreateRiskSchema/);
        expect(usecase).toMatch(/CreateControlSchema/);
        expect(usecase).toMatch(/CreatePolicySchema/);
        expect(usecase).toMatch(/ProposedFindingSchema/);
        expect(usecase).toMatch(/\.safeParse\(/);
    });

    it('proposed free text is sanitised (Epic D) at the boundary before it enters the queue', () => {
        expect(usecase).toMatch(/sanitizePlainText/);
        expect(usecase).toMatch(/from ['"]@\/lib\/security\/sanitize['"]/);
    });
});

describe('MCP propose — AgentProposal model hardening', () => {
    it('AgentProposal free-text is encrypted at rest (Epic B)', () => {
        expect(ENCRYPTED_FIELDS.AgentProposal).toBeDefined();
        expect(ENCRYPTED_FIELDS.AgentProposal).toContain('rationale');
        expect(ENCRYPTED_FIELDS.AgentProposal).toContain('payloadJson');
    });

    it('AgentProposal is index-covered on (tenantId, status, createdAt)', () => {
        const schema = readPrismaSchema();
        const block = schema.slice(schema.indexOf('model AgentProposal'));
        expect(block).toMatch(/@@index\(\[tenantId, status, createdAt\]\)/);
    });

    it('AgentProposal has RLS tenant-isolation policies in a migration', () => {
        const mig = read('prisma/migrations/20260701140000_mcp_agent_proposal/migration.sql');
        expect(mig).toMatch(/ENABLE ROW LEVEL SECURITY/);
        expect(mig).toMatch(/FORCE ROW LEVEL SECURITY/);
        expect(mig).toMatch(/CREATE POLICY tenant_isolation ON "AgentProposal"/);
        expect(mig).toMatch(/CREATE POLICY superuser_bypass ON "AgentProposal"/);
    });
});

describe('MCP propose — AISVS C9/C10 write-surface documented', () => {
    it('the implementation note covers the agentic write surface against AISVS C9/C10', () => {
        const note = read('docs/implementation-notes/2026-07-01-mcp-propose-writes.md');
        expect(note).toMatch(/AISVS/);
        expect(note).toMatch(/C9/);
        expect(note).toMatch(/C10/);
        expect(note).toMatch(/propose-not-commit/i);
    });
});
