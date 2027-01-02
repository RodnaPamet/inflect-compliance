/**
 * The exporter and the validator share no code, so a mistake in one is not a
 * mistake in both. The validator reads its own part of the folder and the
 * stored schema; the exporter takes `validateSaft` from it and nothing else.
 * One more validator, the one that holds НАП's and НОИ's employee files against
 * their schemas, takes the XML reader alone, and the SAF-T exporter does not
 * know it.
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { REPO_ROOT, repoRelativeFiles } from '../../../helpers/repo-files';

const SAFT = 'src/lib/erp/saft/';
const OWN = [`${SAFT}validator/`, `${SAFT}schema/`];
const ENTRY = [`${SAFT}validator`, `${SAFT}validator/index`];
/** The other validator, and the one thing it takes. */
const OTHER_VALIDATOR = 'src/lib/erp/official/xsd.ts';
const READER = `${SAFT}validator/xml`;
const isOwn = (file: string) => OWN.some((folder) => file.startsWith(folder));

type Import = { readonly target: string; readonly names: readonly string[] };

const inside = (file: string, specifier: string) =>
    specifier.startsWith('@/') ? `src/${specifier.slice(2)}`
        : specifier.startsWith('.') ? path.posix.normalize(`${path.posix.dirname(file)}/${specifier}`)
            : specifier;

/** Every module a file names, by `import`, `export from`, `import()` or `require`, and what it takes. */
function importsOf(file: string, source: string): Import[] {
    const found: Import[] = [];
    const add = (node: ts.Node | undefined, names: readonly string[]) => {
        if (node && ts.isStringLiteralLike(node)) found.push({ target: inside(file, node.text), names });
        else found.push({ target: 'a computed module', names });
    };
    const visit = (node: ts.Node): void => {
        if (ts.isImportDeclaration(node)) {
            const clause = node.importClause;
            const bound = clause?.namedBindings;
            const named = bound && ts.isNamedImports(bound) ? bound.elements.map((one) => (one.propertyName ?? one.name).text) : ['*'];
            add(node.moduleSpecifier, clause?.name ? [...named, 'default'] : named);
        } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
            const { exportClause } = node;
            add(node.moduleSpecifier, exportClause && ts.isNamedExports(exportClause) ? exportClause.elements.map((one) => (one.propertyName ?? one.name).text) : ['*']);
        } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText() === 'require')) {
            add(node.arguments[0], ['*']);
        }
        ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true));
    return found;
}

/** What the validator may not name, and what the exporter may not take. */
function shared(file: string, source: string): string[] {
    return importsOf(file, source).flatMap(({ target, names }) => {
        if (isOwn(file)) return target.startsWith('node:') || OWN.some((folder) => `${target}/`.startsWith(folder)) ? [] : [`${file} reads ${target}`];
        if (!OWN.some((folder) => `${target}/`.startsWith(folder))) return [];
        if (file === OTHER_VALIDATOR && target === READER && names.join() === 'readXml') return [];
        const taken = names.filter((name) => !['validateSaft', 'SaftVerdict', 'SaftFinding', 'SaftExpected'].includes(name));
        return ENTRY.includes(target) && taken.length === 0 ? [] : [`${file} takes ${names.join(', ')} from ${target}`];
    });
}

const files = repoRelativeFiles().filter((file) => file.startsWith('src/') && /\.tsx?$/.test(file));

it('neither side reads the other', () => {
    const own = files.filter(isOwn);
    expect(own.length).toBeGreaterThan(20);
    const near = files.filter((file) => isOwn(file) || /\bsaft\b/i.test(fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')));
    expect(near.filter((file) => file.startsWith(SAFT) && !isOwn(file)).length).toBeGreaterThan(0);
    expect(near.flatMap((file) => shared(file, fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')))).toEqual([]);
});

it.each([
    [`${SAFT}validator/rules.ts`, "import { SAFT_RULES } from '../rules';"],
    [`${SAFT}validator/rules.ts`, "import type { SaftFile } from '@/lib/erp/saft/contract';"],
    [`${SAFT}validator/rules.ts`, "export { cents } from '../../money';"],
    [`${SAFT}validator/rules.ts`, "const codes = require('../codes');"],
    [`${SAFT}schema/index.ts`, "const codes = await import('../codes');"],
    [`${SAFT}write-monthly.ts`, "import { cents } from './validator/amounts';"],
    [`${SAFT}write-monthly.ts`, "import { loadSchema, validateSaft } from './validator';"],
    [`${SAFT}write-monthly.ts`, "import { readXml } from './validator/xml';"],
    ['src/lib/erp/official/xml.ts', "import { readXml } from '@/lib/erp/saft/validator/xml';"],
    [OTHER_VALIDATOR, "import { readXml, LineIndex } from '@/lib/erp/saft/validator/xml';"],
    [OTHER_VALIDATOR, "import { validateSaft, loadSchema } from '@/lib/erp/saft/validator';"],
    [`${SAFT}write-monthly.ts`, "import * as all from '@/lib/erp/saft/validator';"],
    ['src/app-layer/usecases/erp/filings.ts', "import { publishedSchemaBytes } from '@/lib/erp/saft/schema';"],
])('%s may not hold %s', (file, line) => {
    expect(shared(file, line)).toHaveLength(1);
});

it('the exporter may take the verdict', () => {
    expect(shared(`${SAFT}write-monthly.ts`, "import { validateSaft, type SaftVerdict } from './validator';")).toEqual([]);
});

it('the exporter does not know the other validator, and that one reads nothing of the exporter', () => {
    const source = (file: string) => importsOf(file, fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')).map((one) => one.target);
    const exporter = files.filter((file) => file.startsWith(SAFT) && !isOwn(file));
    expect(exporter.flatMap(source).filter((target) => target.startsWith('src/lib/erp/official'))).toEqual([]);
    expect(source(OTHER_VALIDATOR)).toEqual([READER]);
});
