/**
 * Finds public-key cryptography in a source file (#6087, post-quantum step 2).
 *
 * The population the cryptography inventory (`docs/cryptography-inventory.md`)
 * must classify, found from the TypeScript AST rather than by regex, so a
 * comment that names `crypto.sign` is not a use and an aliased import is.
 * It reads TypeScript sources and compiled CommonJS alike (`const crypto_1 =
 * require("crypto")` then `(0, crypto_1.verify)(…)`), because the scanent
 * contract package does its signature checks in compiled code.
 *
 * What counts as a use:
 *
 *   - a public-key function of `node:crypto` (`PUBLIC_KEY_FUNCTIONS`), named
 *     in an import (aliased or not) or read off a binding of the module
 *     (`import * as crypto`, `import crypto from`, `require('crypto')`) or off
 *     an identifier called `crypto`;
 *   - any `subtle.<op>` but `digest` (Web Crypto's public-key and key-import
 *     entry points);
 *   - an import of a library whose purpose is signatures or tokens
 *     (`PUBLIC_KEY_LIBRARIES`);
 *   - a string literal that names an algorithm (`ALGORITHM_NAME`), when
 *     `literals` is on. The compiled package is scanned without it: its
 *     schemas name `ed25519` in every contract that only hands the check on.
 *
 * Symmetric cryptography and hashes (`createHash`, `createHmac`,
 * `createCipheriv`, `hkdf`, `subtle.digest`) are deliberately not uses: they
 * need no change (docs/post-quantum-cryptography-design.md, "Rules").
 */
import * as ts from 'typescript';

export const PUBLIC_KEY_FUNCTIONS: ReadonlySet<string> = new Set([
    'sign',
    'verify',
    'createSign',
    'createVerify',
    'createPrivateKey',
    'createPublicKey',
    'generateKeyPair',
    'generateKeyPairSync',
    'publicEncrypt',
    'privateDecrypt',
    'privateEncrypt',
    'publicDecrypt',
    'createECDH',
    'createDiffieHellman',
    'getDiffieHellman',
    'diffieHellman',
    'encapsulate',
    'decapsulate',
    'X509Certificate',
]);

const CRYPTO_MODULES: ReadonlySet<string> = new Set(['crypto', 'node:crypto']);

/** Module specifiers, or prefixes ending in `/`, of signature and token libraries. */
export const PUBLIC_KEY_LIBRARIES: readonly string[] = [
    'jose',
    'jsonwebtoken',
    '@node-saml/node-saml',
    'node-forge',
    '@noble/',
    'tweetnacl',
    'openpgp',
    'jsrsasign',
];

/** Literals naming a signature, key-agreement or token algorithm. */
export const ALGORITHM_NAME =
    /^(?:(?:RS|PS|ES|HS)(?:256|384|512)|EdDSA|RSA-SHA(?:1|224|256|384|512)|(?:ed|x)(?:25519|448)|(?:ml-dsa|ml-kem|slh-dsa)(?:-[0-9a-z]+)*)$/i;

export interface PublicKeyUse {
    kind: 'crypto-function' | 'web-crypto' | 'library-import' | 'algorithm-literal';
    /** The function, operation, module or literal. */
    name: string;
    line: number;
}

function isLibrary(specifier: string): boolean {
    return PUBLIC_KEY_LIBRARIES.some((lib) => (lib.endsWith('/') ? specifier.startsWith(lib) : specifier === lib));
}

function requiredModule(node: ts.Expression): string | null {
    if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'require' &&
        node.arguments.length === 1 &&
        ts.isStringLiteralLike(node.arguments[0])
    ) {
        return node.arguments[0].text;
    }
    return null;
}

export function findPublicKeyUses(
    fileName: string,
    source: string,
    opts: { literals: boolean } = { literals: true },
): PublicKeyUse[] {
    const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
    const uses: PublicKeyUse[] = [];
    // Bindings of the crypto module itself: `import * as c`, `import c from`,
    // `const c = require('crypto')`. The identifier `crypto` always counts.
    const moduleBindings = new Set<string>(['crypto']);
    const line = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
    const add = (kind: PublicKeyUse['kind'], name: string, n: ts.Node) => uses.push({ kind, name, line: line(n) });

    function visit(node: ts.Node): void {
        if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
            const spec = node.moduleSpecifier.text;
            const clause = node.importClause;
            if (isLibrary(spec) && !clause?.isTypeOnly) add('library-import', spec, node);
            if (CRYPTO_MODULES.has(spec) && clause) {
                if (clause.name) moduleBindings.add(clause.name.text);
                const nb = clause.namedBindings;
                if (nb && ts.isNamespaceImport(nb)) moduleBindings.add(nb.name.text);
                if (nb && ts.isNamedImports(nb) && !clause.isTypeOnly) {
                    for (const el of nb.elements) {
                        const imported = (el.propertyName ?? el.name).text;
                        if (!el.isTypeOnly && PUBLIC_KEY_FUNCTIONS.has(imported)) add('crypto-function', imported, el);
                    }
                }
            }
        } else if (ts.isVariableDeclaration(node) && node.initializer) {
            const mod = requiredModule(node.initializer);
            if (mod && CRYPTO_MODULES.has(mod)) {
                if (ts.isIdentifier(node.name)) moduleBindings.add(node.name.text);
                if (ts.isObjectBindingPattern(node.name)) {
                    for (const el of node.name.elements) {
                        const imported = el.propertyName && ts.isIdentifier(el.propertyName)
                            ? el.propertyName.text
                            : ts.isIdentifier(el.name) ? el.name.text : '';
                        if (PUBLIC_KEY_FUNCTIONS.has(imported)) add('crypto-function', imported, el);
                    }
                }
            }
            if (mod && isLibrary(mod)) add('library-import', mod, node);
        } else if (ts.isCallExpression(node) && !ts.isVariableDeclaration(node.parent)) {
            const mod = requiredModule(node);
            if (mod && isLibrary(mod)) add('library-import', mod, node);
        } else if (ts.isPropertyAccessExpression(node)) {
            const name = node.name.text;
            const target = node.expression;
            if (
                ts.isIdentifier(target) &&
                moduleBindings.has(target.text) &&
                PUBLIC_KEY_FUNCTIONS.has(name)
            ) {
                add('crypto-function', name, node);
            }
            if (
                ((ts.isPropertyAccessExpression(target) && target.name.text === 'subtle') ||
                    (ts.isIdentifier(target) && target.text === 'subtle')) &&
                name !== 'digest'
            ) {
                add('web-crypto', `subtle.${name}`, node);
            }
        } else if (opts.literals && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))) {
            if (!ts.isImportDeclaration(node.parent) && ALGORITHM_NAME.test(node.text)) {
                add('algorithm-literal', node.text, node);
            }
        }
        ts.forEachChild(node, visit);
    }
    // Bindings are collected in the same walk as their uses; imports and
    // `require`s sit above their uses in every file this scans, and a module
    // binding found late only adds uses, never removes one.
    visit(sf);
    return uses;
}
