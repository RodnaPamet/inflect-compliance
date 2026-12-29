'use strict';

/**
 * `local/sign-out-single-seam`
 *
 * Signing out by hand goes through `src/lib/hooks/use-sign-out.ts` (Infleqt Audit
 * 7b): numbers of a stock count can still wait on the device, and whoever signs out
 * is asked before they are cleared. A second way out would clear nothing and ask
 * nothing, and the next person would hold somebody else's numbers.
 *
 *   1. `signOut` of `next-auth/react` is imported by the seam only (the config
 *      exempts it), by name, by a namespace, or by `import()` / `require()`.
 *   2. A page that signs out on the server (`signOut` of `@/auth`) imports
 *      `SignOutForm` too, the form that asks.
 *
 * What it cannot see: a computed module name, and a file that imports
 * `SignOutForm` and does not use it for its form.
 */

const CLIENT = 'next-auth/react';
const SERVER = '@/auth';
const FORM = '@/components/auth/SignOutForm';

const nameOf = (specifier) => (specifier.imported ? specifier.imported.name || specifier.imported.value : null);

module.exports = {
    meta: {
        type: 'problem',
        docs: { description: 'Signing out by hand goes through src/lib/hooks/use-sign-out.ts, which asks about numbers that still wait on the device.' },
        schema: [],
        messages: {
            client: "Sign out with useSignOut() from '@/lib/hooks/use-sign-out': it asks about numbers of a stock count that still wait on this device.",
            server: "A page that signs out on the server does it from <SignOutForm> ('@/components/auth/SignOutForm'), which asks first.",
        },
    },

    create(context) {
        let hasForm = false;
        let server = null;
        const isClient = (source) => source && source.type === 'Literal' && source.value === CLIENT;
        return {
            ImportDeclaration(node) {
                if (node.importKind === 'type') return;
                if (node.source.value === FORM) hasForm = true;
                for (const specifier of node.specifiers) {
                    const isWhole = specifier.type === 'ImportNamespaceSpecifier';
                    if (node.source.value === CLIENT && (isWhole || nameOf(specifier) === 'signOut')) context.report({ node: specifier, messageId: 'client' });
                    if (node.source.value === SERVER && (isWhole || nameOf(specifier) === 'signOut')) server = specifier;
                }
            },
            ExportNamedDeclaration(node) {
                if (isClient(node.source) && node.specifiers.some(({ local }) => local && local.name === 'signOut')) context.report({ node, messageId: 'client' });
            },
            ImportExpression(node) {
                if (isClient(node.source)) context.report({ node, messageId: 'client' });
            },
            CallExpression(node) {
                if (node.callee.type === 'Identifier' && node.callee.name === 'require' && isClient(node.arguments[0])) context.report({ node, messageId: 'client' });
            },
            'Program:exit'() {
                if (server && !hasForm) context.report({ node: server, messageId: 'server' });
            },
        };
    },
};
