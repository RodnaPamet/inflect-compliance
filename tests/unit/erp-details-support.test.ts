/** What the saved details of a company or a party share (Inflect Business P35). */
import { cleaned, parsed, staleDetails, valueOf } from '@/app-layer/usecases/erp/details-support';

const thrownBy = (run: () => unknown): { message: string; details?: unknown } => {
    try { run(); } catch (err) { return err as { message: string; details?: unknown }; }
    throw new Error('nothing was thrown');
};

describe('the details a person typed', () => {
    it('lose their markup at every depth and keep what is not text', () => {
        expect(cleaned({ name: '<b>Фирма</b> ООД', people: [{ name: 'А<script>alert(1)</script>' }], active: true, number: 7, none: null }))
            .toEqual({ name: 'Фирма ООД', people: [{ name: 'А' }], active: true, number: 7, none: null });
    });

    it('are cut to a bounded size, so no body of any shape is walked whole', () => {
        expect(cleaned('а'.repeat(1_500))).toHaveLength(1_000);
        expect(cleaned(Array.from({ length: 300 }, () => 1))).toHaveLength(200);
        expect(cleaned({ a: { b: { c: { d: { e: { f: 'deep' } } } } } })).toEqual({ a: { b: { c: { d: { e: null } } } } });
    });

    it('are refused with the field and the reason, never with what was typed', () => {
        expect(valueOf({ ok: true, value: 'x' })).toBe('x');
        for (const [code, said] of [['REQUIRED', 'This detail is required.'], ['TOO_LONG', 'This detail is too long for the file.'], ['INVALID', 'This detail is not valid.']] as const) {
            const err = thrownBy(() => valueOf({ ok: false, problem: { field: 'companyName', code, ...(code === 'TOO_LONG' ? { max: 200 } : {}) } } as never));
            expect(err.message).toBe(said);
            expect(err.details).toMatchObject({ reason: 'ERP_FIELD_INVALID', field: 'companyName', code });
        }
    });
});

describe('what was stored', () => {
    it('reads back, and a row that is not JSON reads as nothing', () => {
        expect(parsed('{"a":1}')).toEqual({ a: 1 });
        expect(parsed('{"a":')).toBeNull();
    });

    it('is not overwritten by somebody who read an older revision', () => {
        expect(staleDetails(3)).toMatchObject({ status: 409, details: { reason: 'ERP_STALE_VERSION', revision: 3 } });
    });
});
