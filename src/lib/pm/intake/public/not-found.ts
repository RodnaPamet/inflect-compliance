/**
 * The one answer of the PM module's public intake surface (Islestone module
 * A9b; Islestone's `publicFormNotFound`, same licensor): an unknown form, a
 * members' form, an archived one, a workspace without PM and a closed
 * deployment all read as this 404, word for word, so a link tells nobody
 * which of them it met.
 */
import { notFound, type AppError } from '@/lib/errors/types';

export function publicFormNotFound(): AppError {
    return notFound('Form not found');
}
