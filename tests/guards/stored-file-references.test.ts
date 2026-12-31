/**
 * Every column that names a stored file is known to the code that deletes one.
 *
 * `services/stored-file-release.ts` deletes a file's bytes only when nothing
 * holds the file. Foreign keys it reads from the live catalogue; a column that
 * carries none has to be listed there. So a new `…fileId`, `…FileRecordId`,
 * `…pathKey` or `…outputPath` column with neither fails here until it is listed,
 * or classified below with the reason it holds nothing.
 */
import { PLAIN_FILE_REFERENCES } from '@/app-layer/services/stored-file-release';
import { TENANT_PURGE_RETAINED } from '@/app-layer/usecases/tenant-purge';
import { parseSchemaModels, type SchemaField, type SchemaModel } from '../helpers/prisma-schema-models';

/** `profileId` is not one: the `f` of `file` starts the name or is a capital. */
const NAMES_A_FILE = /(?:^f|F)ile(?:Record)?Ids?$|(?:^p|P)athKeys?$|(?:^s|S)torageKeys?$|(?:^o|O)utputPath$/;

/** Columns that match and hold no `FileRecord`. */
const HOLDS_NO_FILE_RECORD: Readonly<Record<string, string>> = {
    'ErpSupplierBill.fileStorageKey': 'the file the bill already holds by `fileRecordId`, kept to find it once the purge has removed the FileRecord',
    'ErpStockExportFile.fileStorageKey': "an export file with no FileRecord: a copy written from the kept stock records, deleted with the workspace's own prefix",
    'FileRecord.pathKey': "the file's own key",
    'Nis2ExternalAssessmentChunk.fileId': 'names the assessment file row, which holds the FileRecord by foreign key',
    'ArchiveImport.entryPathKey': 'what an import is unpacking to; the FileRecord made of it holds the file from then on, and the key is cleared',
    'StoredUpload.pathKey': 'where the pieces arrive; the FileRecord made from them holds the file from then on',
    'ReportRun.outputPath': 'names a generated report that has no FileRecord',
    // The PM module keeps its own file records (pm."StoredFile"), whose bytes only the module's removal deletes.
    'StoredFile.storageKey': "the PM module's own record's key, unique to it",
    'Attachment.storedFileId': "names the PM module's StoredFile, by foreign key",
    'FileUpload.storedFileId': "names the PM module's StoredFile, by foreign key",
    'StoredFileRemoval.storageKey': "the key of a PM StoredFile whose bytes are still to be deleted",
    'WorkImport.csvFileId': 'names a file on the staging volume, deleted once the check has read it',
};

const models = parseSchemaModels();
const fileKeys = (m: SchemaModel) => new Set(m.relations.filter((r) => r.target === 'FileRecord').flatMap((r) => r.fields));
const isPlain = (m: SchemaModel, f: SchemaField) =>
    PLAIN_FILE_REFERENCES.some((r) => r.table === m.tableName && r.column === f.dbColumn);

const candidates = models.flatMap((m) =>
    m.fields.filter((f) => NAMES_A_FILE.test(f.name) || NAMES_A_FILE.test(f.dbColumn)).map((f) => ({
        name: `${m.name}.${f.name}`,
        known: fileKeys(m).has(f.name) || isPlain(m, f),
    })));

describe('columns that name a stored file', () => {
    it('finds the ones the schema has', () => {
        expect(candidates.map((c) => c.name)).toEqual(expect.arrayContaining([
            'Evidence.fileRecordId', 'VendorDocument.fileId', 'AccessReview.evidenceFileRecordId', 'FileRecord.previousFileRecordId',
        ]));
        expect(NAMES_A_FILE.test('profileId')).toBe(false);
    });

    it('each is a foreign key, listed for the deletion, or classified as holding none', () => {
        const unknown = candidates.filter((c) => !c.known && !(c.name in HOLDS_NO_FILE_RECORD)).map((c) => c.name);
        expect(unknown).toEqual([]);
    });

    it('has no stale classification', () => {
        const stale = Object.keys(HOLDS_NO_FILE_RECORD).filter((name) => !candidates.some((c) => c.name === name && !c.known));
        expect(stale).toEqual([]);
    });

    it('every listed reference is a column of a tenant table with an id', () => {
        const missing = PLAIN_FILE_REFERENCES.filter((ref) => {
            const m = models.find((x) => x.tableName === ref.table);
            return !m || !m.hasField('id') || !m.hasField('tenantId') || !m.fields.some((f) => f.dbColumn === ref.column);
        });
        expect(missing).toEqual([]);
    });
});

describe('a purged workspace keeps no record that names one of its files', () => {
    it('only an access review, whose foreign key goes to NULL, and an ERP supplier bill, whose original is kept outside the purged prefix, beside a stock export that keeps only its files\' names', () => {
        const retained = models.filter((m) => TENANT_PURGE_RETAINED.has(m.tableName));
        expect(retained.length).toBeGreaterThan(0);
        const naming = retained.flatMap((m) =>
            m.fields.filter((f) => fileKeys(m).has(f.name) || isPlain(m, f) || NAMES_A_FILE.test(f.name))
                // `tenantId` rides along in every composite key.
                .filter((f) => f.name !== 'tenantId')
                .map((f) => `${m.name}.${f.name}`));
        expect(naming.sort()).toEqual(['AccessReview.evidenceFileRecordId', 'ErpStockExportFile.fileStorageKey', 'ErpSupplierBill.fileRecordId', 'ErpSupplierBill.fileStorageKey']);
    });
});
