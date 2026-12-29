/**
 * THE TIMELINE WIDGET IS SVAR'S MIT CORE, AND ONLY THAT (Islestone module A15;
 * Islestone's guard `svar-core-only`, same licensor; its ADR 0010 §7 and owner
 * decision 182):
 *
 *   - every `@svar-ui/*` package in `package-lock.json` is on the pinned list
 *     below at its pinned version and declares MIT; `wx-react-gantt` (the old
 *     name, GPL-3.0) and any `*-pro` / `*-trial` SVAR name never appear, and
 *     `package.json` pins `@svar-ui/react-gantt` exactly;
 *   - `src/` and `packages/` import `@svar-ui/react-gantt` only from the one
 *     adapter file, and its two plain stylesheets only from the timeline's
 *     own, each into `layer(components)` (`all.css` and
 *     `@svar-ui/react-core`'s stylesheet carry `@font-face` rules naming
 *     `cdn.svar.dev`, so neither is allowed; an unlayered import would beat
 *     every utility of the product);
 *   - every theme element the adapter renders passes `fonts={false}`, and the
 *     widget element is given only the props on a closed allowlist (none of
 *     the PRO options its types still declare);
 *   - in the module's own files the word "Gantt" names nothing but the
 *     widget's export in that import, and no copy under `modules.pm` says it
 *     (the platform's own deadline charts keep their name);
 *   - the view that offers the timeline loads it, and the timeline loads the
 *     adapter, only through `import()`: no other page's bundle carries either.
 *
 * Moving to another version is a reviewed change to `PINNED`, after the
 * licence of every package is read again. The population comes from git; the
 * detectors prove themselves against a planted tree.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import ts from 'typescript';

import { listGitFiles, REPO_ROOT } from '../helpers/repo-files';

const ADAPTER = 'src/components/pm/work-items/timeline/svar-adapter.tsx';
const THEME_CSS = 'src/components/pm/work-items/timeline/timeline.css';

/** The module's own files, by where they sit. */
const PM_FILE = /(?:^|\/)pm\//;

/** The one direct SVAR dependency, pinned exactly at the version whose licence was read. */
const WIDGET_VERSION = '2.8.6';

/** Every SVAR package the lockfile may hold, at the version whose licence was read (MIT, 2026-11-21; read again 2026-12-22, 2026-12-24, and 2026-12-29 at react-gantt 2.8.6). */
const PINNED = [
    '@svar-ui/comments-locales@2.6.3',
    '@svar-ui/core-locales@2.6.3',
    '@svar-ui/editor-locales@2.7.2',
    '@svar-ui/filter-locales@2.6.3',
    '@svar-ui/filter-store@2.6.3',
    '@svar-ui/gantt-data-provider@2.8.5',
    '@svar-ui/gantt-locales@2.8.5',
    '@svar-ui/gantt-store@2.8.5',
    '@svar-ui/grid-data-provider@2.7.8',
    '@svar-ui/grid-locales@2.7.8',
    '@svar-ui/grid-store@2.7.8',
    '@svar-ui/lib-data-provider@1.7.4',
    '@svar-ui/lib-dom@0.12.2',
    '@svar-ui/lib-dom@0.14.2',
    '@svar-ui/lib-react@1.3.1',
    '@svar-ui/lib-state@1.10.1',
    '@svar-ui/react-comments@2.6.4',
    '@svar-ui/react-core@2.6.4',
    '@svar-ui/react-editor@2.7.4',
    '@svar-ui/react-filter@2.6.4',
    '@svar-ui/react-gantt@2.8.6',
    '@svar-ui/react-grid@2.7.10',
    '@svar-ui/react-menu@2.6.4',
    '@svar-ui/react-tasklist@2.6.4',
    '@svar-ui/react-toolbar@2.6.4',
    '@svar-ui/tasklist-locales@2.6.3',
];

/** What `src/` may import from SVAR, and only in the adapter. */
const ALLOWED_SPECIFIERS = ['@svar-ui/react-gantt'];

/** What the timeline's stylesheet may `@import` from SVAR, and no other stylesheet. */
const ALLOWED_CSS_IMPORTS = ["'@svar-ui/react-gantt/style.css' layer(components)", "'@svar-ui/react-grid/style.css' layer(components)"];

