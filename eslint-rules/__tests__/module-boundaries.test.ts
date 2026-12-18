/**
 * `local/module-boundaries` — RuleTester, plus the shared scope it reads.
 *
 * The `valid` cases are the load-bearing half, as the README asks: each
 * narrowing the rule makes (a module's own files, the contract, the registry
 * seam, the platform services a module may use, a package, legacy importing
 * legacy) has a case that goes red if it breaks. The `invalid` cases are every
 * way across a boundary: legacy into CRM, CRM into ERP and back, through every
 * kind of load, a contract laundering internals, a module reaching GRC domain
 * code, and a file that names both modules.
 *
 * Cases carry a `filename`, because the decision depends on which module the
 * importing file belongs to. Paths are absolute under the working directory,
 * which is what the rule makes them relative to.
 */
import * as path from 'node:path';
import { RuleTester } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';

// CommonJS on purpose — see eslint-rules/index.js.
const rule = require('../rules/module-boundaries');
const scope = require('../module-boundaries');

const at = (rel: string) => path.join(process.cwd(), rel);

const CRM_PAGE = 'src/app/t/[tenantSlug]/(app)/crm/accounts/page.tsx';
const CRM_USECASE = 'src/app-layer/usecases/crm/leads.ts';
const ERP_ROUTE = 'src/app/api/t/[tenantSlug]/erp/accounting/route.ts';
const ERP_USECASE = 'src/app-layer/usecases/erp/journal.ts';
const LEGACY_USECASE = 'src/app-layer/usecases/risk.ts';
const REGISTRY = 'src/lib/modules/registry.ts';
const CRM_CONTRACT = 'src/lib/modules/crm/contract.ts';
const CRM_AGENT_TOOLS = 'src/lib/modules/crm/agent-tools.ts';
const ERP_AGENT_TOOLS = 'src/lib/modules/erp/agent-tools.ts';
const TOOL_REGISTRY = 'src/lib/mcp/tools/registry.ts';

const ruleTester = new RuleTester({
    languageOptions: { parser: tsParser, ecmaVersion: 2022, sourceType: 'module' },
});

