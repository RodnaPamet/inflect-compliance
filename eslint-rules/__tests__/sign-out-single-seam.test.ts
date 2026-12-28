/**
 * `local/sign-out-single-seam`: the rule, and that the repo's own config applies it
 * everywhere under `src/` but in the seam.
 */
import { execFileSync } from 'child_process';
import * as path from 'path';
import { RuleTester } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';

const rule = require('../rules/sign-out-single-seam');

const ROOT = path.resolve(__dirname, '../..');
const ruleTester = new RuleTester({ languageOptions: { parser: tsParser, ecmaVersion: 2022, sourceType: 'module' } });

describe('local/sign-out-single-seam', () => {
    ruleTester.run('sign-out-single-seam', rule, {
        valid: [
            { name: 'the hook', code: `import { useSignOut } from '@/lib/hooks/use-sign-out';` },
            { name: 'something else of the same module', code: `import { getSession, signIn } from 'next-auth/react';` },
            { name: 'a server page with the form that asks', code: `import { auth, signOut } from '@/auth';\nimport { SignOutForm } from '@/components/auth/SignOutForm';` },
            { name: 'a server page that only reads the session', code: `import { auth } from '@/auth';` },
            { name: 'a type', code: `import type { signOut } from 'next-auth/react';` },
        ],
        invalid: [
            { name: 'by name', code: `import { signOut } from 'next-auth/react';`, errors: [{ messageId: 'client' }] },
            { name: 'under another name', code: `import { signOut as leave } from 'next-auth/react';`, errors: [{ messageId: 'client' }] },
            { name: 'the whole module', code: `import * as client from 'next-auth/react';`, errors: [{ messageId: 'client' }] },
            { name: 'handed on', code: `export { signOut } from 'next-auth/react';`, errors: [{ messageId: 'client' }] },
            { name: 'loaded later', code: `const a = import('next-auth/react');\nconst b = require('next-auth/react');`, errors: [{ messageId: 'client' }, { messageId: 'client' }] },
            { name: 'a server page with a bare form', code: `import { auth, signOut } from '@/auth';`, errors: [{ messageId: 'server' }] },
        ],
    });

    it('is applied under src/, and not to the seam', () => {
        const sites = ['src/components/layout/planted-way-out.tsx', 'src/app/planted-way-out.tsx', 'src/lib/auth/planted-way-out.ts'];
        const seam = 'src/lib/hooks/use-sign-out.ts';
        const script = `
            const { ESLint } = require('eslint');
            (async () => {
                const eslint = new ESLint({
                    cwd: ${JSON.stringify(ROOT)},
                    ruleFilter: ({ ruleId }) => ruleId === 'local/sign-out-single-seam',
                    overrideConfig: { languageOptions: { parserOptions: { project: null } } },
                });
                const out = {};
                for (const filePath of ${JSON.stringify([...sites, seam])}) {
                    const [r] = await eslint.lintText("import { signOut } from 'next-auth/react';\\nexport const leave = signOut;\\n", { filePath });
                    out[filePath] = r.messages.map((m) => m.ruleId ?? m.message);
                }
                process.stdout.write(JSON.stringify(out));
            })().catch((e) => { console.error(e); process.exit(1); });
        `;
        const found = JSON.parse(execFileSync(process.execPath, ['-e', script], { cwd: ROOT, encoding: 'utf8' }));
        expect(found).toEqual({ ...Object.fromEntries(sites.map((site) => [site, ['local/sign-out-single-seam']])), [seam]: [] });
    }, 120_000);
});
