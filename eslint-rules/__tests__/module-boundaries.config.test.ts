/**
 * The repo's own ESLint configuration applies `local/module-boundaries` where
 * module code will live.
 *
 * `module-boundaries.test.ts` proves the RULE; this proves the CONFIG turns it
 * on for the paths the Inflect Business phases will write to (the agreed P01
 * layout: pages under `(app)/crm`, APIs under `api/t/[tenantSlug]/erp`, the
 * module manifests under `src/lib/modules/<m>/`, components and usecases in a
 * `crm` / `erp` directory). Each planted crossing is linted with
 * `eslint.config.mjs` exactly as `npx eslint .` would, including at a path
 * whose config block REPLACES `no-restricted-imports` and
 * `no-restricted-syntax` for its own files (the audit procedures), which is
 * where a selector-based ban would go quiet.
 *
 * ESLint runs in a child process because it loads `eslint.config.mjs` with a
 * native dynamic import Jest's module system does not provide. Only this rule
 * runs, with no TypeScript program: a planted path is on no disk, and a
 * type-aware rule elsewhere in the config cannot parse it. A fatal message is
 * refused below, so a planted file that fails to parse cannot pass the
 * "allows" cases by never being read.
 */
import { execFileSync } from 'child_process';
import * as path from 'path';

const ROOT = path.resolve(__dirname, '../..');
const RULE_ID = 'local/module-boundaries';

type Case = { filePath: string; text: string; flagged: boolean };

const CASES: readonly Case[] = [
    {
        filePath: 'src/app/t/[tenantSlug]/(app)/crm/accounts/page.tsx',
        text: `import { Ledger } from '@/components/erp/Ledger';\nexport default function P() { return Ledger; }\n`,
        flagged: true,
    },
    {
        filePath: 'src/app/api/t/[tenantSlug]/erp/accounting/route.ts',
        text: `import { listLeads } from '@/app-layer/usecases/crm/leads';\nexport const GET = listLeads;\n`,
        flagged: true,
    },
    {
        filePath: 'src/app-layer/usecases/crm/leads.ts',
        text: `import { createRisk } from '@/app-layer/usecases/risk';\nexport const x = createRisk;\n`,
        flagged: true,
    },
    {
        filePath: 'src/components/layout/ModuleSwitcher.tsx',
        text: `import crm from '@/lib/modules/crm/manifest';\nexport const x = crm;\n`,
        flagged: true,
    },
    {
        // A block in eslint.config.mjs replaces the import and syntax bans
        // for this directory; the rule must still apply.
        filePath: 'src/app-layer/services/audit-procedures/planted-module-crossing.ts',
        text: `import { LeadTable } from '@/components/crm/LeadTable';\nexport const x = LeadTable;\n`,
        flagged: true,
    },
    {
        filePath: 'src/lib/modules/registry.ts',
        text: `import crm from './crm/manifest';\nimport erp from './erp/manifest';\nexport const modules = [crm, erp];\n`,
        flagged: false,
    },
    {
        filePath: 'src/app-layer/usecases/erp/journal.ts',
        text: `import type { SalesIntentV1 } from '@/lib/modules/crm/contract';\nimport { getTenantCtx } from '@/app-layer/context';\nexport type X = SalesIntentV1; export const y = getTenantCtx;\n`,
        flagged: false,
    },
    {
        // Tests may exercise a module's internals; the rule is scoped to src/.
        filePath: 'tests/unit/planted-module-crossing.test.ts',
        text: `import { listLeads } from '@/app-layer/usecases/crm/leads';\nexport const x = listLeads;\n`,
        flagged: false,
    },
];

type LintResult = { filePath: string; ruleIds: string[]; fatal: string[] };

function lint(cases: readonly Case[]): LintResult[] {
    const program = `
        const { ESLint } = require('eslint');
        const cases = JSON.parse(process.argv[1]);
        const eslint = new ESLint({
            cwd: process.cwd(),
            ruleFilter: ({ ruleId }) => ruleId === ${JSON.stringify(RULE_ID)},
            overrideConfig: { languageOptions: { parserOptions: { projectService: false } } },
        });
        (async () => {
            const out = [];
            for (const c of cases) {
                for (const r of await eslint.lintText(c.text, { filePath: c.filePath })) out.push(r);
            }
            process.stdout.write(JSON.stringify(out.map((r) => ({
                filePath: require('path').relative(process.cwd(), r.filePath),
                ruleIds: r.messages.map((m) => m.ruleId),
                fatal: r.messages.filter((m) => m.fatal).map((m) => m.message),
            }))));
        })().catch((e) => { process.stderr.write(String(e && e.stack || e)); process.exit(1); });
    `;
    const out = execFileSync(process.execPath, ['-e', program, JSON.stringify(cases)], {
        cwd: ROOT,
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
    });
    return JSON.parse(out) as LintResult[];
}

describe('the ESLint config applies the module boundaries to src/', () => {
    let results: LintResult[];

    beforeAll(() => {
        results = lint(CASES);
    }, 120_000);

    it('linted every case, and every file parsed, so no verdict below is vacuous', () => {
        expect(results.map((r) => r.filePath)).toEqual(CASES.map((c) => c.filePath));
        expect(results.filter((r) => r.fatal.length > 0)).toEqual([]);
    });

    it.each(CASES.map((c, i) => [c.filePath, c.flagged, i] as const))('%s → flagged: %s', (_file, flagged, i) => {
        expect(results[i].ruleIds.includes(RULE_ID)).toBe(flagged);
    });
});
