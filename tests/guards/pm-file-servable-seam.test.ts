/**
 * Only the read usecase hands out a stored file's bytes, and only past
 * `assertServable` (Islestone module A31b; Islestone's
 * `tests/guards/file-servable-seam.test.ts`, sub-phase 4.4b, same licensor; its
 * ADR 0017 "one mode, strict"): a file still being checked, quarantined or
 * unchecked is streamed or signed to nobody, whatever its route.
 *
 *   1. In the module, a stored object is read by the read usecase and by the
 *      thumbnail job, which reads a CLEAN image alone; a link is signed by the
 *      read usecase alone.
 *   2. In the read usecase, every function that reads bytes or signs takes a
 *      file `assertServable` has passed: it asks it itself first, or is called
 *      after it with the row it narrowed.
 */
import * as fs from 'node:fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const READS = 'src/app-layer/usecases/pm/attachment.ts';
const THUMBNAIL = 'src/app-layer/usecases/pm/file-thumbnail.ts';

const sources = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] })
    .map(repoRelative)
    .filter((rel) => /\/pm\/|\/modules\/pm\//.test(rel))
    .map((rel) => ({ rel, code: codeOf(fs.readFileSync(rel, 'utf8')) }));
const callers = (call: RegExp) => sources.filter((f) => call.test(f.code)).map((f) => f.rel);

describe("a stored file's bytes", () => {
    it('are read by the read usecase and the thumbnail job, and signed by the read usecase alone', () => {
        expect(sources.length).toBeGreaterThan(500);
        expect(callers(/\.readStream\(/)).toEqual([READS, THUMBNAIL]);
        expect(callers(/\.createSignedDownloadUrl\(/)).toEqual([READS]);
    });

    it('leave the read usecase only past the check of what may be served', () => {
        const code = codeOf(fs.readFileSync(READS, 'utf8'));
        const functions = code.split(/\n(?=(?:export )?(?:async )?function )/).slice(1);
        const nameOf = (body: string) => /function (\w+)/.exec(body)![1]!;
        const serving = functions.filter((body) => nameOf(body) !== 'streamOf' && /\bstreamOf\(ctx, |\.createSignedDownloadUrl\(|\bdownloadOf\(ctx, /.test(body));
        expect(serving.map(nameOf)).toEqual(['readAttachmentFile', 'downloadOf', 'readAttachmentContent']);
        // The two entry points ask first; `downloadOf` is given the row they narrowed (`storageKey: string`).
        const first = serving.map((body) => {
            const asked = body.indexOf('assertServable(');
            const served = body.search(/\bstreamOf\(ctx|\.createSignedDownloadUrl\(|return downloadOf\(ctx/);
            return [nameOf(body), asked >= 0 && asked < served];
        });
        expect(first).toEqual([
            ['readAttachmentFile', true],
            ['downloadOf', false],
            ['readAttachmentContent', true],
        ]);
        expect(functions.filter((body) => /\bdownloadOf\(/.test(body)).map(nameOf)).toEqual(['readAttachmentFile', 'downloadOf']);
        expect(serving[1]).toContain('storageKey: string');
    });

    it('reach the thumbnail job only for a clean image', () => {
        const code = codeOf(fs.readFileSync(THUMBNAIL, 'utf8'));
        const refusal = code.indexOf("file.check !== 'CLEAN'");
        expect([refusal > 0, refusal < code.indexOf('.readStream(')]).toEqual([true, true]);
    });
});
