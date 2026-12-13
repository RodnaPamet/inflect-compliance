/**
 * The Agent 365 telemetry opt-in and its outbox each have ONE writer (#6338).
 *
 * The opt-in (`TenantSecuritySettings.agent365Telemetry*`) is the OWNER's
 * acknowledgement that run content goes to their Microsoft tenant. A second
 * writer could turn it on without the acknowledgement, or without the owner,
 * and the database CHECK holds only that an enabled switch names somebody.
 *
 * The outbox (`Agent365TelemetryExport`) is INSERTED by the
 * `agent365_telemetry_enqueue()` trigger alone (app_user holds no INSERT);
 * the setting usecase cancels pending rows when the opt-in goes off, and the
 * exporter claims and settles them. Raw SQL is a second path, and is checked too.
 *
 * Named for the invariant, not the step.
 */
import { readFileSync } from 'fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const SETTING_SEAMS = ['src/app-layer/usecases/agent-365-telemetry-setting.ts'];
const OUTBOX_SEAMS = [
    'src/app-layer/usecases/agent-365-telemetry-setting.ts',
    'src/app-layer/usecases/agent-365-telemetry-export.ts',
];

const SETTINGS_WRITE =
    /\btenantSecuritySettings\s*\.\s*(create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert)\s*\(/;
const NAMES_OPT_IN = /\bagent365Telemetry(Enabled|AcknowledgedAt|AcknowledgedByUserId)\b/;
const RAW_SETTING_WRITE = /"agent365Telemetry(Enabled|AcknowledgedAt|AcknowledgedByUserId)"\s*=/;

const OUTBOX_WRITE =
    /\bagent365TelemetryExport\s*\.\s*(create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany)\s*\(/;
const RAW_OUTBOX_WRITE = /\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?Agent365TelemetryExport"?/i;

function codeOnly(src: string): string {
    return codeOf(src)
        .split('\n')
        .map((l) => codeOf(l))
        .join('\n');
}

describe('Agent 365 telemetry writes have one seam each', () => {
    const sources = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] });
    const code = new Map(sources.map((abs) => [repoRelative(abs), codeOnly(readFileSync(abs, 'utf8'))]));

    it('scans a real population', () => {
        expect(sources.length).toBeGreaterThan(500);
        for (const seam of [...SETTING_SEAMS, ...OUTBOX_SEAMS]) expect([...code.keys()]).toContain(seam);
    });

    it('writes the opt-in in the setting usecase only', () => {
        const writers = [...code.entries()]
            .filter(([, c]) => (SETTINGS_WRITE.test(c) && NAMES_OPT_IN.test(c)) || RAW_SETTING_WRITE.test(c))
            .map(([f]) => f);
        expect(writers.sort()).toEqual([...SETTING_SEAMS].sort());
    });

    it('writes the outbox in the setting usecase and the exporter only', () => {
        const writers = [...code.entries()]
            .filter(([, c]) => OUTBOX_WRITE.test(c) || RAW_OUTBOX_WRITE.test(c))
            .map(([f]) => f);
        expect(writers.sort()).toEqual([...OUTBOX_SEAMS].sort());
    });

    it('the detectors fire on a planted writer, and not on a read', () => {
        expect(SETTINGS_WRITE.test('await db.tenantSecuritySettings.upsert({ where })')).toBe(true);
        expect(NAMES_OPT_IN.test('data: { agent365TelemetryEnabled: true }')).toBe(true);
        expect(RAW_SETTING_WRITE.test('SET "agent365TelemetryEnabled" = true')).toBe(true);
        expect(OUTBOX_WRITE.test('await tx . agent365TelemetryExport . updateMany ({ where })')).toBe(true);
        expect(RAW_OUTBOX_WRITE.test('UPDATE "Agent365TelemetryExport" SET status = 1')).toBe(true);
        expect(OUTBOX_WRITE.test('await db.agent365TelemetryExport.count({ where })')).toBe(false);
        expect(SETTINGS_WRITE.test('await db.tenantSecuritySettings.findUnique({ where })')).toBe(false);
    });
});
