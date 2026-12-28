/**
 * Only the read usecase hands out a stored file's bytes, and only past
 * `assertServable` (Islestone module A31b; Islestone's
 * `tests/guards/file-servable-seam.test.ts`, sub-phase 4.4b, same licensor; its
 * ADR 0017 "one mode, strict"): a file still being checked, quarantined or
 * unchecked is streamed or signed to nobody, whatever its route.
 *
 *   1. In the module, a stored object is read by the read usecase, by the
 *      thumbnail job, which reads a CLEAN image alone, by the re-check of a
 *      held file (A32b), which hands the bytes to the scanner alone, and by a
 *      completed checklist record's email (A33e), which carries the record's CLEAN
 *      PDF to somebody who reads the record as it leaves; a link is
 *      signed by the read usecase alone.
 *      An export of the workspace (8.3a) is no stored file: its zips are made by
 *      its own job, so the usecase that hands them out reads and signs those, and
 *      never names a stored file.
 *   2. In the read usecase, every function that reads bytes or signs takes a
 *      file `assertServable` has passed: it asks it itself first, or is called
 *      after it with the row it narrowed.
 */
import * as fs from 'node:fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf, functionBodyOf } from '../helpers/source-blocks';

const READS = 'src/app-layer/usecases/pm/attachment.ts';
const RECHECK = 'src/app-layer/usecases/pm/file-allow.ts';
const THUMBNAIL = 'src/app-layer/usecases/pm/file-thumbnail.ts';
const PACK_PDF = 'src/app-layer/usecases/pm/electrical-pack-pdf-file.ts';
const RECORD_PDF = 'src/app-layer/usecases/pm/checklist-record-pdf-file.ts';
const RECORD_EMAIL = 'src/app-layer/usecases/pm/checklist-record-email.ts';
const EXPORT = 'src/app-layer/usecases/pm/workspace-export.ts';
const OWNER_EXPORT = 'src/app-layer/usecases/pm/owner-export.ts';

