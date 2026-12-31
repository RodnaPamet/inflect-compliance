/**
 * Whose request fields a workspace reads: its own audit firm's, named ones
 * only. A workspace of no organization, or of one that is not an audit firm,
 * has none and its firm is never asked for them.
 */
const tenantFindUnique = jest.fn();
const fieldFindMany = jest.fn();
jest.mock('@/lib/prisma', () => ({
    __esModule: true,
    default: {
        tenant: { findUnique: (...a: unknown[]) => tenantFindUnique(...a) },
        auditFirmRequestField: { findMany: (...a: unknown[]) => fieldFindMany(...a) },
    },
}));

import { readFirmRequestFields, readOrganizationRequestFields } from '@/lib/audit-evidence-requests/firm-fields';

const stored = [
    {
        id: 'f1',
        slot: 1,
        fieldName: 'Site',
        values: [
            { id: 'v1', valueLabel: 'North', retiredAt: null },
            { id: 'v2', valueLabel: 'South', retiredAt: new Date('2026-01-01T00:00:00.000Z') },
        ],
    },
    { id: 'f2', slot: 2, fieldName: null, values: [{ id: 'v3', valueLabel: 'Old', retiredAt: null }] },
];
const site = {
    slot: 1,
    fieldId: 'f1',
    name: 'Site',
    values: [
        { id: 'v1', label: 'North', retired: false },
        { id: 'v2', label: 'South', retired: true },
    ],
};

beforeEach(() => {
    jest.clearAllMocks();
    fieldFindMany.mockResolvedValue(stored);
});

it('gives a workspace its own firm’s named fields, by slot', async () => {
    tenantFindUnique.mockResolvedValue({ organizationId: 'firm', organization: { productEdition: 'AUDIT' } });
    await expect(readFirmRequestFields('client-1')).resolves.toEqual([site]);
    expect(tenantFindUnique.mock.calls[0][0]).toMatchObject({ where: { id: 'client-1' } });
    expect(fieldFindMany.mock.calls[0][0]).toMatchObject({ where: { organizationId: 'firm' } });
});

it.each([
    ['an unknown workspace', null],
    ['a workspace of no organization', { organizationId: null, organization: null }],
    ['a workspace whose organization is not an audit firm', { organizationId: 'org', organization: { productEdition: 'COMPLIANCE' } }],
    ['a workspace whose organization cannot be read', { organizationId: 'org', organization: null }],
])('gives %s none, and reads no definition', async (_name, tenant) => {
    tenantFindUnique.mockResolvedValue(tenant);
    await expect(readFirmRequestFields('t')).resolves.toEqual([]);
    expect(fieldFindMany).not.toHaveBeenCalled();
});

it('shows the firm all three slots, an unnamed and a never saved one included', async () => {
    await expect(readOrganizationRequestFields('firm', { namedOnly: false })).resolves.toEqual([
        site,
        { slot: 2, fieldId: 'f2', name: null, values: [{ id: 'v3', label: 'Old', retired: false }] },
        { slot: 3, fieldId: null, name: null, values: [] },
    ]);
});
