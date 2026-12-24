/**
 * Which scan an estate's health reads as "latest" when scans tie on the moment
 * they count from: the later ingestion wins, and with both times equal the
 * larger scan id wins, so the answer never depends on the order passed in.
 */
import { computeEstateHealth, type EstateDeclaration, type EstateScanInput } from '@/lib/agentic/harness-estate-health';

const NOW = new Date('2026-12-20T12:00:00.000Z');

const ESTATE: EstateDeclaration = {
    id: 'estate-1',
    name: 'Finance estate',
    scannerAgentId: 'agent-scanner',
    scannerName: 'Scanner',
    scannerLive: true,
    cadenceHours: 24,
    sources: [{ kind: 'mcp', owner: { userId: 'user-elena', name: 'Elena', active: true } }],
};

function scan(id: string, asOf: string, ingestedAt: string): EstateScanInput {
    return {
        id,
        scanRef: `ref-${id}`,
        asOf,
        ingestedAt,
        complete: true,
        agentCount: 1,
        sources: [{ kind: 'mcp', status: 'COMPLETE', rows: 1, reason: null }],
    };
}

describe('computeEstateHealth ordering ties', () => {
    it('prefers the later ingestion when two scans count from the same moment', () => {
        const earlier = scan('s-1', '2026-12-20T08:00:00.000Z', '2026-12-20T09:00:00.000Z');
        const later = scan('s-2', '2026-12-20T08:00:00.000Z', '2026-12-20T10:00:00.000Z');
        for (const scans of [[earlier, later], [later, earlier]]) {
            const row = computeEstateHealth(ESTATE, scans, NOW);
            expect(row.latest?.scanId).toBe('s-2');
            expect(row.lastComplete?.scanId).toBe('s-2');
        }
    });

    it('prefers the larger id when both times are equal', () => {
        const a = scan('s-a', '2026-12-20T08:00:00.000Z', '2026-12-20T09:00:00.000Z');
        const b = scan('s-b', '2026-12-20T08:00:00.000Z', '2026-12-20T09:00:00.000Z');
        const twin = scan('s-b', '2026-12-20T08:00:00.000Z', '2026-12-20T09:00:00.000Z');
        for (const scans of [[a, b], [b, a], [b, twin, a]]) {
            const row = computeEstateHealth(ESTATE, scans, NOW);
            expect(row.latest?.scanId).toBe('s-b');
            expect(row.status).toBe('FRESH');
        }
    });
});