describe('eslint-rules/module-boundaries.js — which module a path belongs to', () => {
    it.each([
        [CRM_PAGE, 'CRM'],
        [CRM_USECASE, 'CRM'],
        ['src/components/crm/LeadTable.tsx', 'CRM'],
        ['src/lib/modules/crm/manifest.ts', 'CRM'],
        ['src/app/t/[tenantSlug]/(app)/reports/crm-pipeline/page.tsx', 'CRM'],
        ['src/lib/billing/crm-seats.ts', 'CRM'],
        [ERP_ROUTE, 'ERP'],
        ['prisma/schema/erp-accounting.prisma', 'ERP'],
        ['prisma/schema/crm.prisma', 'CRM'],
        [LEGACY_USECASE, null],
        [REGISTRY, null],
        ['src/lib/modules/gate.ts', null],
        // A name that merely starts with the letters is not the module.
        ['src/lib/crmish/x.ts', null],
        ['src/components/ErpLikeTable.tsx', null],
        ['src/lib/erpnext-import.ts', null],
        // Both is no single module.
        ['src/lib/modules/crm/erp-bridge.ts', null],
    ])('%s → %s', (rel, expected) => {
        expect(scope.moduleOfPath(rel)).toBe(expected);
    });

    it('a file naming both modules is reported as naming both', () => {
        expect(scope.modulesOfPath('src/lib/modules/crm/erp-bridge.ts')).toEqual(['CRM', 'ERP']);
    });

    it('resolves the alias and relative specifiers, and leaves packages alone', () => {
        expect(scope.resolveSpecifier(CRM_USECASE, '@/lib/modules/erp/contract')).toBe('src/lib/modules/erp/contract');
        expect(scope.resolveSpecifier(CRM_USECASE, '../erp/journal')).toBe('src/app-layer/usecases/erp/journal');
        expect(scope.resolveSpecifier(CRM_USECASE, './pipeline')).toBe('src/app-layer/usecases/crm/pipeline');
        expect(scope.resolveSpecifier(CRM_USECASE, '@inflect/ui/components/ui/button')).toBeNull();
        expect(scope.resolveSpecifier(CRM_USECASE, 'zod')).toBeNull();
    });

    it('every seam and grant carries a reason', () => {
        const entries = [
            ...scope.SEAMS,
            ...scope.AGENT_ENGINE_SEAMS,
            ...scope.PLATFORM_APP_LAYER,
            ...Object.values(scope.FOREIGN_APP_LAYER as Record<string, { reason: string }[]>).flat(),
        ];
        expect(entries.length).toBeGreaterThan(5);
        expect(entries.filter((e: { reason?: string }) => !e.reason || e.reason.trim().length < 10)).toEqual([]);
    });

    it('grants a module exactly the modules it is granted, and app-layer domain code is not among them', () => {
        expect(scope.appLayerGrantFor('CRM', 'src/app-layer/context')).not.toBeNull();
        expect(scope.appLayerGrantFor('CRM', 'src/app-layer/automation')).not.toBeNull();
        expect(scope.appLayerGrantFor('CRM', 'src/app-layer/automation/events.ts')).not.toBeNull();
        expect(scope.appLayerGrantFor('CRM', 'src/app-layer/usecases/risk')).toBeNull();
        expect(scope.appLayerGrantFor('CRM', 'src/app-layer/repositories/RiskRepository')).toBeNull();
        // An exact entry is not a prefix: context-system is its own entry, and
        // `context-other` would be nobody's.
        expect(scope.appLayerGrantFor('CRM', 'src/app-layer/context-other')).toBeNull();
        // The task engine is Platform: every module reaches its usecases, and
        // only the files listed, not every task-* sibling.
        for (const m of ['CRM', 'ERP']) {
            expect(scope.appLayerGrantFor(m, 'src/app-layer/usecases/task.ts')).not.toBeNull();
            expect(scope.appLayerGrantFor(m, 'src/app-layer/repositories/TaskRepository.ts')).not.toBeNull();
        }
        expect(scope.appLayerGrantFor('CRM', 'src/app-layer/usecases/task-source-reconcile')).toBeNull();
    });

    it('refuses the task engine to a module with a separate work engine, and only to it (owner decision 799)', () => {
        expect(scope.SEPARATE_WORK_ENGINE_MODULES).toEqual(['PM']);
        const taskEntries = scope.PLATFORM_APP_LAYER.filter((e: { exceptFor?: string[] }) => e.exceptFor !== undefined);
        // Every entry of the task engine, and nothing else, carries the exception.
        expect(taskEntries.map((e: { path: string }) => e.path).sort()).toEqual(
            [
                'src/app-layer/domain/task-status',
                'src/app-layer/policies/task.policies',
                'src/app-layer/repositories/TaskRepository',
                'src/app-layer/schemas/task-checklist.schemas',
                'src/app-layer/usecases/task',
                'src/app-layer/usecases/task-checklist',
                'src/app-layer/usecases/task-module',
                'src/app-layer/usecases/task-reminders',
            ].sort(),
        );
        for (const e of taskEntries) {
            expect(scope.appLayerGrantFor('PM', `${e.path}.ts`)).toBeNull();
            expect(scope.appLayerGrantFor('CRM', `${e.path}.ts`)).not.toBeNull();
        }
        // The rest of the Platform layer stays open to the module.
        expect(scope.appLayerGrantFor('PM', 'src/app-layer/context')).not.toBeNull();
        expect(scope.appLayerGrantFor('PM', 'src/app-layer/events/audit.ts')).not.toBeNull();
    });

    it("admits from the agentic engine only the tool types, into a module's own agent-tools file", () => {
        for (const [m, file] of [['CRM', CRM_AGENT_TOOLS], ['ERP', ERP_AGENT_TOOLS]]) {
            expect(scope.agentEngineSeamFor(m, file, 'src/lib/mcp/tools/types.ts', true)).not.toBeNull();
            // A value load carries runtime code: refused even from the one path.
            expect(scope.agentEngineSeamFor(m, file, 'src/lib/mcp/tools/types', false)).toBeNull();
            expect(scope.agentEngineSeamFor(m, file, 'src/lib/mcp/tools/propose-tools', true)).toBeNull();
            expect(scope.agentEngineSeamFor(m, file, 'src/lib/agentic/agent-driver', true)).toBeNull();
        }
        // Another module's file name, or any other file of the module, is not it.
        expect(scope.agentEngineSeamFor('CRM', ERP_AGENT_TOOLS, 'src/lib/mcp/tools/types', true)).toBeNull();
        expect(scope.agentEngineSeamFor('CRM', CRM_USECASE, 'src/lib/mcp/tools/types', true)).toBeNull();
        expect(scope.agentEngineTreeOf('src/lib/mcp/tools/types.ts')).toBe('src/lib/mcp/');
        expect(scope.agentEngineTreeOf('src/lib/mcpish/x')).toBeNull();
    });
});

