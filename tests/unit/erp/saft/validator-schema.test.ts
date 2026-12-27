/**
 * The stored schema is НАП's, byte for byte, or nothing is judged by it.
 *
 * The published .xsd, its record and the module the server bundles must agree.
 * To write the module again after НАП publishes another version:
 * `UPDATE_SAFT_SCHEMA_MODULE=1 npx jest tests/unit/erp/saft/validator-schema.test.ts`
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { openSchema, publishedSchemaBytes, SAFT_SCHEMA_REPAIR, SAFT_SCHEMA_SHA256, SAFT_SCHEMA_VERSION } from '@/lib/erp/saft/schema';
import { loadSchema, validateAgainst } from '@/lib/erp/saft/validator';
import { compileSchema } from '@/lib/erp/saft/validator/xsd-compile';
import { UnsupportedSchema } from '@/lib/erp/saft/validator/xsd-model';
import { OWN } from '../../../fixtures/erp-saft/files';

const FOLDER = path.join(process.cwd(), 'src/lib/erp/saft/schema');
const MODULE = path.join(FOLDER, 'schema-103.generated.ts');
const record = JSON.parse(fs.readFileSync(path.join(FOLDER, 'provenance.json'), 'utf8'));
const xsd = fs.readFileSync(path.join(FOLDER, record.file));
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

if (process.env.UPDATE_SAFT_SCHEMA_MODULE === '1') {
    const head = fs.readFileSync(MODULE, 'utf8').split('export const')[0];
    const lines = (gzipSync(xsd, { level: 9 }).toString('base64').match(/.{1,160}/g) ?? []).map((line) => `    '${line}',`);
    fs.writeFileSync(MODULE, `${head}export const SAFT_SCHEMA_GZIP_BASE64 = [\n${lines.join('\n')}\n].join('');\n`);
}

describe('the stored schema', () => {
    it('is the published file, and the record, the module and the code name the same one', () => {
        expect(sha256(xsd)).toBe('a152c5d02f359d7d1c132121d82db63492eed23cf0475b85f27069a2074d188f');
        expect(SAFT_SCHEMA_SHA256).toBe(sha256(xsd));
        expect(record).toMatchObject({ publishedSha256: sha256(xsd), bytes: xsd.byteLength, schemaVersion: SAFT_SCHEMA_VERSION });
        expect(Buffer.compare(Buffer.from(publishedSchemaBytes()), xsd)).toBe(0);
    });

    it('is repaired in memory only, by the one recorded replacement', () => {
        const { find, replace, occurrences } = record.repairInMemory;
        expect({ find, replace }).toEqual(SAFT_SCHEMA_REPAIR);
        const published = xsd.toString('utf8');
        expect(published.split(find)).toHaveLength(occurrences + 1);
        const opened = openSchema(xsd);
        if (!opened.ok) throw new Error(opened.reason);
        const at = published.indexOf(find);
        expect(opened.text).toBe(`${published.slice(0, at)}${replace}${published.slice(at + find.length)}`);
        expect(sha256(xsd)).toBe(SAFT_SCHEMA_SHA256);
    });
});

describe('a schema that is not the published one', () => {
    const flipped = Buffer.from(xsd);
    flipped[flipped.length - 3] ^= 1;
    const loosened = Buffer.from(xsd.toString('utf8').replace('<xs:maxLength value="18"/>', '<xs:maxLength value="99"/>'));
    const repaired = Buffer.from(xsd.toString('utf8').replace(SAFT_SCHEMA_REPAIR.find, SAFT_SCHEMA_REPAIR.replace));

    it.each([['one bit differs', flipped], ['a limit was loosened', loosened], ['it was repaired on disk', repaired], ['it is empty', Buffer.alloc(0)]])('answers UNRESOLVED and nothing else when %s', (_name, bytes) => {
        const month = OWN.month;
        const verdict = validateAgainst(loadSchema(bytes), Buffer.from(month.xml), month.expected);
        expect(verdict).toMatchObject({ status: 'UNRESOLVED', schemaSha256: sha256(bytes), truncated: false, counts: {}, totals: {} });
        expect(verdict.schemaSha256).not.toBe(SAFT_SCHEMA_SHA256);
        expect(verdict.findings).toEqual([{ code: 'SCHEMA_NOT_PUBLISHED_ONE', severity: 'ERROR', path: '/', line: null, detail: expect.stringContaining('SHA-256 differs') }]);
    });

    it('is not trusted because a caller says it compiled', () => {
        const month = OWN.month;
        const real = loadSchema(xsd);
        expect(validateAgainst({ ...real, sha256: sha256(loosened) }, Buffer.from(month.xml), month.expected).status).toBe('UNRESOLVED');
    });
});

describe('the interpreter', () => {
    const opened = openSchema(xsd);
    const text = opened.ok ? opened.text : '';
    const small = (body: string) => `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns="urn:t" targetNamespace="urn:t" elementFormDefault="qualified">${body}</xs:schema>`;
    const typed = (facets: string, base = 'xs:string') => small(`<xs:element name="A" type="T"/><xs:simpleType name="T"><xs:restriction base="${base}">${facets}</xs:restriction></xs:simpleType>`);
    const holding = (content: string) => small(`<xs:element name="A"><xs:complexType>${content}</xs:complexType></xs:element>`);

    it('knows every construct the published schema uses', () => {
        const compiled = compileSchema(text);
        expect(compiled.namespace).toBe('mf:nra:dgti:dxxxx:declaration:v1');
        expect(compiled.globals.has('AuditFile')).toBe(true);
    });

    it.each([
        ['another derivation', small('<xs:element name="A" type="T"/><xs:simpleType name="T"><xs:union memberTypes="xs:date xs:time"/></xs:simpleType>')],
        ['another built-in type', typed('', 'xs:duration')],
        ['a facet nobody uses', typed('<xs:whiteSpace value="collapse"/>')],
        ['a minimum length', typed('<xs:minLength value="1"/>')],
        ['a pattern nobody uses', typed('<xs:pattern value="(a|b)*c"/>')],
        ['an attribute', holding('<xs:sequence><xs:element name="B" type="xs:string"/></xs:sequence><xs:attribute name="c" type="xs:string"/>')],
        ['any element', holding('<xs:sequence><xs:any/></xs:sequence>')],
        ['elements in any order', holding('<xs:all><xs:element name="B" type="xs:string"/></xs:all>')],
        ['a number of repeats', holding('<xs:sequence><xs:element name="B" type="xs:string" maxOccurs="3"/></xs:sequence>')],
        ['a default value', small('<xs:element name="A" type="xs:string" default="x"/>')],
        ['a type that is not there', small('<xs:element name="A" type="T"/>')],
        ['a key', small('<xs:element name="A" type="xs:string"><xs:key name="k"/></xs:element>')],
        ['an import', small('<xs:import namespace="urn:u"/><xs:element name="A" type="xs:string"/>')],
        ['an ambiguous model', holding('<xs:sequence><xs:element name="B" type="xs:string" minOccurs="0"/><xs:element name="B" type="xs:string"/></xs:sequence>')],
        ['a schema that is not XML', '<xs:schema'],
        ['the declaration as it was published, unrepaired', xsd.toString('utf8')],
    ])('refuses %s instead of guessing', (_name, schema) => {
        expect(() => compileSchema(schema)).toThrow(UnsupportedSchema);
    });

    it('answers UNRESOLVED when it does not understand the schema', () => {
        const month = OWN.month;
        const verdict = validateAgainst({ sha256: SAFT_SCHEMA_SHA256, compiled: null, code: 'SCHEMA_NOT_UNDERSTOOD', reason: 'no' }, Buffer.from(month.xml), month.expected);
        expect(verdict).toMatchObject({ status: 'UNRESOLVED', findings: [{ code: 'SCHEMA_NOT_UNDERSTOOD' }], counts: {}, totals: {} });
    });
});
