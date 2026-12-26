/**
 * A stored object is read from the store its record names.
 *
 * `getStorageProvider()` is the store NEW files go to. Reading an existing file
 * through it works until `STORAGE_PROVIDER` changes, and then every file
 * written before the change is gone from the page that asks for it. So a read
 * (`readStream`, `createSignedDownloadUrl`) outside `src/lib/storage/` must be
 * made on the answer of a call that was TOLD which store: `getProviderByName(
 * record.storageProvider)`, the PM module's `providerOf(row.provider)`. An
 * object of which only the key was kept goes through `findObjectByKey`.
 *
 * The rule is positive: the store's name must be a read of a record's
 * `storageProvider` or `provider`. So an alias, a renamed import, a
 * destructured method, a store handed in as a parameter, a store named by a
 * literal, and the current store under any name fail as the plain call does.
 */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import ts from 'typescript';

import { REPO_ROOT, repoRelativeFiles } from '../helpers/repo-files';

const READS = new Set(['readStream', 'createSignedDownloadUrl']);

/** The columns that say which store holds a row's bytes. */
const STORE_FIELDS = new Set(['storageProvider', 'provider']);

type Bindings = Map<string, Array<ts.Expression | null>>;

const unwrap = (e: ts.Expression): ts.Expression =>
    ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAwaitExpression(e) || ts.isAsExpression(e) ? unwrap(e.expression) : e;

/** Every value a name is given in the file passes `test`; a parameter or a pattern gives none. */
const everyBinding = (id: ts.Identifier, bound: Bindings, test: (e: ts.Expression) => boolean): boolean => {
    const to = bound.get(id.text) ?? [];
    return to.length > 0 && to.every((e) => e !== null && test(e));
};

/** A record's store field, or a constant of it; beside it only a literal: `|| 'local'`, `=== 's3' ? 's3' : 'local'`. */
function isARecordsStore(e: ts.Expression, bound: Bindings): boolean {
    const value = unwrap(e);
    if (ts.isIdentifier(value)) return everyBinding(value, bound, (to) => isARecordsStore(to, bound));
    if (ts.isPropertyAccessExpression(value)) return STORE_FIELDS.has(value.name.text);
    if (ts.isBinaryExpression(value)) return isARecordsStore(value.left, bound) && ts.isStringLiteral(value.right);
    return ts.isConditionalExpression(value) && ts.isBinaryExpression(value.condition) && isARecordsStore(value.condition, bound)
        && ts.isStringLiteral(value.whenTrue) && ts.isStringLiteral(value.whenFalse);
}

/** The answer of a call told a record's store. */
function namesAStore(e: ts.Expression, bound: Bindings): boolean {
    const call = unwrap(e);
    return ts.isCallExpression(call) && call.arguments.length > 0 && isARecordsStore(call.arguments[0], bound);
}

function readsOfAnUnnamedStore(name: string, source: string): { reads: number; offenders: string[] } {
    const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, name.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    // Every place each name is bound: `null` for a parameter or a pattern, which name no store.
    const bound: Bindings = new Map();
    const bind = (id: string, to: ts.Expression | null) => bound.set(id, [...(bound.get(id) ?? []), to]);
    const reads: Array<{ at: ts.Node; on: ts.Expression }> = [];
    const visit = (n: ts.Node): void => {
        if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)) bind(n.name.text, n.initializer ?? null);
        if ((ts.isParameter(n) || ts.isBindingElement(n)) && ts.isIdentifier(n.name)) bind(n.name.text, null);
        if (ts.isPropertyAccessExpression(n) && READS.has(n.name.text)) reads.push({ at: n, on: n.expression });
        if (ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression) && READS.has(n.argumentExpression.text)) reads.push({ at: n, on: n.expression });
        if (ts.isVariableDeclaration(n) && ts.isObjectBindingPattern(n.name) && n.initializer
            && n.name.elements.some((e) => READS.has((e.propertyName ?? e.name).getText(file)))) reads.push({ at: n, on: n.initializer });
        ts.forEachChild(n, visit);
    };
    visit(file);
    const offenders = reads.filter(({ on }) => {
        const target = unwrap(on);
        return ts.isIdentifier(target) ? !everyBinding(target, bound, (to) => namesAStore(to, bound)) : !namesAStore(target, bound);
    }).map(({ at }) => `${name}:${file.getLineAndCharacterOfPosition(at.getStart(file)).line + 1}`);
    return { reads: reads.length, offenders };
}