/** The props the widget element may take: display and input only, none of PRO's. */
const ALLOWED_WIDGET_PROPS = [
    'tasks',
    'links',
    'scales',
    'start',
    'end',
    'cellWidth',
    'cellHeight',
    'scaleHeight',
    'lengthUnit',
    'durationUnit',
    'inclusiveEnd',
    'autoScale',
    'zoom',
    'readonly',
    'columns',
    'gridWidth',
    'displayMode', // which panels show (list, bars or both): the core's own option, one of its `Config` display fields
    'cellBorders',
    'highlightTime',
    'taskTemplate',
    'init',
    'ref',
    'key',
];

/** The widget's themes: each must be given `fonts={false}`. */
const THEMES = ['Willow', 'WillowDark', 'Material'];

// ─── Detectors ────────────────────────────────────────────────────────────

/** Lockfile entries for SVAR packages, and their problems. */
function lockfileProblems(root: string): string[] {
    const problems: string[] = [];
    const lockPath = path.join(root, 'package-lock.json');
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as { packages: Record<string, { version?: string; license?: string }> };
    const pinned = new Set(PINNED);
    for (const [key, entry] of Object.entries(lock.packages)) {
        const name = key.replace(/^.*node_modules\//, '');
        if (name === 'wx-react-gantt' || /^wx-.*gantt/.test(name)) problems.push(`${name}: the GPL-3.0 predecessor`);
        if (!name.startsWith('@svar-ui/')) continue;
        if (/(?:-pro|-trial)(?:$|-)|\bpro\b/.test(name.slice('@svar-ui/'.length))) problems.push(`${name}: a PRO or trial package`);
        if (!pinned.has(`${name}@${entry.version}`)) problems.push(`${name}@${entry.version}: not on the pinned list`);
        if (entry.license !== 'MIT') problems.push(`${name}@${entry.version}: declares ${entry.license ?? 'no licence'}`);
    }
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    for (const name of Object.keys(deps)) {
        if (name.startsWith('@svar-ui/') && name !== '@svar-ui/react-gantt') problems.push(`package.json: ${name} (only @svar-ui/react-gantt is a direct dependency)`);
        if (name === 'wx-react-gantt') problems.push('package.json: wx-react-gantt');
    }
    if (deps['@svar-ui/react-gantt'] !== WIDGET_VERSION) problems.push(`package.json: @svar-ui/react-gantt is ${deps['@svar-ui/react-gantt'] ?? 'missing'}, not exactly ${WIDGET_VERSION}`);
    return problems;
}

function moduleSpecifiers(sf: ts.SourceFile): Array<{ spec: string; node: ts.Node }> {
    const out: Array<{ spec: string; node: ts.Node }> = [];
    const visit = (node: ts.Node) => {
        if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
            out.push({ spec: node.moduleSpecifier.text, node });
        } else if (ts.isCallExpression(node) && node.arguments.length > 0 && ts.isStringLiteralLike(node.arguments[0]!)) {
            const callee = node.expression;
            if (callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === 'require')) {
                out.push({ spec: (node.arguments[0] as ts.StringLiteralLike).text, node });
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return out;
}

const isScript = (rel: string) => /\.(?:tsx?|jsx?|mjs|cjs)$/.test(rel);

/** `src/` imports of SVAR outside the adapter or outside the allowlist; CSS `@import`s of it but the timeline's two, in its layer. */
function importProblems(root: string, files: readonly string[]): string[] {
    const problems: string[] = [];
    for (const rel of files) {
        const text = fs.readFileSync(path.join(root, rel), 'utf8');
        if (rel.endsWith('.css')) {
            for (const [, params] of text.matchAll(/@import\s+([^;]*@svar-ui[^;]*);/g)) {
                if (rel !== THEME_CSS) problems.push(`${rel}: a CSS @import of @svar-ui (only ${THEME_CSS} may)`);
                else if (!ALLOWED_CSS_IMPORTS.includes(params!.trim())) problems.push(`${rel}: @import ${params!.trim()} (not on the allowlist)`);
            }
            continue;
        }
        if (!isScript(rel) || !/@svar-ui\/|wx-react-gantt/.test(text)) continue;
        const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, rel.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
        for (const { spec } of moduleSpecifiers(sf)) {
            if (!spec.startsWith('@svar-ui/') && spec !== 'wx-react-gantt') continue;
            if (rel !== ADAPTER) problems.push(`${rel}: imports ${spec} (only ${ADAPTER} may)`);
            else if (!ALLOWED_SPECIFIERS.includes(spec)) problems.push(`${rel}: imports ${spec} (not on the allowlist)`);
        }
    }
    return problems;
}

/** The adapter's widget element props and theme `fonts`. */
function adapterProblems(root: string): string[] {
    const file = path.join(root, ADAPTER);
    if (!fs.existsSync(file)) return [`${ADAPTER}: missing`];
    const sf = ts.createSourceFile(ADAPTER, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const problems: string[] = [];
    const widgetNames = new Set<string>();
    const themeNames = new Set<string>();
    for (const stmt of sf.statements) {
        if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier) || stmt.moduleSpecifier.text !== '@svar-ui/react-gantt') continue;
        const bindings = stmt.importClause?.namedBindings;
        if (bindings && ts.isNamespaceImport(bindings)) problems.push(`${ADAPTER}: a namespace import hides which parts are used`);
        if (bindings && ts.isNamedImports(bindings)) {
            for (const el of bindings.elements) {
                const imported = (el.propertyName ?? el.name).text;
                if (imported === 'Gantt') widgetNames.add(el.name.text);
                else if (THEMES.includes(imported)) themeNames.add(el.name.text);
                else if (!el.isTypeOnly && !stmt.importClause?.isTypeOnly && /^[A-Z]/.test(imported) && !/^I[A-Z]/.test(imported)) {
                    problems.push(`${ADAPTER}: imports the component ${imported} (the timeline renders no toolbar, editor, menu or PRO view)`);
                }
            }
        }
    }
    if (widgetNames.size === 0) problems.push(`${ADAPTER}: does not render the widget`);
    let widgetElements = 0;
    let themeElements = 0;
    const visit = (node: ts.Node) => {
        if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
            const tag = node.tagName.getText(sf);
            const attrs = node.attributes.properties;
            if (widgetNames.has(tag)) {
                widgetElements++;
                for (const a of attrs) {
                    if (ts.isJsxSpreadAttribute(a)) problems.push(`${ADAPTER}: a spread on the widget hides its props`);
                    else if (!ALLOWED_WIDGET_PROPS.includes(a.name.getText(sf))) problems.push(`${ADAPTER}: the widget is given ${a.name.getText(sf)} (not on the allowlist)`);
                }
            }
            if (themeNames.has(tag)) {
                themeElements++;
                const fonts = attrs.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText(sf) === 'fonts');
                const value = fonts?.initializer && ts.isJsxExpression(fonts.initializer) ? fonts.initializer.expression : undefined;
                if (!value || value.kind !== ts.SyntaxKind.FalseKeyword) problems.push(`${ADAPTER}: <${tag}> without fonts={false} (it would load cdn.svar.dev)`);
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    if (widgetElements === 0) problems.push(`${ADAPTER}: renders no widget element`);
    if (themeElements === 0) problems.push(`${ADAPTER}: renders no theme (its fonts must be switched off explicitly)`);
    return problems;
}

/** "Gantt" names nothing in the module's files but the import of the widget; none of its copy says it. */
function vocabularyProblems(root: string, files: readonly string[]): string[] {
    const problems: string[] = [];
    for (const rel of files.filter((r) => PM_FILE.test(r) && isScript(r))) {
        const text = fs.readFileSync(path.join(root, rel), 'utf8');
        if (!/Gantt/.test(text)) continue;
        const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, rel.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
        const visit = (node: ts.Node) => {
            if (ts.isIdentifier(node) && /Gantt/.test(node.text)) {
                const inWidgetImport = rel === ADAPTER && ts.isImportSpecifier(node.parent) && node.parent.propertyName === node && node.text === 'Gantt';
                if (!inWidgetImport) problems.push(`${rel}: the identifier ${node.text}`);
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }
    for (const locale of ['en', 'bg']) {
        const file = path.join(root, `messages/${locale}.json`);
        if (!fs.existsSync(file)) continue;
        const pm = (JSON.parse(fs.readFileSync(file, 'utf8')) as { modules?: { pm?: unknown } }).modules?.pm;
        if (/gantt|гант(?![а-я])/i.test(JSON.stringify(pm ?? {}))) problems.push(`messages/${locale}.json: modules.pm says "Gantt"`);
    }
    return problems;
}

/** Static imports of the timeline from outside its folder, or of the adapter from inside it: each would join its importer's bundle. */
function eagerImports(root: string, files: readonly string[]): string[] {
    const FOLDER = path.posix.dirname(ADAPTER);
    const LIGHT = ['timeline-settings', 'timeline-model'];
    const problems: string[] = [];
    for (const rel of files.filter(isScript)) {
        const text = fs.readFileSync(path.join(root, rel), 'utf8');
        if (!/timeline\/|svar-adapter/.test(text)) continue;
        const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, rel.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
        for (const stmt of sf.statements) {
            if (!ts.isImportDeclaration(stmt) || stmt.importClause?.isTypeOnly || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
            const spec = stmt.moduleSpecifier.text;
            const target = spec.startsWith('.') ? path.posix.join(path.posix.dirname(rel), spec) : spec.replace(/^@\//, 'src/');
            if (path.posix.dirname(target) !== FOLDER) continue;
            const name = path.posix.basename(target);
            const inside = path.posix.dirname(rel) === FOLDER;
            if (name === 'svar-adapter' || (!inside && !LIGHT.includes(name))) problems.push(`${rel}: imports ${name} statically`);
        }
    }
    return problems;
}

/** What a file of the repository loads through `import()`. */
function lazyImports(rel: string): string[] {
    const sf = ts.createSourceFile(rel, fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    return moduleSpecifiers(sf)
        .filter(({ node }) => ts.isCallExpression(node))
        .map(({ spec }) => spec);
}

// ─── The repository ───────────────────────────────────────────────────────

describe('the timeline widget is the MIT core only (decision 182)', () => {
    const files = listGitFiles(REPO_ROOT).filter((r) => /^(?:src|packages)\//.test(r) && fs.existsSync(path.join(REPO_ROOT, r)));

    it('the lockfile holds only the pinned, MIT SVAR packages, and no GPL or PRO name', () => {
        expect(lockfileProblems(REPO_ROOT)).toEqual([]);
    });

    it('the lockfile does hold the widget (the population is real)', () => {
        const lock = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package-lock.json'), 'utf8')) as { packages: Record<string, unknown> };
        expect(Object.keys(lock.packages)).toContain('node_modules/@svar-ui/react-gantt');
    });

    it('src/ imports SVAR only from the adapter, and its two plain stylesheets only from the timeline’s, layered', () => {
        expect(importProblems(REPO_ROOT, files)).toEqual([]);
        // The detector reads the two imports it is allowing.
        const css = fs.readFileSync(path.join(REPO_ROOT, THEME_CSS), 'utf8');
        expect(ALLOWED_CSS_IMPORTS.filter((allowed) => !css.includes(`@import ${allowed};`))).toEqual([]);
    });

    it('the adapter gives its theme fonts={false} and the widget only allowlisted props', () => {
        expect(adapterProblems(REPO_ROOT)).toEqual([]);
    });

    it('in the module "Gantt" names nothing but the widget in its import, and none of its copy says it', () => {
        expect(files.filter((f) => PM_FILE.test(f)).length).toBeGreaterThan(100);
        expect(vocabularyProblems(REPO_ROOT, files)).toEqual([]);
    });

    it('no page loads the timeline or the widget with its own code: both arrive through import()', () => {
        expect(eagerImports(REPO_ROOT, files)).toEqual([]);
        // The detector sees the lazy seams it is protecting.
        expect(lazyImports('src/components/pm/work-items/WorkItemsView.tsx')).toContain('./timeline/TimelineView');
        expect(lazyImports('src/components/pm/work-items/timeline/TimelineChart.tsx')).toContain('./svar-adapter');
        expect(lazyImports('src/components/pm/work-items/calendar/CalendarMove.tsx')).toContain('../timeline/ChangeDatesFromProject');
    });
});

// ─── The detectors, against a planted repository ──────────────────────────

describe('the detectors, against a planted tree', () => {
    let root: string;
    const files: string[] = [];

    const write = (rel: string, text: string) => {
        fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        fs.writeFileSync(path.join(root, rel), text);
        if (rel.startsWith('src/')) files.push(rel);
    };

    beforeAll(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-svar-core-'));
        write(
            'package-lock.json',
            JSON.stringify({
                packages: {
                    '': {},
                    'node_modules/@svar-ui/react-gantt': { version: WIDGET_VERSION, license: 'MIT' },
                    'node_modules/@svar-ui/gantt-store': { version: '2.9.0', license: 'MIT' },
                    'node_modules/@svar-ui/react-gantt-pro': { version: WIDGET_VERSION, license: 'SEE LICENSE' },
                    'node_modules/wx-react-gantt': { version: '1.3.1', license: 'GPL-3.0' },
                },
            }),
        );
        write('package.json', JSON.stringify({ dependencies: { '@svar-ui/react-gantt': `^${WIDGET_VERSION}`, '@svar-ui/react-core': '2.6.4' } }));
        write(ADAPTER, [
            "import '@svar-ui/react-gantt/all.css';",
            "import { Gantt, Willow, Toolbar } from '@svar-ui/react-gantt';",
            'export default function A() {',
            '    return <Willow><Gantt tasks={[]} criticalPath={{ type: "strict" }} {...rest} /></Willow>;',
            '}',
        ].join('\n'));
        write('src/components/pm/other.tsx', "import { Grid } from '@svar-ui/react-grid';\nimport { TimelineView } from './work-items/timeline/TimelineView';\nimport { DEFAULTS } from './work-items/timeline/timeline-settings';\nexport const GanttLike = [Grid, TimelineView, DEFAULTS];\n");
        write('src/components/theme.css', "@import '@svar-ui/react-core/all.css';\n");
        write(THEME_CSS, "@import '@svar-ui/react-gantt/style.css' layer(components);\n@import '@svar-ui/react-grid/style.css';\n@import '@svar-ui/react-gantt/all.css' layer(components);\n");
        write('messages/en.json', JSON.stringify({ calendar: { a: 'Gantt timeline' }, modules: { pm: { a: 'Open the Gantt chart' } } }));
    });

    afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

    it('flags an unpinned version, a PRO name, a non-MIT licence, the GPL predecessor and a loose pin', () => {
        const problems = lockfileProblems(root);
        expect(problems).toEqual(
            expect.arrayContaining([
                '@svar-ui/gantt-store@2.9.0: not on the pinned list',
                '@svar-ui/react-gantt-pro: a PRO or trial package',
                `@svar-ui/react-gantt-pro@${WIDGET_VERSION}: declares SEE LICENSE`,
                'wx-react-gantt: the GPL-3.0 predecessor',
                'package.json: @svar-ui/react-core (only @svar-ui/react-gantt is a direct dependency)',
                `package.json: @svar-ui/react-gantt is ^${WIDGET_VERSION}, not exactly ${WIDGET_VERSION}`,
            ]),
        );
        expect(problems.some((p) => p.startsWith(`@svar-ui/react-gantt@${WIDGET_VERSION}`))).toBe(false);
    });

    it('flags an import outside the adapter, a stylesheet off the allowlist, and a CSS @import elsewhere, unlayered or off the allowlist', () => {
        const problems = importProblems(root, files);
        expect(problems.filter((p) => p.startsWith(THEME_CSS))).toHaveLength(2);
        expect(problems).toEqual(
            expect.arrayContaining([
                `${ADAPTER}: imports @svar-ui/react-gantt/all.css (not on the allowlist)`,
                'src/components/pm/other.tsx: imports @svar-ui/react-grid (only src/components/pm/work-items/timeline/svar-adapter.tsx may)',
                `src/components/theme.css: a CSS @import of @svar-ui (only ${THEME_CSS} may)`,
                `${THEME_CSS}: @import '@svar-ui/react-grid/style.css' (not on the allowlist)`,
                `${THEME_CSS}: @import '@svar-ui/react-gantt/all.css' layer(components) (not on the allowlist)`,
            ]),
        );
    });

    it('flags a theme without fonts={false}, a PRO prop, a spread and an extra component', () => {
        expect(adapterProblems(root)).toEqual(
            expect.arrayContaining([
                `${ADAPTER}: <Willow> without fonts={false} (it would load cdn.svar.dev)`,
                `${ADAPTER}: the widget is given criticalPath (not on the allowlist)`,
                `${ADAPTER}: a spread on the widget hides its props`,
                `${ADAPTER}: imports the component Toolbar (the timeline renders no toolbar, editor, menu or PRO view)`,
            ]),
        );
    });

    it('flags "Gantt" outside the import and in copy', () => {
        const problems = vocabularyProblems(root, files);
        expect(problems).toEqual(expect.arrayContaining(['src/components/pm/other.tsx: the identifier GanttLike', `${ADAPTER}: the identifier Gantt`, 'messages/en.json: modules.pm says "Gantt"']));
    });

    it('flags a static import of the timeline from another file, and lets its settings through', () => {
        expect(eagerImports(root, files)).toEqual(['src/components/pm/other.tsx: imports TimelineView statically']);
    });
});
