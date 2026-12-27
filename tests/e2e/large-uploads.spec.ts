/**
 * A file as large as the pages promise really arrives.
 *
 * Every `/api` request passes the middleware, and the framework hands a route
 * only so much of a body that did. That limit was 10 MB while the evidence page
 * promised 25, and nothing short of the built server shows it: a unit test
 * builds its own request, which nobody cuts.
 */
import { test, expect } from './fixtures';

const MB = 1024 * 1024;
const csv = (bytes: number) => ({
    name: `ledger-${bytes}.csv`,
    mimeType: 'text/csv',
    buffer: Buffer.concat([Buffer.from('account,amount\n'), Buffer.alloc(bytes - 15, '1')]),
});

test('evidence files up to 25 MB are stored whole, and a larger one is refused by name', async ({ authedPage, isolatedTenant }) => {
    const url = `/api/t/${isolatedTenant.tenantSlug}/evidence/uploads`;
    for (const bytes of [9 * MB, 12 * MB, 25 * MB]) {
        const res = await authedPage.request.post(url, { multipart: { file: csv(bytes) }, timeout: 60_000 });
        expect(res.status(), `${bytes} bytes: ${await res.text()}`).toBe(201);
    }
    const over = await authedPage.request.post(url, { multipart: { file: csv(26 * MB + 1) }, timeout: 60_000 });
    expect(over.status()).toBe(400);
    expect(await over.text()).toContain('FILE_TOO_LARGE');
});
