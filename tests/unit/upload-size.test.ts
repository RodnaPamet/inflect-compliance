/**
 * The largest file one upload request carries, held to one number by every
 * party that decides it: the framework's body limit, the pages, the routes and
 * the virus scan.
 *
 * The framework's limit was unset, so it was 10 MB: a longer body was cut
 * short without an error, and every file between 10 MB and the 25 MB the
 * evidence page promises failed to upload. The browser proof is in
 * `tests/e2e/large-uploads.spec.ts`; this holds the numbers together.
 */
import { AV_SCAN_MAX_BYTES } from '@/app-layer/services/file-scan';
import { uploadLimits } from '@/app-layer/services/file-safety';
import { readUploadForm } from '@/lib/http/read-upload-form';
import {
    MAX_UPLOAD_FILE_BYTES,
    MAX_UPLOAD_REQUEST_BYTES,
    PROXY_BODY_BYTES,
} from '@/lib/upload-size';

const upload = (bytes: number, headers?: Record<string, string>) => {
    const form = new FormData();
    form.set('title', 'Ledger');
    form.set('file', new File([new Uint8Array(bytes)], 'ledger.csv', { type: 'text/csv' }));
    return new Request('https://app.test/upload', { method: 'POST', body: form, headers });
};
const TOO_LARGE = { status: 400, message: 'FILE_TOO_LARGE', details: { maxBytes: MAX_UPLOAD_FILE_BYTES } };

describe('one number for an upload', () => {
    it('the framework passes on more than the largest request a route accepts', () => {
        // The built config, not its source: what `next start` reads.
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const config = require('../../next.config.js') as { experimental: { proxyClientMaxBodySize?: number } };
        expect(config.experimental.proxyClientMaxBodySize).toBe(PROXY_BODY_BYTES);
        expect(PROXY_BODY_BYTES).toBeGreaterThan(MAX_UPLOAD_REQUEST_BYTES);
        expect(MAX_UPLOAD_REQUEST_BYTES).toBeGreaterThan(MAX_UPLOAD_FILE_BYTES);
    });

    it('no file is accepted that the virus scan would skip', () => {
        expect(MAX_UPLOAD_FILE_BYTES).toBeLessThanOrEqual(AV_SCAN_MAX_BYTES);
    });

    it('a client is told the size that works, not the deployment’s higher ceiling', () => {
        expect(uploadLimits().maxBytes).toBe(MAX_UPLOAD_FILE_BYTES);
    });
});

describe('readUploadForm', () => {
    it('reads a file and its fields', async () => {
        const form = await readUploadForm(upload(1024));
        expect(form.get('title')).toBe('Ledger');
        expect((form.get('file') as File).size).toBe(1024);
    });

    it('refuses by the declared length, before the body is read', async () => {
        const req = upload(16, { 'content-length': String(MAX_UPLOAD_REQUEST_BYTES + 1) });
        await expect(readUploadForm(req)).rejects.toMatchObject(TOO_LARGE);
        expect(req.bodyUsed).toBe(false);
    });

    it('refuses a file over the limit whose request declared nothing', async () => {
        await expect(readUploadForm(upload(MAX_UPLOAD_FILE_BYTES + 1))).rejects.toMatchObject(TOO_LARGE);
        const largest = await readUploadForm(upload(MAX_UPLOAD_FILE_BYTES));
        expect((largest.get('file') as File).size).toBe(MAX_UPLOAD_FILE_BYTES);
    });

    it('answers a body cut short as a refusal, never a server error', async () => {
        const req = new Request('https://app.test/upload', {
            method: 'POST',
            headers: { 'content-type': 'multipart/form-data; boundary=x' },
            body: '--x\r\nContent-Disposition: form-data; name="file"; filename="a.csv"\r\n\r\ncut',
        });
        await expect(readUploadForm(req)).rejects.toMatchObject({ status: 400, details: { reason: 'UPLOAD_NOT_READ' } });
    });
});
