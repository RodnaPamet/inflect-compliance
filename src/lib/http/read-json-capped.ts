/**
 * A JSON request body, refused (413) once it is over `maxBytes`.
 *
 * Neither refusal repeats the parser's own message: it quotes the start of the
 * body, and an error's message reaches the log, the trace and the error report.
 */
import { AppError, badRequest } from '@/lib/errors/types';
import { readCappedBody } from './read-capped-body';

export async function readJsonCapped(req: Request, maxBytes: number): Promise<unknown> {
    const read = await readCappedBody(req, maxBytes);
    if (!read.ok) throw new AppError('This request is too large.', 'PAYLOAD_TOO_LARGE', 413, true, { reason: 'REQUEST_TOO_LARGE' });
    try {
        return JSON.parse(read.body);
    } catch {
        throw badRequest('Invalid JSON payload');
    }
}
