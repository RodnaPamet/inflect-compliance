/**
 * The form of a new organization: what it sends, and that a refused or invalid
 * short name keeps the person on the form with the reason.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const push = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));

const refreshClaims = jest.fn(async () => undefined);
jest.mock('@/lib/auth/refresh-session-claims', () => ({ refreshSessionClaims: () => refreshClaims() }));

import { NewOrganizationForm } from '@/app/tenants/new-organization/NewOrganizationForm';

const en = jest.requireActual('../../messages/en.json') as {
    tenants: { newOrganization: Record<string, string> };
    org: { newTenant: Record<string, string> };
};
const fetchMock = jest.fn();
const realFetch = global.fetch;
beforeEach(() => {
    fetchMock.mockReset();
    refreshClaims.mockClear();
    global.fetch = fetchMock as unknown as typeof fetch;
});
afterAll(() => {
    global.fetch = realFetch;
});

const fill = (name: string, slug: string) => {
    render(<NewOrganizationForm />);
    const [nameField, slugField] = screen.getAllByRole('textbox');
    fireEvent.change(nameField, { target: { value: name } });
    fireEvent.change(slugField, { target: { value: slug } });
    fireEvent.click(screen.getByRole('button', { name: en.tenants.newOrganization.create }));
};

it('sends the name and the lowercased short name, renews the session and opens it', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 201 });
    fill(' Example Audit ', 'Example-audit');
    await waitFor(() => expect(push).toHaveBeenCalledWith('/org/example-audit'));
    expect(refreshClaims).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/org');
    expect(JSON.parse(init.body)).toEqual({ name: 'Example Audit', slug: 'example-audit' });
});

it.each([
    [409, 'taken'],
    [500, 'failed'],
])('says why on a %s, and lets the person try again', async (status, key) => {
    fetchMock.mockResolvedValue({ ok: false, status });
    fill('Example Audit', 'example-audit');
    expect(await screen.findByRole('alert')).toHaveTextContent(en.tenants.newOrganization[key]);
    expect(screen.getByRole('button', { name: en.tenants.newOrganization.create })).toBeEnabled();
    expect(refreshClaims).not.toHaveBeenCalled();
});

it('sends nothing for a short name the server would refuse', () => {
    fill('Example Audit', 'example--audit');
    expect(screen.getByText(en.org.newTenant.slugInvalid)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
});
