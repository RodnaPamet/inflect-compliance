/**
 * `POST /api/mcp/token` takes RFC 8693's form-encoded request as well as the
 * JSON body it always took (#6120): a stock OAuth client that found the
 * endpoint through the authorization-server metadata sends the form.
 */
const mockExchange = jest.fn(async (..._a: unknown[]) => ({
    token: 'ifxt_test',
    expiresInSeconds: 300,
    audience: ['list_risks'],
    agentId: null,
}));
jest.mock('@/lib/mcp/auth', () => ({ exchangeMcpToken: (...a: unknown[]) => mockExchange(...a) }));

import { NextRequest } from 'next/server';

import { POST } from '@/app/api/mcp/token/route';
import { TOKEN_EXCHANGE_GRANT_TYPE } from '@/lib/mcp/token-exchange';

function post(body: string, contentType: string): NextRequest {
    return new NextRequest('http://localhost/api/mcp/token', {
        method: 'POST',
        headers: { 'content-type': contentType },
        body,
    });
}

beforeEach(() => mockExchange.mockClear());

describe('the token endpoint', () => {
    it('takes the form encoding, with audience repeated and expires_in as a number', async () => {
        const form = new URLSearchParams();
        form.set('grant_type', TOKEN_EXCHANGE_GRANT_TYPE);
        form.set('subject_token', 'iflk_secret');
        form.append('audience', 'list_risks');
        form.append('audience', 'list_controls');
        form.set('expires_in', '120');

        const res = await POST(post(form.toString(), 'application/x-www-form-urlencoded; charset=utf-8'), {});

        expect(res.status).toBe(200);
        expect(mockExchange).toHaveBeenCalledWith(
            'iflk_secret',
            { audience: ['list_risks', 'list_controls'], expiresIn: 120 },
            expect.anything(),
            expect.anything(),
        );
        expect(await res.json()).toEqual(expect.objectContaining({ access_token: 'ifxt_test', token_type: 'Bearer' }));
    });

    it('still takes the JSON body', async () => {
        const res = await POST(
            post(JSON.stringify({ grant_type: TOKEN_EXCHANGE_GRANT_TYPE, subject_token: 'iflk_secret', audience: 'list_risks' }), 'application/json'),
            {},
        );
        expect(res.status).toBe(200);
        expect(mockExchange).toHaveBeenCalledWith('iflk_secret', { audience: ['list_risks'], expiresIn: undefined }, expect.anything(), expect.anything());
    });

    it('refuses a form with the wrong grant type, as it refuses the JSON', async () => {
        const form = new URLSearchParams({ grant_type: 'client_credentials', subject_token: 'iflk_secret', audience: 'list_risks' });
        const res = await POST(post(form.toString(), 'application/x-www-form-urlencoded'), {});
        expect(res.status).toBe(400);
        expect(mockExchange).not.toHaveBeenCalled();
    });

    it('refuses an expires_in that is not a whole number', async () => {
        const form = new URLSearchParams({ grant_type: TOKEN_EXCHANGE_GRANT_TYPE, subject_token: 'iflk_secret', audience: 'list_risks', expires_in: '1e3' });
        const res = await POST(post(form.toString(), 'application/x-www-form-urlencoded'), {});
        expect(res.status).toBe(400);
    });
});