describe('stored objects are read from the store that holds them', () => {
    /** Programs about one store rather than a stored file: they serve nobody, and name the store on purpose. */
    const ABOUT_A_STORE = new Set([
        'scripts/file-store-probe.ts', // reads back the objects it wrote itself
        'scripts/files-to-bucket.ts', // compares the disk's copy of a file with the bucket's
    ]);
    const population = repoRelativeFiles().filter((f) => /^(src|scripts)\/.*\.tsx?$/.test(f) && !f.startsWith('src/lib/storage/') && !ABOUT_A_STORE.has(f));

    it('no read asks a store its caller did not name', () => {
        const offenders: string[] = [];
        let reads = 0;
        for (const rel of population) {
            const source = readFileSync(path.join(REPO_ROOT, rel), 'utf-8');
            if (![...READS].some((r) => source.includes(r))) continue;
            const found = readsOfAnUnnamedStore(rel, source);
            reads += found.reads;
            offenders.push(...found.offenders);
        }
        expect(offenders).toEqual([]);
        // The scan still sees the readers it is about.
        expect(reads).toBeGreaterThanOrEqual(15);
    });

    it.each([
        ['the plain call', 'getStorageProvider().readStream(k)'],
        ['a constant', 'const storage = getStorageProvider(); storage.readStream(k)'],
        ['a signed address', 'const storage = getStorageProvider(); await storage.createSignedDownloadUrl(k)'],
        ['a renamed import', "import { getStorageProvider as current } from '@/lib/storage'; current().readStream(k)"],
        ['a destructured method', 'const { readStream } = getStorageProvider(); readStream(k)'],
        ['a computed name', "getStorageProvider()['readStream'](k)"],
        ['a store handed in', 'function read(storage: StorageProvider) { return storage.readStream(k); }'],
        ['the current store under its name', 'getProviderByName(getStorageProvider().name).readStream(k)'],
        ['the setting', 'const s = getProviderByName(env.STORAGE_PROVIDER); s.readStream(k)'],
        ['the current store, as the PM module names it', 'providerOf(configuredFileStore()).readStream(k)'],
        ['the current store\u2019s name in a constant', 'const n = getStorageProvider().name; getProviderByName(n).readStream(k)'],
        ['a store named by a literal', "getProviderByName('s3').readStream(k)"],
        ['a name handed in', 'function read(name: T) { return getProviderByName(name).readStream(k); }'],
        ['the record\u2019s store, or else the current one', 'getProviderByName(file.storageProvider || getStorageProvider().name).readStream(k)'],
    ])('refuses %s', (_label, source) => {
        expect(readsOfAnUnnamedStore('x.ts', source).offenders).toEqual(['x.ts:1']);
    });

    it.each([
        ['the record\u2019s store', 'getProviderByName(file.storageProvider as T).readStream(k)'],
        ['its name in a constant, with a default', "const n = (file.storageProvider || 'local') as T; getProviderByName(n).readStream(k)"],
        ['one of the two by the record', "const n = file.storageProvider === 's3' ? 's3' : 'local'; getProviderByName(n).readStream(k)"],
        ['a constant of it', 'const provider = providerOf(row.provider); provider.readStream(k, { start: 1 })'],
        ['a function that is not a store\u2019s', 'async function readStream(b: Body) { return b; } readStream(body)'],
    ])('admits %s', (_label, source) => {
        expect(readsOfAnUnnamedStore('x.ts', source).offenders).toEqual([]);
    });
});
