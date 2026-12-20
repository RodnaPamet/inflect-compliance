/**
 * The saved-parameters pre-check on the keywords and shapes the main suite
 * (tool-argument-check.test.ts) does not reach: booleans, a type name JSON
 * Schema does not define, minLength and minItems, a tuple-form `items`, a
 * schema with no `properties`, the problem cap reached inside an array, and
 * the form hint for loose `required` and boolean property schemas.
 */
import {
    MAX_ARGUMENT_PROBLEMS,
    checkToolArguments,
    declaredArguments,
    parseToolSchema,
} from '@/lib/agentic/tool-argument-check';

describe('checkToolArguments', () => {
    it('accepts a boolean where a boolean is declared, and names the type when it is not one', () => {
        const schema = { type: 'object', properties: { dryRun: { type: 'boolean' } } };
        expect(checkToolArguments({ dryRun: false }, schema)).toEqual([]);
        expect(checkToolArguments({ dryRun: 'false' }, schema)).toEqual([
            { kind: 'TYPE', path: 'dryRun', types: ['boolean'] },
        ]);
    });

    it('says nothing about a type name JSON Schema does not define', () => {
        const schema = { type: 'object', properties: { amount: { type: 'decimal' } } };
        expect(checkToolArguments({ amount: 'twelve' }, schema)).toEqual([]);
    });

    it('reports a string shorter than minLength, counting code points', () => {
        const schema = { type: 'object', properties: { code: { type: 'string', minLength: 3 } } };
        expect(checkToolArguments({ code: 'ab' }, schema)).toEqual([{ kind: 'TOO_SHORT', path: 'code', expected: '3' }]);
        // Three code points, four UTF-16 units: long enough.
        expect(checkToolArguments({ code: 'a😀b' }, schema)).toEqual([]);
    });

    it('reports an array with fewer items than minItems', () => {
        const schema = { type: 'object', properties: { ids: { type: 'array', minItems: 2, items: { type: 'string' } } } };
        expect(checkToolArguments({ ids: ['one'] }, schema)).toEqual([{ kind: 'TOO_FEW_ITEMS', path: 'ids', expected: '2' }]);
        expect(checkToolArguments({ ids: ['one', 'two'] }, schema)).toEqual([]);
    });

    it('does not follow a tuple-form items list it does not implement', () => {
        const schema = { type: 'object', properties: { pair: { type: 'array', items: [{ type: 'string' }, { type: 'number' }] } } };
        expect(checkToolArguments({ pair: [1, 'not a number'] }, schema)).toEqual([]);
    });

    it('reads a schema with no properties as declaring none, so a closed one makes every name unknown', () => {
        const schema = { type: 'object', additionalProperties: false };
        expect(checkToolArguments({ a: 1, b: 2 }, schema)).toEqual([
            { kind: 'UNKNOWN', path: 'a' },
            { kind: 'UNKNOWN', path: 'b' },
        ]);
        expect(checkToolArguments({ a: 1 }, { type: 'object', properties: 'none' })).toEqual([]);
    });

    it('stops at the cap inside one array, keeping the first problems in order', () => {
        const schema = { type: 'object', properties: { ids: { type: 'array', items: { type: 'string' } } } };
        const ids = Array.from({ length: MAX_ARGUMENT_PROBLEMS + 5 }, (_, i) => i);
        const problems = checkToolArguments({ ids }, schema);
        expect(problems).toHaveLength(MAX_ARGUMENT_PROBLEMS);
        expect(problems[0]).toEqual({ kind: 'TYPE', path: 'ids[0]', types: ['string'] });
        expect(problems[MAX_ARGUMENT_PROBLEMS - 1].path).toBe(`ids[${MAX_ARGUMENT_PROBLEMS - 1}]`);
    });
});

describe('declaredArguments', () => {
    it('reads no argument as required when required is not a list', () => {
        const schema = parseToolSchema(
            JSON.stringify({ type: 'object', required: 'query', properties: { query: { type: 'string' } } }),
        );
        expect(declaredArguments(schema)).toEqual([{ name: 'query', required: false, types: ['string'] }]);
    });

    it('gives no types for a property whose schema is not an object, and skips a non-name in required', () => {
        const schema = { type: 'object', required: ['anything', 7], properties: { anything: true, limit: { type: 'integer' } } };
        expect(declaredArguments(schema)).toEqual([
            { name: 'anything', required: true, types: null },
            { name: 'limit', required: false, types: ['integer'] },
        ]);
    });
});