const sources = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] })
    .map(repoRelative)
    .filter((rel) => /\/pm\/|\/modules\/pm\//.test(rel))
    .map((rel) => ({ rel, code: codeOf(fs.readFileSync(rel, 'utf8')) }));
const callers = (call: RegExp) => sources.filter((f) => call.test(f.code)).map((f) => f.rel);

describe("a stored file's bytes", () => {
    it("are read by the read usecase, the two PDF jobs, a record's email, the re-check and the thumbnail job, and signed by the read usecase alone; an export's zips are its own", () => {
        expect(sources.length).toBeGreaterThan(500);
        expect(callers(/\.readStream\(/)).toEqual([READS, RECORD_EMAIL, RECORD_PDF, PACK_PDF, RECHECK, THUMBNAIL, EXPORT]);
        expect(callers(/\.createSignedDownloadUrl\(/)).toEqual([READS, EXPORT]);
        // What the export reads and signs is a part named on its own row, never a row of the files'
        // tables. (`disposition: 'attachment'` is the header's word, so the table is matched as a call.)
        expect(sources.filter((f) => f.rel === EXPORT && /storedFile|storageKey|\.attachment\b|Attachment/.test(f.code)).map((f) => f.rel)).toEqual([]);
    });

    it('leave the read usecase only past the check of what may be served', () => {
        const code = codeOf(fs.readFileSync(READS, 'utf8'));
        const functions = code.split(/\n(?=(?:export )?(?:async )?function )/).slice(1);
        const nameOf = (body: string) => /function (\w+)/.exec(body)![1]!;
        const serving = functions.filter((body) => nameOf(body) !== 'streamOf' && /\bstreamOf\(ctx, |\.createSignedDownloadUrl\(|\bdownloadOf\(ctx, /.test(body));
        expect(serving.map(nameOf)).toEqual(['readAttachmentFile', 'downloadOf', 'readAttachmentContent', 'readExportedFile']);
        // The three entry points ask first; `downloadOf` is given the row they narrowed (`storageKey: string`).
        const first = serving.map((body) => {
            const asked = body.indexOf('assertServable(');
            const served = body.search(/\bstreamOf\(ctx|\.createSignedDownloadUrl\(|return downloadOf\(ctx/);
            return [nameOf(body), asked >= 0 && asked < served];
        });
        expect(first).toEqual([
            ['readAttachmentFile', true],
            ['downloadOf', false],
            ['readAttachmentContent', true],
            ['readExportedFile', true],
        ]);
        expect(functions.filter((body) => /\bdownloadOf\(/.test(body)).map(nameOf)).toEqual(['readAttachmentFile', 'downloadOf']);
        expect(serving[1]).toContain('storageKey: string');
    });

    it('are handed to a workspace’s owner by the export alone, one file it names at a time (8.1b)', () => {
        expect(callers(/\breadExportedFile\(/)).toEqual([READS, OWNER_EXPORT]);
        const body = functionBodyOf(sources.find((f) => f.rel === OWNER_EXPORT)!.code, 'findPmExportFile');
        // Of the rows the export gives, by one id, and only past the check of what may be served.
        const found = body.indexOf('{ id: fileId, ...exportedFile(scope) }');
        const asked = body.indexOf('assertServable(file)');
        expect([found > 0, found < asked, asked < body.indexOf('readExportedFile(')]).toEqual([true, true, true]);
        expect(callers(/\bfindPmExportFile\(/)).toEqual([OWNER_EXPORT, 'src/lib/modules/pm/exports.ts']);
    });

    it('reach the re-check of a held file for the scanner alone', () => {
        const code = codeOf(fs.readFileSync(RECHECK, 'utf8'));
        const functions = code.split(/\n(?=(?:export )?(?:async )?function )/).slice(1);
        const nameOf = (body: string) => /function (\w+)/.exec(body)![1]!;
        const naming = (what: RegExp) => functions.filter((body) => what.test(body)).map(nameOf);
        // One private function reads, one caller takes its bytes, and that caller names them only to test and to scan them.
        expect([naming(/\.readStream\(/), naming(/= await heldBytesToScan\(/)]).toEqual([['heldBytesToScan'], ['recheckHeldFile']]);
        expect(code).not.toContain('export async function heldBytesToScan');
        const caller = functions.find((body) => nameOf(body) === 'recheckHeldFile')!;
        expect(caller.match(/.*\bbytes\b.*/g)?.map((line) => line.trim())).toEqual(['const bytes = await heldBytesToScan(held);', 'if (!bytes) {', "logger.error('file re-check: the held bytes are not the bytes that were checked', { component: 'pm-files', storedFileId: held.id });", 'const verdict = await scanner.scan(bytes);']);
        // Its answer is a status word: the outcome's type has no place for bytes.
        expect(caller).toContain('Promise<FileRecheckOutcome>');
    });

    it("reach a checklist record's PDF only as the stripped copy of a clean picture", () => {
        const code = codeOf(fs.readFileSync(RECORD_PDF, 'utf8'));
        const functions = code.split(/\n(?=(?:export )?(?:async )?function )/).slice(1);
        const nameOf = (body: string) => /function (\w+)/.exec(body)![1]!;
        const naming = (what: RegExp) => functions.filter((body) => what.test(body)).map(nameOf);
        // One private function reads, one caller names the key, and it is never the original's.
        expect([naming(/\.readStream\(/), naming(/\breadCopy\(ctx\.tenantId, file, file\.previewKey\)/), naming(/\bstorageKey\b/)]).toEqual([['readCopy'], ['encodePictures'], []]);
        // What it is given to draw was filtered to clean pictures with a copy.
        const chosen = functions.find((body) => nameOf(body) === 'picturesOf')!;
        expect(chosen).toContain("f.check === 'CLEAN' && f.previewKey !== null");
        expect(naming(/= picturesOf\(record, read\.evidence\)/)).toEqual(['fileChecklistRecordPdf']);
        expect(naming(/encodePictures\(ctx, recordId, draw\)/)).toEqual(['fileChecklistRecordPdf']);
    });

    it("reach a completed checklist record's email only as its clean PDF, for somebody who reads the record as it leaves", () => {
        const code = codeOf(fs.readFileSync(RECORD_EMAIL, 'utf8'));
        const functions = code.split(/\n(?=(?:export )?(?:async )?function )/).slice(1);
        const nameOf = (body: string) => /function (\w+)/.exec(body)![1]!;
        const naming = (what: RegExp) => functions.filter((body) => what.test(body)).map(nameOf);
        // One private function reads, one private function names the key, and one exported one calls it.
        expect([naming(/\.readStream\(/), naming(/= await readPdf\(/), naming(/= await attachmentOf\(/)]).toEqual([['readPdf'], ['attachmentOf'], ['finishChecklistRecordEmail']]);
        expect(code.match(/export async function \w+/g)).toEqual(['export async function finishChecklistRecordEmail']);
        const chosen = functions.find((body) => nameOf(body) === 'attachmentOf')!;
        const refusal = chosen.indexOf("file.check !== 'CLEAN' || file.storageKey === null || isHeldKey(file.storageKey)");
        expect([refusal > 0, refusal < chosen.indexOf('readPdf('), chosen.includes('allowedAt')]).toEqual([true, true, false]);
        // The reader is asked for first, and a person who is not one ends it.
        const finish = functions.find((body) => nameOf(body) === 'finishChecklistRecordEmail')!;
        const asked = finish.indexOf('checklistReadersAmong(');
        const refused = finish.indexOf('if (!now) return { refused:');
        expect([asked > 0, asked < refused, refused < finish.indexOf('attachmentOf(')]).toEqual([true, true, true]);
    });

    it("reach an electrical design's PDF only as the checked preview copy of an underlay its canvas may show", () => {
        const code = codeOf(fs.readFileSync(PACK_PDF, 'utf8'));
        const functions = code.split(/\n(?=(?:export )?(?:async )?function )/).slice(1);
        const nameOf = (body: string) => /function (\w+)/.exec(body)![1]!;
        const naming = (what: RegExp) => functions.filter((body) => what.test(body)).map(nameOf);
        // One private function reads, one caller names the key, and it is never the original's.
        expect([naming(/\.readStream\(/), naming(/\breadPreviewCopy\(ctx\.tenantId, file, file\.previewKey,/), naming(/\bstorageKey\b/)]).toEqual([['readPreviewCopy'], ['encodeUnderlays'], []]);
        // It reads only the underlays planned as drawn, and the plan draws only an available file with a preview copy.
        expect(functions.find((body) => nameOf(body) === 'encodeUnderlays')!).toContain("u.state === 'drawn' && u.attachmentId !== null");
        expect(naming(/encodeUnderlays\(ctx, records, planPackUnderlays\(/)).toEqual(['fileElectricalPackPdf']);
        expect(codeOf(fs.readFileSync('src/lib/pm/electrical/pack.ts', 'utf8'))).toContain("(file.check === 'CLEAN' || file.allowed) && file.preview");
    });

    it('reach the thumbnail job only for a clean image', () => {
        const code = codeOf(fs.readFileSync(THUMBNAIL, 'utf8'));
        const refusal = code.indexOf("file.check !== 'CLEAN'");
        expect([refusal > 0, refusal < code.indexOf('.readStream(')]).toEqual([true, true]);
    });
});
