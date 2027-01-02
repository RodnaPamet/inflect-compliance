/**
 * P32: a layout is used only as the authority published it.
 */
import { gunzipSync, gzipSync } from 'node:zlib';
import { D1_TABLE, D6_TABLE } from '@/lib/erp/official/nap-tables';
import { assertTableLayout, LayoutNotPinned, openSchemaLayout, tableDigest } from '@/lib/erp/official/open.server';
import { LAYOUT_PINS, OFFICIAL_LAYOUT_CODES, SCHEMA_LAYOUT_CODES } from '@/lib/erp/official/pins';
import { PUBLISHED_SCHEMAS } from '@/lib/erp/official/schemas/published.generated';

describe('the pinned layouts', () => {
    it.each(SCHEMA_LAYOUT_CODES)('%s opens from the published bytes', (code) => {
        expect(openSchemaLayout(code).root.name.length).toBeGreaterThan(0);
    });

    it.each(SCHEMA_LAYOUT_CODES)('%s with one field length changed is refused', (code) => {
        const bytes = gunzipSync(Buffer.from(PUBLISHED_SCHEMAS[code], 'base64')).toString('latin1');
        const changed = bytes.replace(/maxLength value="(\d+)"/, (_, n: string) => `maxLength value="${Number(n) + 1}"`);
        expect(changed).not.toBe(bytes);
        const stored = gzipSync(Buffer.from(changed, 'latin1')).toString('base64');
        expect(() => openSchemaLayout(code, stored)).toThrow(LayoutNotPinned);
    });

    it('the field tables are the reviewed ones, and one changed length is refused', () => {
        expect({ d1: tableDigest(D1_TABLE), d6: tableDigest(D6_TABLE) }).toEqual({ d1: LAYOUT_PINS.NAP_D1.tableSha256, d6: LAYOUT_PINS.NAP_D6.tableSha256 });
        const longer = D1_TABLE.map((f) => (f.item === '6' ? { ...f, size: '<=26' } : f));
        expect(() => assertTableLayout('NAP_D1', longer)).toThrow(LayoutNotPinned);
        expect(() => assertTableLayout('NAP_D1')).not.toThrow();
        expect(() => assertTableLayout('NAP_D6')).not.toThrow();
    });

    it('numbers every field of both files once, in order', () => {
        for (const [table, size] of [[D1_TABLE, 53], [D6_TABLE, 59]] as const) expect(table.map((f) => f.no)).toEqual(Array.from({ length: size }, (_, i) => i + 1));
    });

    it('claims no acceptance nobody has shown', () => {
        for (const code of OFFICIAL_LAYOUT_CODES) expect(LAYOUT_PINS[code].acceptedBy).toBeNull();
    });
});
