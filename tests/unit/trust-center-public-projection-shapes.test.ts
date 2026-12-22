/**
 * How the public trust-center read projects its stored JSON lists: a value
 * that is not a list publishes nothing, an entry missing its key, label or
 * link is left out, and a framework's badge is published only when stored.
 */
jest.mock('@/lib/prisma', () => ({
    prisma: { trustCenter: { findFirst: jest.fn() } },
}));

import { getPublicTrustCenter } from '@/lib/trust-center/public';
import { prisma } from '@/lib/prisma';

const findFirst = prisma.trustCenter.findFirst as unknown as jest.Mock;
const UPDATED = new Date('2026-11-02T10:00:00.000Z');

function rowWith(publishedFrameworks: unknown, publishedDocuments: unknown) {
    return {
        slug: 'acme',
        displayName: 'Acme Ltd',
        tagline: null,
        publishedFrameworks,
        postureSummary: null,
        publishedDocuments,
        securityContact: 'security@example.com',
        indexable: false,
        updatedAt: UPDATED,
    };
}

beforeEach(() => {
    findFirst.mockReset();
});

it('answers null for a slug with no enabled trust center', async () => {
    findFirst.mockResolvedValue(null);
    await expect(getPublicTrustCenter('nobody')).resolves.toBeNull();
});

it('publishes no frameworks or documents when the stored values are not lists', async () => {
    findFirst.mockResolvedValue(rowWith({ key: 'iso27001' }, 'https://example.com/a.pdf'));
    const tc = await getPublicTrustCenter('acme');
    expect(tc).toEqual({
        slug: 'acme',
        displayName: 'Acme Ltd',
        tagline: null,
        publishedFrameworks: [],
        postureSummary: null,
        publishedDocuments: [],
        securityContact: 'security@example.com',
        indexable: false,
        updatedAt: UPDATED,
    });
});

it('publishes a framework with its badge as text, and drops entries missing a key or a status', async () => {
    findFirst.mockResolvedValue(
        rowWith(
            [
                { key: 'iso27001', statusLabel: 'Certified', badge: 2025 },
                { key: 'soc2', statusLabel: 'In progress' },
                { statusLabel: 'No key' },
                { key: 'nis2' },
                null,
                'not-an-object',
            ],
            [],
        ),
    );
    const tc = await getPublicTrustCenter('acme');
    expect(tc?.publishedFrameworks).toEqual([
        { key: 'iso27001', statusLabel: 'Certified', badge: '2025' },
        { key: 'soc2', statusLabel: 'In progress', badge: undefined },
    ]);
});

it('drops a document missing its label or its link', async () => {
    findFirst.mockResolvedValue(
        rowWith(
            [],
            [
                { label: 'Security overview', url: 'https://example.com/overview.pdf' },
                { url: 'https://example.com/no-label.pdf' },
                { label: 'No link' },
                0,
            ],
        ),
    );
    const tc = await getPublicTrustCenter('acme');
    expect(tc?.publishedDocuments).toEqual([
        { label: 'Security overview', url: 'https://example.com/overview.pdf' },
    ]);
});
