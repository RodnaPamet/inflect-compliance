/**
 * THE MODULE'S CANVAS SCHEMA HOLDS NO TLDRAW, AND NO SERVER PROCESS BUNDLES IT
 * (Islestone module A29a; Islestone's guard `canvas-editor-single-seam`, same
 * licensor; its sub-phases 4.2a and 4.2b).
 *
 *   1. No file of the module (a path with a `pm` folder in `src/`) imports
 *      `tldraw`, `@tldraw/*` or its stylesheet. The canvas's schema, its
 *      projection and the Yjs binding are shared with the collaboration server
 *      and name tldraw's records by their shape alone.
 *   2. Nothing the collaboration server, the worker or the scheduler bundles
 *      reaches tldraw: the walk follows every bundled edge from their entry
 *      points, dynamic imports and client modules included.
 *
 * The browser half of the canvas adds its one editor file here as the only door
 * to tldraw, loaded through `next/dynamic`.
 */
import path from 'node:path';

import { bundledSpecifiers, reachFrom, specifiersOf } from '../helpers/client-import-graph';
import { REPO_ROOT, repoFiles, repoRelative } from '../helpers/repo-files';

const SERVER_ENTRIES = ['scripts/collab.ts', 'scripts/worker.ts', 'scripts/scheduler.ts', 'scripts/worker-healthcheck.ts'];

const namesTldraw = (spec: string) => spec === 'tldraw' || spec.startsWith('tldraw/') || spec.startsWith('@tldraw/');

describe('GUARD: tldraw stays out of the module\'s shared canvas code and of every server process', () => {
    it('no file of the module imports tldraw', () => {
        const files = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] }).filter((f) => /\/pm\//.test(repoRelative(f)));
        // The population is real, and holds the canvas's own files.
        expect(files.map(repoRelative)).toEqual(expect.arrayContaining(['src/lib/pm/canvas/schema.ts', 'src/lib/pm/canvas/yjs-binding.ts']));
        expect(files.filter((f) => specifiersOf(f).some(namesTldraw)).map(repoRelative)).toEqual([]);
    });

    it('nothing a server process bundles reaches tldraw', () => {
        const { reached, unresolved, via } = reachFrom(SERVER_ENTRIES.map((f) => path.join(REPO_ROOT, f)));
        expect([...reached.keys()].map(repoRelative)).toEqual(expect.arrayContaining(['src/lib/pm/collab/server.ts', 'src/app-layer/usecases/pm/canvas-content-store.ts']));
        expect(unresolved.filter(({ spec }) => namesTldraw(spec)).map(({ module, spec }) => `${via(module)} imports ${spec}`)).toEqual([]);
    });

    it('the detector sees every form of import and no type or prose', () => {
        const found = (source: string) => bundledSpecifiers(source, 'x.tsx').filter(namesTldraw);
        expect(found("import { Tldraw } from 'tldraw';\nimport 'tldraw/tldraw.css';\nconst s = import('@tldraw/store');")).toEqual(
            expect.arrayContaining(['tldraw', 'tldraw/tldraw.css', '@tldraw/store']),
        );
        expect(found("// import { Tldraw } from 'tldraw';\nimport type { Editor } from 'tldraw';\nexport type E = Editor;")).toEqual([]);
    });
});
