'use strict';

/**
 * `local/module-boundaries`
 *
 * CRM and ERP are born isolated (Inflect Business, P01.1: "CI rejects an
 * unowned route, an undeclared foreign import or a missing refusal test";
 * P02.3: "Enforce module ownership with import tests"). Which file belongs to
 * which module, and the contract, seams and grants that may cross, are defined
 * once in `eslint-rules/module-boundaries.js`; read its docblock first.
 *
 * ── What it reports ──────────────────────────────────────────────────
 *
 *   • `foreignInternal` — a file imports another module's code that is not
 *     that module's contract (and not a declared seam). Covers legacy code
 *     reaching into CRM or ERP, and CRM and ERP reaching into each other.
 *   • `contractInternal` — a module's contract imports its own module's
 *     internals, which would hand them on through the one door that is open.
 *   • `legacyAppLayer` — CRM or ERP code imports GRC, Audit or Platform domain
 *     code under `src/app-layer/` that neither PLATFORM_APP_LAYER nor the
 *     module's FOREIGN_APP_LAYER grant lists.
 *   • `twoModules` — one file's path names both CRM and ERP.
 *   • `agentPackage` — CRM or ERP code loads a model or agent SDK
 *     (AGENT_PACKAGES): the agentic engine is Platform and one (U25).
 *   • `agentEngine` — CRM or ERP code imports from the engine's trees
 *     (`src/lib/agentic`, `src/lib/mcp`, `src/lib/ai`) what AGENT_ENGINE_SEAMS
 *     does not list. Today that is one thing: `import type` from
 *     `src/lib/mcp/tools/types` in `src/lib/modules/<m>/agent-tools.ts`, where
 *     the module declares its agent tools as data.
 *
 * Every load counts: `import` (type-only too: an internal type is an internal
 * dependency), `export … from`, `export * from`, `import x = require()`,
 * `import()` and `require()`. A seam may admit type-only loads alone.
 *
 * ── What it cannot see ───────────────────────────────────────────────
 *
 * A computed `import()` / `require()` argument is not resolved, and not
 * reported: the repository has none in `src/`. A package specifier is never a
 * module's internal code, so `@inflect/ui/*` and npm packages pass. The rule
 * reads one file at a time, so a chain of legal imports (legacy → registry →
 * manifest → internals) is not followed: the seam is where that is decided.
 */

const path = require('node:path');
const {
    moduleOfPath,
    modulesOfPath,
    isContractOf,
    seamAllows,
    appLayerGrantFor,
    resolveSpecifier,
    isAgentPackage,
    agentEngineTreeOf,
    agentEngineSeamFor,
} = require('../module-boundaries');

/** True when a load brings in types only, and so no runtime code. */
function typeOnly(node) {
    if (node.type === 'ImportDeclaration') {
        if (node.importKind === 'type') return true;
        return node.specifiers.length > 0 && node.specifiers.every((sp) => sp.type === 'ImportSpecifier' && sp.importKind === 'type');
    }
    if (node.type === 'ExportNamedDeclaration') {
        if (node.exportKind === 'type') return true;
        return node.specifiers.length > 0 && node.specifiers.every((sp) => sp.exportKind === 'type');
    }
    if (node.type === 'ExportAllDeclaration') return node.exportKind === 'type';
    if (node.type === 'TSImportEqualsDeclaration') return node.importKind === 'type';
    return false;
}

function literalSource(node) {
    if (!node) return null;
    if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
    if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
        return node.quasis.map((q) => q.value.cooked).join('');
    }
    return null;
}

