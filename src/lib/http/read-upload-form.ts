/**
 * Reads a multipart upload, or refuses it by name.
 *
 * `req.formData()` alone answers an oversized upload with a parse failure, a
 * 500 that tells the person nothing, because the framework has already cut the
 * body short (`src/lib/upload-size.ts`). So the declared length is asked first,
 * then each file's own size, and a body that still does not parse is a 400.
 *
 * The code is the message, as the rest of the upload path sends it
 * (`services/scanned-upload.ts`), so every page words it the way it already does.
 */
import { badRequest } from '@/lib/errors/types';
import { MAX_UPLOAD_FILE_BYTES, MAX_UPLOAD_REQUEST_BYTES } from '@/lib/upload-size';

const tooLarge = () => badRequest('FILE_TOO_LARGE', { maxBytes: MAX_UPLOAD_FILE_BYTES });

export async function readUploadForm(req: Request): Promise<FormData> {
    const declared = Number(req.headers.get('content-length') ?? '0');
    if (Number.isFinite(declared) && declared > MAX_UPLOAD_REQUEST_BYTES) throw tooLarge();
    let form: FormData;
    try {
        form = await req.formData();
    } catch {
        throw badRequest('The upload could not be read. Send it again.', { reason: 'UPLOAD_NOT_READ' });
    }
    for (const value of form.values()) {
        if (typeof value !== 'string' && value.size > MAX_UPLOAD_FILE_BYTES) throw tooLarge();
    }
    return form;
}
