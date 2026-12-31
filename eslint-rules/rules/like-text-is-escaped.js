'use strict';

/**
 * A text matched with `LIKE` is escaped, unless it is a constant of the code.
 *
 * ── WHY ──────────────────────────────────────────────────────────────────
 *
 * Prisma sends `contains`, `startsWith` and `endsWith` as `LIKE` / `ILIKE`, and
 * a case-insensitive `equals` or `not` as `ILIKE`, and escapes nothing: `%`
 * finds any text and `_` any character. About ninety conditions did not escape
 * (#6918). In a search box the answer held wrong rows; in a case-insensitive
 * `equals` on an address it was somebody else's record, because `_` is common
 * in an e-mail address.
 *
 * ── WHAT IT SEES ─────────────────────────────────────────────────────────
 *
 * The value of a `contains` / `startsWith` / `endsWith` property, and of
 * `equals` / `not` beside `mode: 'insensitive'`, in an object literal. It
 * passes when it cannot carry a pattern sign somebody else wrote:
 *
 *   - `escapeLike(…)` from `@/lib/db/like-text`;
 *   - a string literal with no `%` and no `\`, and a CONSTANT_CASE name (or a
 *     member of one), which are the code's own words;
 *   - a template or a choice made only of the above;
 *   - a `const` of the same file set to one of the above.
 *
 * A prefix built from an id (`${PREFIX}${connectionId}`) is NOT exempt: telling
 * a safe id from a person's text is a judgement, and escaping an id costs
 * nothing. `in` / `notIn` are never asked: Prisma compares those with
 * `LOWER(…)`, where an escaped text would match nothing. Raw SQL is not seen.
 *
 * It cannot tell a query from another object: give an ordinary field another
 * name than these.
 */

const ALWAYS_LIKE = new Set(['contains', 'startsWith', 'endsWith']);
const LIKE_WHEN_INSENSITIVE = new Set(['equals', 'not']);
const CONSTANT = /^[A-Z][A-Z0-9_]*$/;

const keyOf = (prop) => {
    if (prop.type !== 'Property' || prop.computed) return null;
    return prop.key.type === 'Identifier' ? prop.key.name : String(prop.key.value);
};

const unwrap = (node) => {
    let at = node;
    while (at.type === 'TSAsExpression' || at.type === 'TSNonNullExpression' || at.type === 'TSSatisfiesExpression') at = at.expression;
    return at;
};

const isInsensitive = (object) =>
    object.properties.some((p) => {
        if (keyOf(p) !== 'mode') return false;
        const value = unwrap(p.value);
        return (value.type === 'Literal' && value.value === 'insensitive') || (value.type === 'MemberExpression' && value.property.name === 'insensitive');
    });

module.exports = {
    meta: {
        type: 'problem',
        docs: { description: 'Require escapeLike() on a text Prisma sends to LIKE, unless it is a constant of the code.' },
        schema: [],
        messages: {
            unescaped:
                '`{{key}}` is sent to LIKE as it is, so a `%`, `_` or `\\` in this text matches other rows. Pass it through escapeLike() from @/lib/db/like-text.',
        },
    },
    create(context) {
        const source = context.sourceCode;

        const constOf = (node) => {
            for (let scope = source.getScope(node); scope; scope = scope.upper) {
                const found = scope.set.get(node.name);
                if (!found) continue;
                const def = found.defs[0];
                return def && def.type === 'Variable' && def.parent.kind === 'const' && def.node.id.type === 'Identifier' ? def.node.init : null;
            }
            return null;
        };

        const isSafe = (raw, depth = 0) => {
            if (!raw || depth > 8) return false;
            const node = unwrap(raw);
            switch (node.type) {
                case 'Literal':
                    return typeof node.value !== 'string' || !/[%\\]/.test(node.value);
                case 'TemplateLiteral':
                    return node.quasis.every((q) => !/[%\\]/.test(q.value.cooked)) && node.expressions.every((e) => isSafe(e, depth + 1));
                case 'CallExpression':
                    return node.callee.type === 'Identifier' && node.callee.name === 'escapeLike';
                case 'ConditionalExpression':
                    return isSafe(node.consequent, depth + 1) && isSafe(node.alternate, depth + 1);
                case 'LogicalExpression':
                    return isSafe(node.left, depth + 1) && isSafe(node.right, depth + 1);
                case 'MemberExpression': {
                    let root = node.object;
                    while (root.type === 'MemberExpression') root = root.object;
                    return root.type === 'Identifier' && CONSTANT.test(root.name);
                }
                case 'Identifier':
                    return node.name === 'undefined' || CONSTANT.test(node.name) || isSafe(constOf(node), depth + 1);
                default:
                    return false;
            }
        };

        return {
            ObjectExpression(object) {
                for (const prop of object.properties) {
                    const key = keyOf(prop);
                    if (!ALWAYS_LIKE.has(key) && !(LIKE_WHEN_INSENSITIVE.has(key) && isInsensitive(object))) continue;
                    // `not: { contains: … }` is judged at its own property.
                    if (unwrap(prop.value).type === 'ObjectExpression') continue;
                    if (!isSafe(prop.value)) context.report({ node: prop.value, messageId: 'unescaped', data: { key } });
                }
            },
        };
    },
};
