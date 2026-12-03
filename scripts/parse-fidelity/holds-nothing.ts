/**
 * The "holds nothing" test against the real service (ragflow.md 1.6).
 *
 *   DOC_PARSER_BASE_URL=http://127.0.0.1:5001 \
 *     npx tsx scripts/parse-fidelity/holds-nothing.ts --container docling
 *
 * Restated for a stateless backend: Docling keeps no dataset, so the property
 * is that a parse leaves NO FILE in the service's scratch store or anywhere
 * else it can write, and that nothing it holds outlives the container. Run by
 * the Parse fidelity workflow against a container started from production's
 * own definition (`service.ts`), never against a hand-written `docker run`.
 *
 * What it checks, each a failure on its own:
 *
 *   1. The container's root filesystem is read-only, it has NO mount (no
 *      volume, no bind: a VOLUME the image declared would appear here), and
 *      its only writable paths are the tmpfs mounts the definition names.
 *   2. The healthcheck production runs succeeds inside it.
 *   3. Two documents parse through the app's own seam, one with tables and one
 *      scan for OCR, and both come back as documents. A parse that failed would
 *      write nothing for the wrong reason, so a refusal fails the test.
 *   4. Afterwards, within the service's result-removal delay (polled up to
 *      60 s), every writable path holds exactly what it held before the
 *      parses, and `docker diff` is unchanged.
 *
 * Prints counts and, on failure, at most ten path names. A path name under the
 * scratch store is a task id or a file name the service made up; the document
 * text is never printed (the seam's result is reduced to ok / refused).
 */
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

import { doclingDefinition, healthCommand } from './service';

const run = promisify(execFile);
const FIXTURE_DIR = resolve(__dirname, '../../tests/fixtures/parse');
/** A table across a page break, and a scan the OCR models read. */
const FIXTURES = [
    { file: '04-soa-two-page.pdf', mime: 'application/pdf' },
    { file: '07-scanned-access-review.png', mime: 'image/png' },
] as const;
const SETTLE_MS = 60_000;

function arg(name: string): string {
    const i = process.argv.indexOf(`--${name}`);
    const v = i >= 0 ? process.argv[i + 1] : undefined;
    if (!v) throw new Error(`--${name} is required`);
    return v;
}

async function docker(...args: string[]): Promise<string> {
    const { stdout } = await run('docker', args, { maxBuffer: 16 * 1024 * 1024 });
    return stdout;
}

type Snapshot = { files: string[]; diff: string[] };

async function snapshot(container: string, writable: string[]): Promise<Snapshot> {
    const files: string[] = [];
    for (const dir of writable) {
        const out = await docker('exec', container, 'find', dir, '-mindepth', '1');
        files.push(...out.split('\n').filter(Boolean));
    }
    const diff = (await docker('diff', container)).split('\n').filter(Boolean);
    return { files: files.sort(), diff: diff.sort() };
}

const added = (before: string[], after: string[]) => after.filter((p) => !before.includes(p));

async function main(): Promise<void> {
    const container = arg('container');
    const def = doclingDefinition();
    const failures: string[] = [];

    // 1. Where it can write.
    const [ro, tmpfsJson, mountsJson] = (
        await docker('inspect', '-f', '{{json .HostConfig.ReadonlyRootfs}}|{{json .HostConfig.Tmpfs}}|{{json .Mounts}}', container)
    )
        .trim()
        .split('|');
    const writable = Object.keys((JSON.parse(tmpfsJson) as Record<string, string> | null) ?? {}).sort();
    const mounts = (JSON.parse(mountsJson) as unknown[] | null) ?? [];
    const declared = (def.tmpfs ?? []).map((t) => t.split(':')[0]).sort();
    if (ro !== 'true') failures.push('the root filesystem is writable');
    if (mounts.length > 0) failures.push(`the container has ${mounts.length} mount(s) (a volume or a bind would keep files)`);
    if (JSON.stringify(writable) !== JSON.stringify(declared)) {
        failures.push(`its tmpfs mounts are ${writable.join(', ') || 'none'}, the definition names ${declared.join(', ') || 'none'}`);
    }
    console.log(`writable paths: ${writable.join(', ')}; read-only root: ${ro}; mounts: ${mounts.length}`);

    // 2. Production's healthcheck, inside the container.
    try {
        await docker('exec', container, ...healthCommand(def));
        console.log('healthcheck command: ok');
    } catch {
        failures.push('the production healthcheck command failed inside the container');
    }

    // 3. Two parses through the app's seam.
    const before = await snapshot(container, writable);
    console.log(`before the parses: ${before.files.length} file(s) in the writable paths, ${before.diff.length} docker diff entr(y/ies)`);
    const { resolveDocumentParser } = await import('@/lib/ai/parsing');
    const parser = resolveDocumentParser();
    if (parser.backend === 'stub') throw new Error('DOC_PARSER_BASE_URL is unset: the seam resolved the stub, not the service');
    let parsed = 0;
    for (const f of FIXTURES) {
        const result = await parser.parse({ bytes: readFileSync(join(FIXTURE_DIR, f.file)), mime: f.mime });
        console.log(`${f.file}: ${result.ok ? 'ok' : result.reason}`);
        if (result.ok) parsed += 1;
        else failures.push(`${f.file} did not parse (${result.reason}): a refusal writes nothing for the wrong reason`);
    }

    // 4. Nothing left behind, once the removal delay has passed.
    const deadline = Date.now() + SETTLE_MS;
    let after = await snapshot(container, writable);
    while (
        (added(before.files, after.files).length > 0 || JSON.stringify(after.diff) !== JSON.stringify(before.diff)) &&
        Date.now() < deadline
    ) {
        await new Promise((r) => setTimeout(r, 5_000));
        after = await snapshot(container, writable);
    }
    const leftFiles = added(before.files, after.files);
    const leftDiff = added(before.diff, after.diff);
    console.log(`after ${parsed} parse(s): ${leftFiles.length} new file(s) in the writable paths, ${leftDiff.length} new docker diff entr(y/ies)`);
    if (leftFiles.length > 0) failures.push(`a parse left ${leftFiles.length} file(s): ${leftFiles.slice(0, 10).join(', ')}`);
    if (leftDiff.length > 0) failures.push(`a parse changed the container's filesystem: ${leftDiff.slice(0, 10).join(', ')}`);

    if (failures.length > 0) {
        for (const f of failures) console.log(`::error::Holds nothing: ${f}`);
        process.exitCode = 1;
        return;
    }
    console.log('holds nothing: no file left by two parses, and nowhere to keep one past the container');
}

main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
});
