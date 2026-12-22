/**
 * The forecasting module under different process time zones (Islestone module
 * A23a; Islestone's `tests/unit/domain/forecast-timezones.test.ts`, same
 * licensor): byte-equal answers in eight zones, each in its own process. The
 * module reads no clock and no zone: this test fails if a `Date` with a local
 * reading ever enters the forecast, its seed or the back-test.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../../../..');
const TSX = require.resolve('tsx/cli');
const SCRIPT = path.join(ROOT, 'tests', 'helpers', 'pm-forecast-under-tz.ts');
/** No daylight saving, both hemispheres' daylight saving (the history crosses every 2026 change), a half-hour one, UTC+14. */
const ZONES = ['UTC', 'Europe/Sofia', 'America/New_York', 'America/Sao_Paulo', 'America/Santiago', 'Australia/Sydney', 'Australia/Lord_Howe', 'Pacific/Kiritimati'];

describe('the forecasting module under eight process time zones', () => {
    it('gives byte-equal answers', () => {
        const outputs = ZONES.map((tz) => {
            const out = execFileSync(process.execPath, [TSX, SCRIPT], { env: { ...process.env, TZ: tz }, cwd: ROOT, encoding: 'utf8', timeout: 60_000 });
            const parsed = JSON.parse(out) as { tz: string; result: { outcome: { refused: unknown } } };
            return { tz: parsed.tz, refused: parsed.result.outcome.refused, result: JSON.stringify(parsed.result) };
        });
        expect(outputs.map((o) => [o.tz, o.refused])).toEqual(ZONES.map((tz) => [tz, null]));
        expect(outputs[0]!.result.length).toBeGreaterThan(1000);
        expect(new Set(outputs.map((o) => o.result)).size).toBe(1);
    }, 180_000);
});