describe('local/module-boundaries', () => {
    it('runs its cases through the TypeScript parser, not espree', () => {
        expect(() => tsParser.parse(`import type X from '@/lib/modules/crm/contract';`, { sourceType: 'module' })).not.toThrow();
    });

    ruleTester.run('module-boundaries', rule, {
        valid: [
            {
                name: 'a CRM file imports its own module, by alias and relatively',
                filename: at(CRM_PAGE),
                code: `import { listLeads } from '@/app-layer/usecases/crm/leads';\nimport { LeadTable } from '@/components/crm/LeadTable';\nimport x from './_parts/filters';`,
            },
            {
                name: 'CRM reaches ERP through the ERP contract',
                filename: at(CRM_USECASE),
                code: `import type { SalesIntentV1 } from '@/lib/modules/erp/contract';\nimport { INTENT_SCHEMA } from '@/lib/modules/erp/contract/intent';`,
            },
            {
                name: 'legacy code reaches a module through its contract',
                filename: at(LEGACY_USECASE),
                code: `import type { LeadRef } from '@/lib/modules/crm/contract';`,
            },
            {
                name: 'the registry imports each manifest (the seam)',
                filename: at(REGISTRY),
                code: `import crm from './crm/manifest';\nimport erp from '@/lib/modules/erp/manifest';`,
            },
            {
                name: 'a module uses the platform services in src/app-layer',
                filename: at(ERP_ROUTE),
                code: [
                    `import { getTenantCtx } from '@/app-layer/context';`,
                    `import type { RequestContext } from '@/app-layer/types';`,
                    `import { logEvent } from '@/app-layer/events/audit';`,
                    `import { emitAutomationEvent } from '@/app-layer/automation';`,
                    `import { assertCanRead } from '@/app-layer/policies/common';`,
                ].join('\n'),
            },
            {
                name: 'a module uses shared libraries, UI and packages freely',
                filename: at(CRM_PAGE),
                code: `import { Button } from '@inflect/ui/components/ui/button';\nimport { DataTable } from '@/components/ui/table';\nimport { log } from '@/lib/observability';\nimport { z } from 'zod';`,
            },
            {
                name: 'a module attaches its work to the task engine through the task usecases',
                filename: at(CRM_USECASE),
                code: `import { createTask, addTaskLink } from '@/app-layer/usecases/task';\nimport { assertCanWriteTasks } from '@/app-layer/policies/task.policies';`,
            },
            {
                name: "a module declares its agent tools with the shared tool types, and its handlers call its own usecases",
                filename: at(CRM_AGENT_TOOLS),
                code: `import type { McpReadTool } from '@/lib/mcp/tools/types';\nimport { type McpTool } from '../../mcp/tools/types';\nexport type { McpReadTool as CrmTool } from '@/lib/mcp/tools/types';\nimport { listLeads } from '@/app-layer/usecases/crm/leads';`,
            },
            {
                name: "the tool registry imports each module's agent tools (the seam)",
                filename: at(TOOL_REGISTRY),
                code: `import { CRM_AGENT_TOOLS } from '@/lib/modules/crm/agent-tools';\nimport { ERP_AGENT_TOOLS } from '../../modules/erp/agent-tools';`,
            },
            {
                name: 'legacy code loads the model SDK and the engine (other rules govern that)',
                filename: at(LEGACY_USECASE),
                code: `import { flue } from '@flue/runtime';\nimport { engageKillSwitch } from '@/lib/agentic/kill-switch';`,
            },
            {
                name: 'a package whose name only starts like an SDK is not one',
                filename: at(CRM_USECASE),
                code: `import aim from 'aim';\nimport { openaiLike } from 'openai-compat-shim';`,
            },
            {
                name: 'legacy code imports legacy code, app-layer included',
                filename: at(LEGACY_USECASE),
                code: `import { TaskRepository } from '@/app-layer/repositories/TaskRepository';\nimport { getModules } from '@/lib/modules/registry';`,
            },
            {
                name: 'a contract imports another contract file and shared libraries',
                filename: at(CRM_CONTRACT),
                code: `import { LEAD_STATUS } from './contract/status';\nimport { z } from 'zod';\nimport type { SalesIntentV1 } from '@/lib/modules/erp/contract';`,
            },
            {
                name: 'a computed dynamic import is not resolved',
                filename: at(LEGACY_USECASE),
                code: `const m = 'crm'; export const load = () => import(\`@/lib/modules/\${m}/manifest\`);`,
            },
            {
                name: 'a word that only begins with the letters is not the module',
                filename: at(LEGACY_USECASE),
                code: `import { x } from '@/lib/erpnext-import';`,
            },
        ],
        invalid: [
            {
                name: 'a module loads model and agent SDKs of its own',
                filename: at(CRM_USECASE),
                code: `import OpenAI from 'openai';\nimport Anthropic from '@anthropic-ai/sdk';\nimport type { Tool } from '@modelcontextprotocol/sdk/types.js';\nconst lc = await import('@langchain/core');\nconst flue = require('@flue/runtime');`,
                errors: [
                    { messageId: 'agentPackage' },
                    { messageId: 'agentPackage' },
                    { messageId: 'agentPackage' },
                    { messageId: 'agentPackage' },
                    { messageId: 'agentPackage' },
                ],
            },
            {
                name: 'a module drives the agentic engine itself instead of declaring tools',
                filename: at(ERP_ROUTE),
                code: `import { engageKillSwitch, type KillScope } from '@/lib/agentic/kill-switch';\nexport * from '@/lib/mcp/tools/registry';\nimport { embed } from '@/lib/ai/embeddings';\nconst x = await import('@/lib/agentic/drivers/tool-runner');`,
                errors: [
                    { messageId: 'agentEngine' },
                    { messageId: 'agentEngine' },
                    { messageId: 'agentEngine' },
                    { messageId: 'agentEngine' },
                ],
            },
            {
                name: 'the agent-tools file takes runtime code, or another engine path, from the engine',
                filename: at(ERP_AGENT_TOOLS),
                code: `import { McpReadTool } from '@/lib/mcp/tools/types';\nimport { type McpTool, TOOL_LIMIT } from '@/lib/mcp/tools/types';\nimport type { McpProposeTool } from '@/lib/mcp/tools/propose-tools';\nexport type { AgentDriver } from '@/lib/agentic/agent-driver';`,
                errors: [
                    { messageId: 'agentEngine' },
                    { messageId: 'agentEngine' },
                    { messageId: 'agentEngine' },
                    { messageId: 'agentEngine' },
                ],
            },
            {
                name: 'module code other than its agent-tools file takes engine types',
                filename: at(CRM_USECASE),
                code: `import type { McpReadTool } from '@/lib/mcp/tools/types';`,
                errors: [{ messageId: 'agentEngine' }],
            },
            {
                name: "engine code other than the registry, or another module, imports a module's agent tools",
                filename: at('src/lib/agentic/drivers/tool-runner/tools.ts'),
                code: `import { CRM_AGENT_TOOLS } from '@/lib/modules/crm/agent-tools';`,
                errors: [{ messageId: 'foreignInternal' }],
            },
            {
                name: "ERP's agent tools import CRM's",
                filename: at(ERP_AGENT_TOOLS),
                code: `import { CRM_AGENT_TOOLS } from '@/lib/modules/crm/agent-tools';`,
                errors: [{ messageId: 'foreignInternal' }],
            },
            {
                name: 'legacy code imports a CRM usecase',
                filename: at(LEGACY_USECASE),
                code: `import { listLeads } from '@/app-layer/usecases/crm/leads';`,
                errors: [{ messageId: 'foreignInternal' }],
            },
            {
                name: 'a legacy component imports a CRM component',
                filename: at('src/components/layout/AppShell.tsx'),
                code: `import { LeadTable } from '@/components/crm/LeadTable';`,
                errors: [{ messageId: 'foreignInternal' }],
            },
            {
                name: 'legacy code imports the module index, which is not the contract',
                filename: at(LEGACY_USECASE),
                code: `import crm from '@/lib/modules/crm';`,
                errors: [{ messageId: 'foreignInternal' }],
            },
            {
                name: 'a file other than the registry imports a manifest',
                filename: at('src/components/layout/ModuleSwitcher.tsx'),
                code: `import crm from '@/lib/modules/crm/manifest';`,
                errors: [{ messageId: 'foreignInternal' }],
            },
            {
                name: 'CRM imports an ERP usecase relatively',
                filename: at(CRM_USECASE),
                code: `import { postJournal } from '../erp/journal';`,
                errors: [{ messageId: 'foreignInternal' }],
            },
            {
                name: 'ERP imports a CRM type: an internal type is an internal dependency',
                filename: at(ERP_USECASE),
                code: `import type { Lead } from '@/app-layer/usecases/crm/leads';`,
                errors: [{ messageId: 'foreignInternal' }],
            },
            {
                name: 'ERP re-exports from CRM, and star-exports from it',
                filename: at(ERP_USECASE),
                code: `export { listLeads } from '@/app-layer/usecases/crm/leads';\nexport * from '@/components/crm/LeadTable';`,
                errors: [{ messageId: 'foreignInternal' }, { messageId: 'foreignInternal' }],
            },
            {
                name: 'CRM loads ERP at run time: import(), require() and import = require()',
                filename: at(CRM_USECASE),
                code: `export const a = () => import('@/app-layer/usecases/erp/journal');\nexport const b = require('@/app-layer/usecases/erp/journal');\nimport c = require('@/app-layer/usecases/erp/journal');`,
                errors: [{ messageId: 'foreignInternal' }, { messageId: 'foreignInternal' }, { messageId: 'foreignInternal' }],
            },
            {
                name: 'a CRM route under a shared root imports ERP internals',
                filename: at('src/app/t/[tenantSlug]/(app)/reports/crm-pipeline/page.tsx'),
                code: `import { ledger } from '@/components/erp/Ledger';`,
                errors: [{ messageId: 'foreignInternal' }],
            },
            {
                name: 'the contract re-exports the module\'s repository',
                filename: at(CRM_CONTRACT),
                code: `export { LeadRepository } from '@/app-layer/repositories/crm/LeadRepository';`,
                errors: [{ messageId: 'contractInternal' }],
            },
            {
                name: 'a contract file under contract/ imports a usecase',
                filename: at('src/lib/modules/erp/contract/intent.ts'),
                code: `import { postJournal } from '../../../../app-layer/usecases/erp/journal';`,
                errors: [{ messageId: 'contractInternal' }],
            },
            {
                name: 'CRM imports a GRC usecase and a GRC repository',
                filename: at(CRM_USECASE),
                code: `import { createRisk } from '@/app-layer/usecases/risk';\nimport { RiskRepository } from '@/app-layer/repositories/RiskRepository';`,
                errors: [{ messageId: 'legacyAppLayer' }, { messageId: 'legacyAppLayer' }],
            },
            {
                name: 'ERP imports a GRC policy file, not the common floor',
                filename: at(ERP_ROUTE),
                code: `import { assertCanEditRisk } from '@/app-layer/policies/risk.policies';`,
                errors: [{ messageId: 'legacyAppLayer' }],
            },
            {
                name: 'a file whose path names both modules',
                filename: at('src/lib/modules/crm/erp-bridge.ts'),
                code: `export const x = 1;`,
                errors: [{ messageId: 'twoModules' }],
            },
        ],
    });
});