module.exports = {
    meta: {
        type: 'problem',
        docs: {
            description:
                'CRM and ERP code is isolated by path: other code reaches it only through its contract, and it reaches GRC, Audit and Platform domain code only through declared grants.',
        },
        schema: [],
        messages: {
            foreignInternal:
                "'{{source}}' is {{target}} code that is not its contract. {{importer}} code reaches {{target}} only through src/lib/modules/{{t}}/contract (types, versioned schemas, constants). See eslint-rules/module-boundaries.js.",
            contractInternal:
                "The {{target}} contract may not import '{{source}}', which is {{target}}'s internal code: a contract that re-exports internals hands them to every module. Move what the contract needs into src/lib/modules/{{t}}/contract.",
            legacyAppLayer:
                "{{importer}} code may not import '{{source}}': src/app-layer outside the module is GRC, Audit and Platform domain code. Use a listed platform service, or add the path to FOREIGN_APP_LAYER.{{importer}} in eslint-rules/module-boundaries.js with its reason.",
            twoModules:
                'This path names both CRM and ERP. A file belongs to one module; move it under one of them, or into that module\'s contract if the other needs it.',
            agentPackage:
                "{{importer}} code may not load '{{source}}': the agentic engine is Platform and one (U25). Declare agent tools in src/lib/modules/<module>/agent-tools.ts and let the shared engine run them; a model SDK in module code is a second runtime outside the tool funnel, grants and kill switch.",
            agentEngine:
                "{{importer}} code may not import '{{source}}': {{tree}} is the shared agentic engine (U25). A module declares its agent tools in src/lib/modules/{{m}}/agent-tools.ts, which takes `import type` from @/lib/mcp/tools/types and nothing else of the engine. A further path is a line in AGENT_ENGINE_SEAMS (eslint-rules/module-boundaries.js) with its reason.",
        },
    },

    create(context) {
        const cwd = context.cwd ?? (context.getCwd ? context.getCwd() : process.cwd());
        const filename = context.filename ?? context.getFilename();
        const importerRel = path.relative(cwd, filename).split(path.sep).join('/');
        if (importerRel.startsWith('..')) return {};

        const named = modulesOfPath(importerRel);
        const importer = moduleOfPath(importerRel);
        const importerIsContract = importer !== null && isContractOf(importerRel, importer);

        function check(node, sourceNode) {
            const source = literalSource(sourceNode);
            if (source === null) return;
            if (importer !== null && isAgentPackage(source)) {
                context.report({ node, messageId: 'agentPackage', data: { source, importer } });
                return;
            }
            const targetRel = resolveSpecifier(importerRel, source);
            if (targetRel === null) return;
            const target = moduleOfPath(targetRel);

            if (target !== null && target === importer) {
                if (importerIsContract && !isContractOf(targetRel, target)) {
                    context.report({
                        node,
                        messageId: 'contractInternal',
                        data: { source, target, t: target.toLowerCase() },
                    });
                }
                return;
            }

            if (target !== null) {
                if (isContractOf(targetRel, target)) return;
                if (importer === null && seamAllows(importerRel, targetRel, target)) return;
                context.report({
                    node,
                    messageId: 'foreignInternal',
                    data: { source, target, t: target.toLowerCase(), importer: importer ?? 'GRC, Audit and Platform' },
                });
                return;
            }

            if (importer !== null && targetRel.startsWith('src/app-layer/') && appLayerGrantFor(importer, targetRel) === null) {
                context.report({ node, messageId: 'legacyAppLayer', data: { source, importer } });
                return;
            }

            const tree = importer !== null ? agentEngineTreeOf(targetRel) : null;
            if (tree !== null && agentEngineSeamFor(importer, importerRel, targetRel, typeOnly(node)) === null) {
                context.report({
                    node,
                    messageId: 'agentEngine',
                    data: { source, importer, tree: tree.slice(0, -1), m: importer.toLowerCase() },
                });
            }
        }

        return {
            Program(node) {
                if (named.length > 1) context.report({ node, messageId: 'twoModules' });
            },
            ImportDeclaration(node) {
                check(node, node.source);
            },
            TSImportEqualsDeclaration(node) {
                const ref = node.moduleReference;
                if (ref && ref.type === 'TSExternalModuleReference') check(node, ref.expression);
            },
            ExportNamedDeclaration(node) {
                if (node.source) check(node, node.source);
            },
            ExportAllDeclaration(node) {
                check(node, node.source);
            },
            ImportExpression(node) {
                check(node, node.source);
            },
            CallExpression(node) {
                if (node.callee.type === 'Identifier' && node.callee.name === 'require') check(node, node.arguments[0]);
            },
        };
    },
};
