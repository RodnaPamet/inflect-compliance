/**
 * The pure parts of the PM module's export (Islestone module 8.3a): how a stored value
 * is written, how a part of an export is packed, and what the exporter says of itself.
 */
import { Prisma } from '@prisma/client';
import JSZip from 'jszip';

import { PM_MANIFEST } from '@/lib/modules/pm/manifest';
import { PM_EXPORTER, PM_EXPORT_KINDS } from '@/lib/modules/pm/exports';
import { ExportPart, exportFileName } from '@/lib/pm/export/archive';
import { COLUMNS_LEFT_OUT, MODELS_LEFT_OUT } from '@/lib/pm/export/left-out';
import { plainRow } from '@/lib/pm/export/shapes';

describe('a value as the export writes it', () => {
    it('keeps instants, dates and long numbers exact', () => {
        const at = new Date('2027-03-01T22:30:00.000Z');
        expect(plainRow({ createdAt: at, dueDate: new Date('2027-03-01T00:00:00.000Z'), byteCount: BigInt('9007199254740993'), numberValue: new Prisma.Decimal('0.10000000000000000555'), minutes: 90, billable: false, at: null, gone: undefined })).toEqual({
            createdAt: '2027-03-01T22:30:00.000Z',
            dueDate: '2027-03-01',
            byteCount: '9007199254740993',
            numberValue: '0.10000000000000000555',
            minutes: 90,
            billable: false,
            at: null,
            gone: null,
        });
    });

    it('opens stored documents, and keeps text that is none as text', () => {
        expect(plainRow({ contentJson: '{"type":"doc","at":"2027-03-01"}', factsJson: '{"n":', configJson: { nested: [1, { dueDate: 'x' }] }, title: '{"a":1}' })).toEqual({
            contentJson: { type: 'doc', at: '2027-03-01' },
            factsJson: '{"n":',
            configJson: { nested: [1, { dueDate: 'x' }] },
            title: '{"a":1}',
        });
    });

    it('goes into relations and lists', () => {
        expect(plainRow({ project: { name: 'P', dueDate: new Date('2027-03-01T00:00:00.000Z') }, steps: [{ openedAt: new Date(0) }], weekdays: [1, 2] })).toEqual({
            project: { name: 'P', dueDate: '2027-03-01' },
            steps: [{ openedAt: '1970-01-01T00:00:00.000Z' }],
            weekdays: [1, 2],
        });
    });
});

describe('a part of an export', () => {
    it('holds a line for each record, in the order read, and counts its bytes', async () => {
        const part = new ExportPart(3);
        part.add('items', [{ id: 'a', title: 'Първи\nред' }]);
        part.add('comments', []);
        part.add('labels', [{ id: 'l' }]);
        part.add('items', [{ id: 'b' }]);
        expect(part.names).toEqual(['items.3.jsonl', 'labels.3.jsonl']);
        const lines = '{"id":"a","title":"Първи\\nред"}\n{"id":"b"}\n';
        expect(part.size).toBe(Buffer.byteLength(lines) + Buffer.byteLength('{"id":"l"}\n'));
        part.addManifest({ zips: 3 });
        // The manifest is no file of records.
        expect(part.names).toEqual(['items.3.jsonl', 'labels.3.jsonl']);
        const zip = await JSZip.loadAsync(await part.zip(new Date('2027-03-01T00:00:00.000Z')));
        expect(Object.keys(zip.files)).toEqual(['items.3.jsonl', 'labels.3.jsonl', 'manifest.json']);
        expect(await zip.file('items.3.jsonl')!.async('string')).toBe(lines);
        expect(JSON.parse(await zip.file('manifest.json')!.async('string'))).toEqual({ zips: 3 });
    });

    it('is saved under the day it was asked for', () => {
        expect(exportFileName(new Date('2027-03-01T23:59:59.999Z'), 2)).toBe('islestone-export-2027-03-01-2.zip');
    });
});

describe('the exporter', () => {
    const saved = process.env.PM_WORKSPACE_EXPORT;
    afterEach(() => {
        if (saved === undefined) delete process.env.PM_WORKSPACE_EXPORT;
        else process.env.PM_WORKSPACE_EXPORT = saved;
    });

    it('is closed unless the deployment opened it with exactly 1', async () => {
        for (const [value, open] of [[undefined, false], ['0', false], ['1', true]] as const) {
            if (value === undefined) delete process.env.PM_WORKSPACE_EXPORT;
            else process.env.PM_WORKSPACE_EXPORT = value;
            expect(await PM_EXPORTER.isOpen!()).toBe(open);
        }
    });

    it('names each kind once, in the form a file and an address can hold', () => {
        expect(new Set(PM_EXPORT_KINDS).size).toBe(PM_EXPORT_KINDS.length);
        expect(PM_EXPORT_KINDS.filter((kind) => !/^[a-z]+(-[a-z]+)*$/.test(kind))).toEqual([]);
        expect(PM_EXPORTER).toMatchObject({ contract: 'inflect-pm-export/1', kinds: PM_EXPORT_KINDS });
    });

    it('gives a reason a person can read for all it leaves out', () => {
        const reasons = [...Object.values(MODELS_LEFT_OUT), ...Object.values(COLUMNS_LEFT_OUT).flatMap((c) => Object.values(c))];
        expect(reasons.length).toBeGreaterThan(20);
        expect(reasons.filter((reason) => !/^[A-Z`].+\.$/.test(reason))).toEqual([]);
    });

    it('leaves its job unscheduled while it is closed, and the deletion of old files scheduled', () => {
        expect(PM_MANIFEST.quarterHourlyJobs).toMatchObject({ 'pm-workspace-export': 'PM_WORKSPACE_EXPORT' });
        expect(PM_MANIFEST.nightlyJobs).toContain('pm-attachment-purge');
    });
});
