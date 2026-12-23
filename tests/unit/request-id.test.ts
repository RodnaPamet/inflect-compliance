import { requestIdOrNew } from '@/lib/observability/request-id';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('requestIdOrNew', () => {
    it.each([
        '6f1c0e2a-0c1e-4a55-9a53-0d1c0d6f1a11',
        '4bf92f3577b34da6a3ce929d0e0e4736',
        'gateway-7/Xy12-000123',
        'x'.repeat(128),
    ])('keeps a caller\'s id: %s', (id) => {
        expect(requestIdOrNew(id)).toBe(id);
    });

    it.each([
        ['absent', null],
        ['empty', ''],
        ['too long', 'x'.repeat(129)],
        ['free text', 'two words'],
        ['a line break', 'id\nlevel=error'],
        ['markup', '<b>id</b>'],
    ])('gives a new id for one that is %s', (_name, value) => {
        expect(requestIdOrNew(value)).toMatch(UUID);
    });
});
