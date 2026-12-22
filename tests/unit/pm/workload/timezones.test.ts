/**
 * The workload modules under different process time zones (Islestone module
 * A21b; Islestone's `tests/unit/domain/workload-timezones.test.ts`, sub-phase
 * 3.5b, same licensor): results byte-equal under five process time zones, each
 * in its own process. Capacity and allocation read no clock and no zone: this
 * test fails if a `Date` with a local reading ever enters them.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../../../..');
const TSX = require.resolve('tsx/cli');
const SCRIPT = path.join(ROOT, 'tests', 'helpers', 'pm-workload-under-tz.ts');
const ZONES = ['UTC', 'Europe/London', 'America/Sao_Paulo', 'Australia/Lord_Howe', 'Pacific/Apia'];

describe('the workload modules under five process time zones', () => {
    it('give byte-equal results', () => {
        const outputs = ZONES.map((tz) => {
            const out = execFileSync(process.execPath, [TSX, SCRIPT], { env: { ...process.env, TZ: tz }, cwd: ROOT, encoding: 'utf8', timeout: 60_000 });
            const parsed = JSON.parse(out) as { tz: string; result: unknown };
            return { tz: parsed.tz, result: JSON.stringify(parsed.result) };
        });
        expect(outputs.map((o) => o.tz)).toEqual(ZONES);
        expect(outputs[0]!.result.length).toBeGreaterThan(1000);
        expect(new Set(outputs.map((o) => o.result)).size).toBe(1);
    }, 180_000);
});
