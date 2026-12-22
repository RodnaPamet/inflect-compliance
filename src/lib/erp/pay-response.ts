import { jsonResponse } from '@/lib/api-response';

/** An answer that may name a wage (Inflect Business P23): kept by no browser and no proxy. */
export const payResponse = <T>(body: T, status = 200) => jsonResponse(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
