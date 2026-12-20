/**
 * AGENT CODE EXECUTION IS HELD BY ONE SOURCE CONSTANT, READ FIRST
 * (`docs/agent-code-execution-design.md`, "Who may use it: four keys and a
 * brake", item 5; Step 3).
 *
 *   1. `CODE_EXECUTION_ACTIVE` is a PLAIN boolean literal, in a module that
 *      imports nothing, and nothing in `src/` writes it. Not an env var, not a
 *      template, not a tenant setting. Step 6 released it (`true`) in a commit
 *      of its own, so reverting that commit is the rollback.
 *   2. The `run_code` arm reads it as its FIRST act, before the inputs are
 *      resolved, the program staged, a slot claimed or the gateway asked.
 *
 * With the brake set, every call returns the same refusal and nothing
 * observable distinguishes an arm that reads the brake first from one that
 * stages first and then refuses, so this file reads the SOURCE. The behaviour
 * with the brake off and on is asserted in
 * `tests/integration/code-execution-run-code.test.ts`.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { codeOf, declarationOf } from '../helpers/source-blocks';
import { repoRelativeFiles } from '../helpers/repo-files';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const BRAKE = 'src/lib/agentic/code-execution/brake.ts';
const ARM = 'src/lib/agentic/code-execution/run-code-tool.ts';

describe('the code execution brake', () => {
    it('is the literal true since Step 6, declared once', () => {
        expect([...codeOf(read(BRAKE)).matchAll(/\bCODE_EXECUTION_ACTIVE\s*=/g)]).toHaveLength(1);
        const value = declarationOf(read(BRAKE), 'CODE_EXECUTION_ACTIVE').replace(/^const CODE_EXECUTION_ACTIVE\s*=\s*/, '');
        expect(value.trim()).toBe('true;');
    });

    it('lives in a module that imports nothing and reads no environment', () => {
        const code = codeOf(read(BRAKE));
        expect({
            imports: /\bimport\b|\brequire\(/.test(code),
            environment: /process\.env|\benv\./.test(code),
        }).toEqual({ imports: false, environment: false });
    });

    it('is written nowhere in src/: no other declaration, assignment or redefinition', () => {
        const writers: string[] = [];
        let readers = 0;
        for (const rel of repoRelativeFiles()) {
            if (!rel.startsWith('src/') || !/\.(ts|tsx)$/.test(rel) || rel === BRAKE) continue;
            const src = codeOf(read(rel));
            if (!src.includes('CODE_EXECUTION_ACTIVE')) continue;
            readers += 1;
            if (/CODE_EXECUTION_ACTIVE\s*=[^=]|(?:const|let|var)\s+CODE_EXECUTION_ACTIVE\b|defineProperty/.test(src)) {
                writers.push(rel);
            }
        }
        // The denominator: the arm reads it, so the scan saw at least one file.
        expect(readers).toBeGreaterThan(0);
        expect(writers).toEqual([]);
    });
});

describe('the run_code arm reads the brake before anything else', () => {
    const body = () => {
        const code = codeOf(read(ARM));
        const start = code.indexOf('const runCode = async');
        expect(start).toBeGreaterThan(-1);
        return code.slice(start, code.indexOf('const tool: McpReadTool', start));
    };

    it('its first statement refuses CODE_EXECUTION_OFF when the brake is off', () => {
        const afterBrace = body().slice(body().indexOf('{') + 1).trimStart();
        expect(afterBrace.startsWith('if (!CODE_EXECUTION_ACTIVE)')).toBe(true);
        const firstIf = afterBrace.slice(0, afterBrace.indexOf('}') + 1);
        expect(firstIf).toContain("refuse('CODE_EXECUTION_OFF'");
    });

    it('stages, claims and opens the session only after it', () => {
        const b = body();
        const brakeAt = b.indexOf('CODE_EXECUTION_ACTIVE');
        for (const later of ['resolveInputs(', 'buildStagingTar(', 'sessionFor(', 'execBounded(']) {
            expect([later, b.indexOf(later) > brakeAt]).toEqual([later, true]);
        }
    });
});
