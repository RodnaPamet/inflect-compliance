/**
 * `local/like-text-is-escaped` — RuleTester.
 *
 * The `valid` cases carry every narrowing: the remedy, the code's own words, a
 * `const` made of them, and the operators Prisma does not send to LIKE. An
 * escaped `in` would match nothing, so asking for one there would be a fault.
 */
import { RuleTester } from 'eslint';

// CommonJS on purpose — see eslint-rules/index.js.
const rule = require('../rules/like-text-is-escaped');

const ruleTester = new RuleTester({ languageOptions: { ecmaVersion: 2022, sourceType: 'module' } });
const errors = [{ messageId: 'unescaped' }];

ruleTester.run('like-text-is-escaped', rule, {
    valid: [
        { name: 'the remedy', code: `const w = { name: { contains: escapeLike(q), mode: 'insensitive' } };` },
        { name: 'a literal of the code', code: `const w = { action: { startsWith: 'WORK_ITEM_' } };` },
        { name: 'a constant', code: `const w = { key: { endsWith: PASS_SUFFIX } };` },
        { name: 'a member of a constant', code: `const w = { key: { endsWith: PASS_SUFFIX[direction] } };` },
        { name: 'a template of constants', code: 'const w = { key: { startsWith: `${PREFIX}.${KIND}` } };' },
        { name: 'a const set to the remedy, in shorthand', code: `const contains = escapeLike(q); const w = { name: { contains } };` },
        { name: 'a choice of two safe values', code: `const w = { key: { startsWith: a ? PREFIX : escapeLike(q) } };` },
        { name: 'an exact match is not LIKE', code: `const w = { name: { equals: q } };` },
        { name: 'neither is a plain not', code: `const w = { id: { not: id } };` },
        { name: 'a case-insensitive in is compared with LOWER()', code: `const w = { email: { in: emails, mode: 'insensitive' } };` },
        { name: 'a nested not is judged inside', code: `const w = { name: { not: { contains: escapeLike(q) }, mode: 'insensitive' } };` },
        { name: 'a method call is not a condition', code: `const w = names.filter((n) => n.startsWith(q));` },
    ],
    invalid: [
        { name: 'a text somebody typed', code: `const w = { name: { contains: filters.q, mode: 'insensitive' } };`, errors },
        { name: 'case-sensitive too', code: `const w = { code: { startsWith: q } };`, errors },
        { name: 'an exact match that ignores case', code: `const w = { email: { equals: address, mode: 'insensitive' } };`, errors },
        { name: 'the enum spelling of the mode', code: `const w = { email: { equals: address, mode: Prisma.QueryMode.insensitive } };`, errors },
        { name: 'not, ignoring case', code: `const w = { name: { not: name, mode: 'insensitive' } };`, errors },
        { name: 'nested in a not', code: `const w = { name: { not: { contains: q } } };`, errors },
        { name: 'a template with an id in it', code: 'const w = { key: { startsWith: `${PREFIX}${id}` } };', errors },
        { name: 'a parameter, in shorthand', code: `const find = (startsWith) => ({ key: { startsWith } });`, errors },
        { name: 'a const set to the text as it is', code: `const contains = q.trim(); const w = { name: { contains } };`, errors },
        { name: 'a let may be set again', code: `let contains = escapeLike(q); const w = { name: { contains } };`, errors },
        { name: 'one unsafe side of a choice', code: `const w = { name: { contains: q ?? '' } };`, errors },
        { name: 'a literal that is a pattern', code: `const w = { name: { contains: '100%' } };`, errors },
    ],
});
