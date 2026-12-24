/**
 * No script treats a column and its own ciphertext as two columns.
 *
 * Some columns once came in pairs: `User.email` in plaintext beside
 * `User.emailEncrypted`. The plaintext half of three pairs is gone, and the
 * schema now maps the plain NAME onto the encrypted COLUMN:
 * `email String @map("emailEncrypted")`. A client without the encryption
 * extension reads ciphertext through `email`, and raw SQL finds no `email` at
 * all. A script that still copies one half into the other therefore encrypts
 * ciphertext, or fails, and a lookup hash made from it finds nobody.
 *
 * The pairs come from the schema, so mapping another column adds it here. The
 * scan reads code, not comments: an object that names the model and the
 * encrypted column, and SQL that names both. A script that has to rewrite
 * these columns takes their names from `PII_ENCRYPTED_COLUMNS`, as
 * `rotate-global-pii.ts` does.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import * as ts from 'typescript';

import { parseSchemaModels } from '../helpers/prisma-schema-models';
import { REPO_ROOT, repoRelativeFiles } from '../helpers/repo-files';

/** model → the encrypted columns that model shows under a plain field name. */
const MAPPED = new Map(
    parseSchemaModels()
        .map((m) => [m.name, m.fields.filter((f) => f.dbColumn === `${f.name}Encrypted`).map((f) => f.dbColumn)] as const)
        .filter(([, columns]) => columns.length > 0),
);

/** Every `Model.column` pair this source names together. */
function pairsNamedIn(source: string): string[] {
    const found = new Set<string>();
    const file = ts.createSourceFile('script.tsx', source, ts.ScriptTarget.Latest, true);

    const stringsUnder = (node: ts.Node): string[] => {
        const own = ts.isStringLiteralLike(node) ? [node.text] : [];
        ts.forEachChild(node, (child) => void own.push(...stringsUnder(child)));
        return own;
    };
    const record = (model: string, strings: string[]): void =>
        MAPPED.get(model)?.filter((c) => strings.includes(c)).forEach((c) => found.add(`${model}.${c}`));
    const visit = (node: ts.Node): void => {
        if (ts.isPropertyAssignment(node)) {
            // `{ User: ['emailEncrypted'] }`, and `{ model: 'User', … }`.
            if (!ts.isComputedPropertyName(node.name)) record(node.name.text, stringsUnder(node.initializer));
            if (ts.isStringLiteralLike(node.initializer)) record(node.initializer.text, stringsUnder(node.parent));
        }
        if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
            const sql = node.getText(file).replace(/\\"/g, '"');
            for (const [model, columns] of MAPPED) {
                if (!sql.includes(`"${model}"`)) continue;
                record(model, columns.filter((c) => sql.includes(`"${c}"`)));
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(file);
    return [...found].sort();
}

const scripts = repoRelativeFiles().filter((f) => /^scripts\/.*\.[cm]?[jt]sx?$/.test(f));

describe('a script does not pair a column with its own ciphertext', () => {
    it('reads the pairs from the schema and finds scripts to check', () => {
        expect([...MAPPED.keys()]).toEqual(expect.arrayContaining(['User', 'UserIdentityLink']));
        expect(scripts.length).toBeGreaterThan(50);
    });

    it('no script names both', () => {
        const hits = scripts.flatMap((file) =>
            pairsNamedIn(fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')).map((pair) => `${file}: ${pair}`),
        );
        expect(hits).toEqual([]);
    });
});

describe('what the scan sees', () => {
    it.each<[string, string, string[]]>([
        [
            'a flat manifest row',
            `const M = [{ model: 'User', plaintextColumn: 'email', encryptedColumn: 'emailEncrypted' }];`,
            ['User.emailEncrypted'],
        ],
        [
            'a nested manifest row',
            `const T = [{ model: 'User', fields: [{ plain: 'name', encrypted: 'nameEncrypted' }] }];`,
            ['User.nameEncrypted'],
        ],
        ['a map by model', `const C = { User: ['emailEncrypted'] };`, ['User.emailEncrypted']],
        [
            'raw SQL',
            'await db.$executeRawUnsafe(`UPDATE "User" SET "emailEncrypted" = $1 WHERE id = ${id}`);',
            ['User.emailEncrypted'],
        ],
        // VendorContact still has both halves, so the same names are fine there.
        [
            'a model that has both columns',
            `const M = [{ model: 'VendorContact', plaintextColumn: 'email', encryptedColumn: 'emailEncrypted' }];`,
            [],
        ],
        ['a comment', `// { model: 'User', encryptedColumn: 'emailEncrypted' }\nexport {};`, []],
        ['a read through the client', `await prisma.user.findMany({ select: { email: true } });`, []],
    ])('%s', (_label, source, expected) => {
        expect(pairsNamedIn(source)).toEqual(expected);
    });
});
