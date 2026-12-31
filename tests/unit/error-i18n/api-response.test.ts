/**
 * `withApiErrorHandling` sends an error's message in the reader's language
 * (#5996, owner decision 2026-11-29: people only). The language is the cookie
 * the pages read; a caller without it (an API key, an agent) gets English.
 */
jest.mock('@/data/error-i18n/bg', () => ({
    BG_ERROR_SENTENCES: {
        'Control not found': 'Контролата не е намерена',
    },
}));

import { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { notFound } from '@/lib/errors/types';

const handler = withApiErrorHandling(async () => {
    throw notFound('Control not found');
});

function request(headers?: Record<string, string>): NextRequest {
    return new NextRequest(new URL('/api/t/acme/controls/c1', 'http://localhost:3000'), { headers });
}

async function messageOf(res: Response): Promise<{ code: string; message: string }> {
    const body = (await res.json()) as { error: { code: string; message: string } };
    return body.error;
}

describe('an API error in the reader’s language', () => {
    it('is Bulgarian for a reader whose language is Bulgarian, with the code unchanged', async () => {
        const res = await handler(request({ cookie: 'inflect_locale=bg' }), {});
        expect(res.status).toBe(404);
        expect(await messageOf(res)).toEqual(expect.objectContaining({ code: 'NOT_FOUND', message: 'Контролата не е намерена' }));
    });

    it('stays English for a caller with no language cookie, as an integration is', async () => {
        const res = await handler(request({ authorization: 'Bearer iflk_test' }), {});
        expect((await messageOf(res)).message).toBe('Control not found');
    });

    it('stays English for an English reader', async () => {
        const res = await handler(request({ cookie: 'inflect_locale=en' }), {});
        expect((await messageOf(res)).message).toBe('Control not found');
    });
});


describe('an error body a route answers itself', () => {
    const answering = (status: number) =>
        withApiErrorHandling(async () =>
            jsonResponse({ error: 'Control not found', remaining: 2 }, { status }),
        );

    it('has its sentence in the reader’s language, and every other field as written', async () => {
        const res = await answering(404)(request({ cookie: 'inflect_locale=bg' }), {});
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({ error: 'Контролата не е намерена', remaining: 2 });
    });

    it('is left alone when it is not an error response', async () => {
        const res = await answering(200)(request({ cookie: 'inflect_locale=bg' }), {});
        expect(await res.json()).toEqual({ error: 'Control not found', remaining: 2 });
    });

    it('stays English for a caller with no language cookie', async () => {
        const res = await answering(400)(request(), {});
        expect(await res.json()).toEqual({ error: 'Control not found', remaining: 2 });
    });

    it('is unchanged outside a wrapped request, where no language is known', async () => {
        const res = jsonResponse({ error: 'Control not found' }, { status: 404 });
        expect(await res.json()).toEqual({ error: 'Control not found' });
    });
});
