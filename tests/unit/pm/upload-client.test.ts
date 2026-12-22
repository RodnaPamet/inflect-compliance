/**
 * What the upload hook reads from tus (Islestone module A31c; Islestone's
 * `tests/unit/files/attachment-web.test.ts`, sub-phase 4.4b, same licensor):
 * the server's sentence for a refusal, the finished upload's id, and which
 * failures are worth sending again.
 */
import { refusalOf, shouldRetry, uploadIdOf } from '@/components/pm/work-items/data/use-uploads';
import { extensionOf } from '@/components/pm/work-items/attachments/AttachmentList';
import { fileReadPath } from '@/lib/pm/files/attachments';

const answered = (status: number, body: string) => ({ originalResponse: { getStatus: () => status, getBody: () => body } });
const envelope = (message: string) => JSON.stringify({ error: { code: 'CONFLICT', message } });

describe('a refusal', () => {
    it("carries the server's sentence, or only its status when the body is not the API's", () => {
        expect(refusalOf(answered(409, envelope('Attachments are turned off in this workspace.')))).toEqual({ status: 409, message: 'Attachments are turned off in this workspace.' });
        expect(refusalOf(answered(413, '<html>413 Request Entity Too Large</html>'))).toEqual({ status: 413, message: null });
        expect(refusalOf(answered(500, envelope('  ')))).toEqual({ status: 500, message: null });
        expect(refusalOf(new Error('the network went away'))).toBeNull();
        expect(refusalOf({ originalResponse: null })).toBeNull();
    });

    it('is not sent again where the server meant it', () => {
        expect([400, 403, 404, 413, 415].map((status) => shouldRetry({ status, message: null }))).toEqual([false, false, false, false, false]);
        expect(shouldRetry({ status: 409, message: 'At most 200 files can be attached here.' })).toBe(false);
    });

    it('is sent again after no answer, a lock, an offset to settle, a limit, or a failure', () => {
        expect(shouldRetry(null)).toBe(true);
        expect([409, 423, 429, 500, 503].map((status) => shouldRetry({ status, message: null }))).toEqual([true, true, true, true, true]);
    });
});

describe("a finished upload's id", () => {
    it('is the last segment of its address', () => {
        expect(uploadIdOf('https://app.test/api/t/acme/pm/uploads/up%201/?x=1')).toBe('up 1');
        expect(uploadIdOf(undefined)).toBeNull();
    });
});

describe('a row', () => {
    it('shows the extension in capitals, or nothing', () => {
        expect(['report.final.docx', 'README', '.env', 'trailing.', 'a.superlong'].map(extensionOf)).toEqual(['DOCX', '', '', '', 'SUPER']);
    });

    it("reads its bytes from the module's own route", () => {
        expect(fileReadPath('a/1', 'thumbnail')).toBe('/pm/files/a%2F1?as=thumbnail');
    });
});
