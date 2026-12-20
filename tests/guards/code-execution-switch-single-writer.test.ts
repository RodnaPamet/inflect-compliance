/**
 * THE CODE-EXECUTION SWITCH HAS ONE READER AND ONE WRITER (agent code
 * execution, Step 4: `docs/agent-code-execution-design.md`, "Who may use it:
 * four keys and a brake", keys 1 and 2).
 *
 * `AGENT_CODE_EXECUTION` is the operator's override of a switch each WORKSPACE
 * decides, and unset it leaves the answer to
 * `TenantSecuritySettings.codeExecutionEnabled`. A surface that read the
 * variable by itself would report a workspace whose owner turned code
 * execution on as off (the variable is unset in production), or let a
 * workspace whose owner turned it off keep running code. So:
 *
 *   - the variable is read only by `src/env.ts` and the decision's module;
 *   - the column is named only by its reader and by its ONE writer, and the
 *     census of writers has exactly one entry (the step's "done when");
 *   - every surface the switch gates asks the decision: the register grant,
 *     the profile save and approval, admission, the Tool Runner's offer, the
 *     tool's arm and the switch's own section.
 *
 * Over every tracked `src/` file, as CODE (comments blanked).
 */
import { readFileSync } from 'fs';
import path from 'path';

import { repoRelativeFiles } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const ROOT = path.resolve(__dirname, '../..');

const SOURCES = repoRelativeFiles()
    .filter((f) => f.startsWith('src/') && /\.(ts|tsx|js|mjs)$/.test(f))
    .map((file) => ({ file, code: codeOf(readFileSync(path.join(ROOT, file), 'utf8')) }));

/** A read of the variable, in any spelling (`env.X`, `process.env.X`, `env['X']`). */
const VARIABLE_READ = /\benv\s*(?:\.\s*AGENT_CODE_EXECUTION\b(?!_)|\[\s*['"`]AGENT_CODE_EXECUTION['"`]\s*\])/;
/** The workspace's column, named in a `select`, a `data` or a read off a row. */
const COLUMN_NAME = /\bcodeExecutionEnabled\b/;
/** A WRITE of the column: an upsert's or an update's `data`, `create` or `update` naming it. */
const COLUMN_WRITE = /\b(?:create|update|data)\s*:\s*\{[^}]*\bcodeExecutionEnabled\s*:/;

/** The census: every file that writes the column. Exactly one. */
const WRITERS = ['src/app-layer/usecases/code-execution-switch.ts'];
/** The one reader of the variable and the column. */
const READER = 'src/lib/agentic/agent-switches-policy.ts';

describe('AGENT_CODE_EXECUTION is read in one place', () => {
    it('the scan has a population, and the variable is declared where env variables are', () => {
        expect(SOURCES.length).toBeGreaterThan(1000);
        expect(SOURCES.filter((s) => VARIABLE_READ.test(s.code)).map((s) => s.file)).toContain('src/env.ts');
    });

    it("no file but the env module and the decision's own module reads it", () => {
        const readers = SOURCES.filter((s) => VARIABLE_READ.test(s.code)).map((s) => s.file).sort();
        expect(readers).toEqual(['src/env.ts', READER]);
    });
});

describe("the workspace's column has one reader and one writer", () => {
    it('the census of writers has exactly one entry', () => {
        const writers = SOURCES.filter((s) => COLUMN_WRITE.test(s.code)).map((s) => s.file).sort();
        expect(writers).toEqual(WRITERS);
        expect(WRITERS).toHaveLength(1);
    });

    it('the column is named only by its reader and its writer', () => {
        const namers = SOURCES.filter((s) => COLUMN_NAME.test(s.code)).map((s) => s.file).sort();
        expect(namers).toEqual([...WRITERS, READER].sort());
    });

    it('the writer detector sees the writer it names', () => {
        // A mutation proof in place: the pattern must match the writer's own
        // upsert, or the census above would pass with an empty population.
        const writer = SOURCES.find((s) => s.file === WRITERS[0]);
        expect(writer).toBeDefined();
        expect(COLUMN_WRITE.test(writer!.code)).toBe(true);
        expect(COLUMN_WRITE.test('db.x.update({ where: {}, data: { codeExecutionEnabled: true } })')).toBe(true);
        expect(COLUMN_WRITE.test('select: { codeExecutionEnabled: true }')).toBe(false);
    });
});

describe('every surface the switch gates asks the decision', () => {
    // Reached by name (`codeExecutionDecisionFor`) or through the refusal
    // helper that calls it (`assertCodeExecutionOn`, `code-execution/switch.ts`).
    const ASKS = /\b(?:codeExecutionDecisionFor|assertCodeExecutionOn)\s*\(/;
    const askers = SOURCES.filter((s) => ASKS.test(s.code)).map((s) => s.file);

    it.each([
        ['the register grant and the Tools tab', 'src/app-layer/usecases/agent-tool-exposure.ts'],
        ['the profile save, approval and the Behaviour tab', 'src/app-layer/usecases/agent-profiles.ts'],
        ['admission of a profile run', 'src/app-layer/usecases/agent-profile-runs.ts'],
        ["the Tool Runner's offer", 'src/lib/agentic/tool-runner/execute.ts'],
        ["the tool's arm, on every call", 'src/lib/agentic/code-execution/run-code-tool.ts'],
        ["the switch's own section", 'src/app-layer/usecases/code-execution-switch.ts'],
    ])('%s', (_surface, file) => {
        expect(askers).toContain(file);
    });
});
