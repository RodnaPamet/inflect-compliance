/**
 * A PERSONA IS ADOPTED IN ONE PLACE, BEHIND ONE SOURCE CONSTANT
 * (`docs/agent-personas.md`, Step 3).
 *
 *   1. `AGENT_PERSONAS_ACTIVE` is a PLAIN boolean literal in a module that
 *      imports nothing, and nothing in `src/` writes it: not an env var, not a
 *      tenant setting. Released (`true`) after Step 5 red-teamed the catalogue;
 *      setting it back to `false` is the rollback, and updates this file too.
 *   2. Both functions of the adoption usecase ask it as their FIRST act.
 *   3. Only that usecase tells `createAgentProfile` where a version came from,
 *      so no other path can mark a version as a persona's, or save beside one,
 *      without passing the person check, the version check and the brake.
 *
 * What the brake does is asserted against the real database in
 * `tests/integration/agent-persona-adoption.test.ts`; this file reads the
 * source for what no behaviour shows.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';

import { codeOf, declarationOf } from '../helpers/source-blocks';
import { repoRelativeFiles } from '../helpers/repo-files';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const BRAKE = 'src/lib/agentic/personas/brake.ts';
const ADOPTION = 'src/app-layer/usecases/agent-persona-adoption.ts';
const sources = () => repoRelativeFiles().filter((rel) => rel.startsWith('src/') && /\.tsx?$/.test(rel));

/** The functions of a file by name, and every call it makes to `callee`. */
function parse(rel: string) {
    const file = ts.createSourceFile(rel, read(rel), ts.ScriptTarget.Latest, true);
    const functions = new Map<string, ts.FunctionDeclaration>();
    const calls: { callee: string; args: number }[] = [];
    const walk = (node: ts.Node): void => {
        if (ts.isFunctionDeclaration(node) && node.name) functions.set(node.name.text, node);
        if (ts.isCallExpression(node)) calls.push({ callee: node.expression.getText(file).split('.').pop() ?? '', args: node.arguments.length });
        ts.forEachChild(node, walk);
    };
    walk(file);
    return { file, functions, calls };
}

describe('the agent personas brake', () => {
    it('is the literal true, declared once, in a module that imports nothing', () => {
        const code = codeOf(read(BRAKE));
        expect([...code.matchAll(/\bAGENT_PERSONAS_ACTIVE\s*=/g)]).toHaveLength(1);
        const value = declarationOf(read(BRAKE), 'AGENT_PERSONAS_ACTIVE').replace(/^const AGENT_PERSONAS_ACTIVE\s*=\s*/, '');
        expect(value.trim()).toBe('true;');
        expect({
            imports: /\bimport\b|\brequire\(/.test(code),
            environment: /process\.env|\benv\./.test(code),
        }).toEqual({ imports: false, environment: false });
    });

    it('is read by the adoption usecase and written nowhere else in src/', () => {
        const readers: string[] = [];
        const writers: string[] = [];
        for (const rel of sources()) {
            if (rel === BRAKE) continue;
            const src = codeOf(read(rel));
            if (!src.includes('AGENT_PERSONAS_ACTIVE')) continue;
            readers.push(rel);
            if (/AGENT_PERSONAS_ACTIVE\s*=[^=]|(?:const|let|var)\s+AGENT_PERSONAS_ACTIVE\b|defineProperty/.test(src)) writers.push(rel);
        }
        expect(readers).toContain(ADOPTION);
        expect(writers).toEqual([]);
    });

    it('is the first act of both functions of the adoption usecase', () => {
        const { file, functions } = parse(ADOPTION);
        const exported = [...functions.values()].filter((f) => f.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
        const firstActs = exported.map((f) => [f.name!.text, f.body!.statements[0].getText(file)]);
        expect(firstActs).toEqual([
            ['listPersonasForAgent', 'assertPersonasActive();'],
            ['adoptPersona', 'assertPersonasActive();'],
        ]);
    });
});

describe('only the adoption usecase says where a version came from', () => {
    it('no other file names the adoption, reads a mark, or passes createAgentProfile a source', () => {
        const naming: Record<string, string[]> = { createAgentProfile: [], adoptPersona: [], personaSourceMarkFor: [] };
        const withSource: string[] = [];
        for (const rel of sources()) {
            const code = codeOf(read(rel));
            const named = Object.keys(naming).filter((id) => new RegExp(`\\b${id}\\b`).test(code));
            if (named.length === 0) continue;
            for (const id of named) naming[id].push(rel);
            for (const call of parse(rel).calls) {
                if (call.callee === 'createAgentProfile' && call.args > 3) withSource.push(rel);
            }
        }
        // Every file that NAMES each function, so an alias, a spread or a stored
        // reference in a new file is seen as well as a plain call.
        const routes = 'src/app/api/t/[tenantSlug]/admin/agents/[agentId]/profile';
        const sorted = Object.fromEntries(Object.entries(naming).map(([id, files]) => [id, files.sort()]));
        expect(sorted).toEqual({
            createAgentProfile: [
                'src/app-layer/usecases/agent-builder.ts',
                ADOPTION,
                'src/app-layer/usecases/agent-profiles.ts',
                `${routes}/route.ts`,
            ],
            adoptPersona: [ADOPTION, `${routes}/personas/route.ts`],
            personaSourceMarkFor: ['src/app-layer/usecases/agent-profiles.ts'],
        });
        expect(withSource).toEqual([ADOPTION]);
    });
});
