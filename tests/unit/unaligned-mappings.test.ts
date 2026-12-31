/**
 * `findUnalignedMappings` says what a coverage panel leaves out into NIS2 only
 * when the workspace holds a control one of those mappings starts from. The
 * database half is `tests/integration/evidence-gap-scenarios.test.ts`; here, the
 * question it asks: every spelling of the code, both rows of the framework, one
 * bounded read, and no second read when there is nothing to ask.
 */
import type { PrismaTx } from '@/lib/db-context';
import { MAPPING_EDGE_CAP } from '@/lib/mapping-edge-cap';
import { ISO27001_FAMILY_URN } from '@/app-layer/domain/framework-representation';
import { NIS2_FAMILY_URN } from '@/app-layer/domain/mapping-report-alignment';
import { findUnalignedMappings } from '@/app-layer/services/unaligned-mappings';
import { makeRequestContext } from '../helpers/make-context';

const edge = (code: string, key: string, sourceUrn: string | null) => ({ sourceRequirement: { code, framework: { key, sourceUrn } } });

async function ask(into: ReturnType<typeof edge>[], held: { id: string } | null, codes = ['Art.21(2)(a)']) {
    const mappings = jest.fn().mockResolvedValue(into);
    const links = jest.fn().mockResolvedValue(held);
    const db = { requirementMapping: { findMany: mappings }, controlRequirementLink: { findFirst: links } } as unknown as PrismaTx;
    const nis2 = { key: 'NIS2', sourceUrn: NIS2_FAMILY_URN };
    const { thisFramework } = await findUnalignedMappings(
        db, makeRequestContext('OWNER'), nis2, codes.map((code) => ({ code })), ['r-1'], new Date('2026-12-01T00:00:00Z'),
    );
    return { thisFramework, mappings, links };
}

it('says so only when a control is held on a requirement those mappings start from', async () => {
    const into = [edge('A.5.15', 'ISO27001-2022', ISO27001_FAMILY_URN), edge('Art.5', 'OWN', null)];
    expect((await ask(into, { id: 'link' })).thisFramework).toBe(true);
    const none = await ask(into, null);
    expect(none.thisFramework).toBe(false);
    expect(none.mappings.mock.calls[0][0].take).toBe(MAPPING_EDGE_CAP + 1);
    // Both spellings, and the older rows that carry no urn.
    expect(none.links).toHaveBeenCalledTimes(1);
    expect(none.links.mock.calls[0][0].where).toMatchObject({
        control: { deletedAt: null },
        requirement: {
            OR: [
                { code: { in: ['A.5.15', '5.15'] }, framework: { OR: [{ sourceUrn: ISO27001_FAMILY_URN }, { sourceUrn: null, key: { in: ['ISO27001'] } }] } },
                { code: { in: ['Art.5'] }, framework: { OR: [{ sourceUrn: 'key:OWN' }, { sourceUrn: null, key: { in: ['OWN'] } }] } },
            ],
        },
    });
});

it('asks for no control when no mapping lands here, and reads nothing for a framework whose codes agree', async () => {
    const noMapping = await ask([], { id: 'link' });
    expect([noMapping.thisFramework, noMapping.links.mock.calls.length]).toEqual([false, 0]);
    const aligned = await ask([], { id: 'link' }, ['P.1']);
    expect([aligned.thisFramework, aligned.mappings.mock.calls.length]).toEqual([false, 0]);
});

it('does not claim that nothing is left out when the read was cut', async () => {
    const many = Array.from({ length: MAPPING_EDGE_CAP + 1 }, (_, i) => edge(`X.${i}`, 'OWN', null));
    expect((await ask(many, null)).thisFramework).toBe(true);
});
