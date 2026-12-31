/**
 * `GET /users/assignable?seatsOf=` names a module that is bought by the seat (#6939), and
 * nothing else: a word it does not know is refused, never answered as if it was not there.
 */
import { NextRequest } from 'next/server';

jest.mock('@/app-layer/context', () => ({ getTenantCtx: jest.fn(async () => ({ tenantId: 't1' })) }));
jest.mock('@/app-layer/usecases/tenant-admin', () => ({ listAssignableUsers: jest.fn(async () => []) }));

import { listAssignableUsers } from '@/app-layer/usecases/tenant-admin';
import { GET } from '@/app/api/t/[tenantSlug]/users/assignable/route';

const ask = (query: string) =>
    GET(new NextRequest(new URL(`https://x.test/api/t/acme/users/assignable${query}`)) as never, {
        params: Promise.resolve({ tenantSlug: 'acme' }),
    } as never);

it.each(['CRM', 'ERP'])('passes %s on', async (seatsOf) => {
    expect((await ask(`?seatsOf=${seatsOf}`)).status).toBe(200);
    expect(listAssignableUsers).toHaveBeenLastCalledWith({ tenantId: 't1' }, expect.objectContaining({ seatsOf }));
});

it('refuses a module it does not know', async () => {
    jest.mocked(listAssignableUsers).mockClear();
    expect((await ask('?seatsOf=crm')).status).toBe(400);
    expect(listAssignableUsers).not.toHaveBeenCalled();
});
