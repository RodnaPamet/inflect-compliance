/**
 * REACT FLOW HAS ONE DOOR IN THE MODULE (Islestone module A36d; Islestone's guard
 * `react-flow-single-seam`, sub-phase 5.1c, same licensor; its owner decision 613):
 *
 *   1. In the module (a path with a `pm` folder in `src/`), only the rules' flow
 *      view imports `@xyflow/*`, its stylesheet included.
 *   2. The flow view is loaded by `RuleFlowView.tsx` alone, through `next/dynamic`
 *      with `ssr: false`, so React Flow is in no route's first load.
 *   3. The rule graph, and dagre with it, is imported by the flow view alone, so
 *      dagre is in the same on-demand chunk.
 *
 * That the attribution shows is `xyflow-attribution-is-shown.test.ts`'s, for every
 * surface of the product.
 */
import fs from 'node:fs';
import path from 'node:path';

import { bundledSpecifiers, resolveSpecifier, specifiersOf } from '../helpers/client-import-graph';
import { loadsOf } from '../helpers/lazy-loads';
import { REPO_ROOT, repoFiles, repoRelative } from '../helpers/repo-files';

const FLOW = 'src/components/pm/automations/AutomationFlowBuilder.tsx';
const LOADER = 'src/components/pm/automations/RuleFlowView.tsx';
const GRAPH = 'src/lib/pm/automation/rule-graph.ts';

const namesXyflow = (spec: string) => spec.startsWith('@xyflow/');
const sources = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] });

/** Every load of `target` in `src/`, and how it is loaded. */
const loadersOf = (target: string) =>
    sources.flatMap((f) =>
        specifiersOf(f)
            .filter((spec) => resolveSpecifier(spec, f) === path.join(REPO_ROOT, target))
            .flatMap((spec) => loadsOf(fs.readFileSync(f, 'utf8'), spec).map((how) => `${repoRelative(f)}: ${how}`)),
    );

describe('GUARD: the flow view is the module\'s one door to React Flow', () => {
    it('no other file of the module imports React Flow, and the flow view does, with its stylesheet', () => {
        const files = sources.filter((f) => /\/pm\//.test(repoRelative(f)));
        expect(files.filter((f) => specifiersOf(f).some(namesXyflow)).map(repoRelative)).toEqual([FLOW]);
        expect(specifiersOf(path.join(REPO_ROOT, FLOW))).toEqual(expect.arrayContaining(['@xyflow/react', '@xyflow/react/dist/style.css']));
    });

    it('the flow view is loaded by its region alone, through next/dynamic', () => {
        expect(loadersOf(FLOW)).toEqual([`${LOADER}: dynamic`]);
    });

    it('the rule graph, and dagre with it, is imported by the flow view alone', () => {
        expect(loadersOf(GRAPH)).toEqual([`${FLOW}: other`]);
        expect(specifiersOf(path.join(REPO_ROOT, GRAPH))).toContain('@dagrejs/dagre');
    });

    it('the detector sees the stylesheet and a type or prose is no import', () => {
        const found = (source: string) => bundledSpecifiers(source, 'x.tsx').filter(namesXyflow);
        expect(found("import '@xyflow/react/dist/style.css';\nimport { ReactFlow } from '@xyflow/react';")).toHaveLength(2);
        expect(found("// import { ReactFlow } from '@xyflow/react';\nimport type { Edge } from '@xyflow/react';\nexport type E = Edge;")).toEqual([]);
    });
});
