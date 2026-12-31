/**
 * The files bucket's own check (`scripts/file-store-probe.ts`), run against a
 * store that answers as strictly as the real one may: it verifies presigned
 * signatures and answers CORS preflights.
 *
 * The check's word is what an owner turns the bucket on by, so each fault is
 * planted here and must be named by its own step. The log is public, so what it
 * prints is held too.
 */
import { resetStorageProvider } from '@/lib/storage';
import { PROBE_PREFIX, run } from '../../scripts/file-store-probe';
import { startS3StandIn, type S3StandIn } from '../helpers/s3-stand-in';

const NAMES = ['STORAGE_PROVIDER', 'S3_BUCKET', 'S3_ENDPOINT', 'S3_REGION', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'APP_URL', 'APP_HOSTS', 'AUDIT_EDITION_HOSTS'];
const SITES = ['https://app.inflect.bg', 'https://audit.infleqt.io'];
const saved = NAMES.map((name) => [name, process.env[name]] as const);
let store: S3StandIn;

beforeEach(async () => {
    store = await startS3StandIn('files');
    store.cors = { origins: [...SITES], methods: ['PUT'] };
    store.objects.set('tenants/t1/evidence/2026/12/kept', { size: 10 });
    // Production still writes to its own disk: the check must not care.
    Object.assign(process.env, {
        STORAGE_PROVIDER: 'local', S3_BUCKET: 'files', S3_ENDPOINT: store.url, S3_REGION: 'auto', S3_ACCESS_KEY_ID: 'KEY-ID-VALUE', S3_SECRET_ACCESS_KEY: 'secret',
        APP_URL: 'https://app.inflect.bg', APP_HOSTS: 'app.inflect.bg', AUDIT_EDITION_HOSTS: 'audit.infleqt.io',
    });
    resetStorageProvider();
});
afterEach(async () => {
    await store.close();
    for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
});

async function probe(): Promise<{ code: number; lines: string[]; failed: string[] }> {
    const lines: string[] = [];
    const code = await run((line) => lines.push(line));
    return { code, lines, failed: lines.filter((l) => l.includes(' FAIL ')).map((l) => l.replace(/^\[file-store-probe\] FAIL /, '')) };
}

it('passes every step on a bucket set up as the runbook says, and leaves nothing of its own behind', async () => {
    store.objects.set(`${PROBE_PREFIX}interrupted-run/small`, { size: 1 });
    const { code, lines, failed } = await probe();
    expect(failed).toEqual([]);
    expect(code).toBe(0);
    expect(lines[lines.length - 1]).toBe('[file-store-probe] RESULT: the bucket works (16 of 16 steps)');
    expect([...store.objects.keys()]).toEqual(['tenants/t1/evidence/2026/12/kept']);
    expect(store.openUploads.size).toBe(0);
    const written = store.seen.filter((r) => ['PUT', 'POST', 'DELETE'].includes(r.method));
    expect(written.length).toBeGreaterThan(5);
    expect(written.filter((r) => !r.key.startsWith(PROBE_PREFIX))).toEqual([]);
    // The upload in two parts is two parts.
    expect(store.seen.filter((r) => r.method === 'PUT' && r.key.endsWith('/large')).map((r) => r.query.get('partNumber'))).toEqual(['1', '2']);
});

it('says the bucket is not configured, sends nothing and does not fail', async () => {
    delete process.env.S3_ACCESS_KEY_ID;
    delete process.env.S3_SECRET_ACCESS_KEY;
    const { code, lines } = await probe();
    expect(code).toBe(0);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('NOT CONFIGURED: S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY not set. Nothing was sent.');
    expect(store.seen).toEqual([]);
});

it.each([
    ['no CORS on the bucket', () => { store.cors = { origins: [], methods: [] }; }, SITES.map((s) => `a browser on ${s} may upload: NOT_ALLOWED`)],
    ['CORS for one site only', () => { store.cors.origins = [SITES[0]]; }, [`a browser on ${SITES[1]} may upload: NOT_ALLOWED`]],
    ['CORS without PUT', () => { store.cors.methods = ['GET']; }, SITES.map((s) => `a browser on ${s} may upload: NOT_ALLOWED`)],
    ['CORS open to another site', () => { store.cors.origins.push('https://example.com'); }, ['a browser on another site may not: ALLOWED']],
    ['a listing refused', () => { store.failNext = { method: 'GET', query: 'list-type', status: 403 }; }, ['list: Planned (403)']],
])('%s: names the step, exits 1, and still cleans up', async (_name, plant, want) => {
    plant();
    const { code, failed } = await probe();
    expect(failed).toEqual(want);
    expect(code).toBe(1);
    expect([...store.objects.keys()]).toEqual(['tenants/t1/evidence/2026/12/kept']);
});

it('a wrong secret fails, and no line carries the key, the bucket’s address or an error’s own text', async () => {
    store.secret = 'another';
    const { code, lines, failed } = await probe();
    expect(code).toBe(1);
    // The stand-in checks presigned requests only.
    expect(failed).toContain('open by signed address: HTTP_403');
    expect(failed).toContain('signed upload takes its exact length: HTTP_403');
    expect(lines.filter((l) => !/^\[file-store-probe\] (PASS|FAIL|RESULT)/.test(l))).toEqual([]);
    expect(lines.filter((l) => /KEY-ID-VALUE|secret|127\.0\.0\.1|inflect-probe/.test(l))).toEqual([]);
});
