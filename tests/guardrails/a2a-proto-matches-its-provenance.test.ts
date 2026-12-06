/**
 * The vendored A2A gRPC contract is upstream's, unmodified, and loads (#6124).
 *
 * `vendor/a2a-proto/v1.0.1/PROVENANCE.md` claims each file is byte-for-byte
 * upstream. This recomputes every git blob sha OFFLINE (sha1 over
 * `blob <len>\0<content>`, the value `git hash-object` and the GitHub contents
 * API both print), holds `a2a.proto` to the conformance fixture the tests read,
 * and loads the service through the listener's own codec, because a manifest
 * proves the bytes and not that the listener can serve them.
 *
 * @module guardrails/a2a-proto-matches-its-provenance
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { A2A_GRPC_PROTO_DIR, a2aGrpcMethods } from '@/lib/agentic/a2a/grpc-codec';

const REPO_ROOT = path.resolve(__dirname, '../..');
const DIR = path.join(REPO_ROOT, 'vendor/a2a-proto/v1.0.1');
const NOTE = path.join(DIR, 'PROVENANCE.md');
const FIXTURE = path.join(REPO_ROOT, 'tests/fixtures/a2a/a2a-v1.0.1.proto');

function gitBlobSha(abs: string): string {
    const body = fs.readFileSync(abs);
    return createHash('sha1')
        .update(Buffer.concat([Buffer.from(`blob ${body.length}\0`, 'utf8'), body]))
        .digest('hex');
}

interface Row {
    readonly sha: string;
    readonly bytes: number;
    readonly file: string;
}

function manifest(): Row[] {
    const text = fs.readFileSync(NOTE, 'utf8');
    const rows: Row[] = [];
    const re = /\|\s*`([0-9a-f]{40})`\s*\|\s*([\d,]+)\s*\|\s*`([^`]+)`/g;
    for (let m = re.exec(text); m !== null; m = re.exec(text)) {
        rows.push({ sha: m[1], bytes: Number(m[2].replace(/,/g, '')), file: m[3] });
    }
    return rows;
}

function protosOnDisk(dir: string, prefix = ''): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) return protosOnDisk(path.join(dir, entry.name), rel);
        return entry.name.endsWith('.proto') ? [rel] : [];
    });
}

describe('the vendored A2A contract is upstream, unmodified', () => {
    it('the manifest has a row for every vendored proto, and no row without a file', () => {
        expect(manifest().map((r) => r.file).sort()).toEqual(protosOnDisk(DIR).sort());
        expect(manifest()).toHaveLength(6);
    });

    it.each(manifest().map((r) => [r.file, r] as const))('%s has the recorded blob sha and size', (_file, row) => {
        const abs = path.join(DIR, row.file);
        expect({ sha: gitBlobSha(abs), bytes: fs.statSync(abs).size }).toEqual({ sha: row.sha, bytes: row.bytes });
    });

    it('a2a.proto is the conformance fixture, byte for byte', () => {
        expect(gitBlobSha(path.join(DIR, 'a2a.proto'))).toBe(gitBlobSha(FIXTURE));
    });

    it('the codec reads the directory this test checks', () => {
        expect(path.join(REPO_ROOT, A2A_GRPC_PROTO_DIR)).toBe(DIR);
    });
});

describe('the listener can serve it', () => {
    it('loads all eleven RPCs, two of them server streams', () => {
        const methods = a2aGrpcMethods();
        expect(methods.map((m) => m.path)).toEqual([
            '/lf.a2a.v1.A2AService/SendMessage',
            '/lf.a2a.v1.A2AService/SendStreamingMessage',
            '/lf.a2a.v1.A2AService/GetTask',
            '/lf.a2a.v1.A2AService/ListTasks',
            '/lf.a2a.v1.A2AService/CancelTask',
            '/lf.a2a.v1.A2AService/SubscribeToTask',
            '/lf.a2a.v1.A2AService/CreateTaskPushNotificationConfig',
            '/lf.a2a.v1.A2AService/GetTaskPushNotificationConfig',
            '/lf.a2a.v1.A2AService/ListTaskPushNotificationConfigs',
            '/lf.a2a.v1.A2AService/GetExtendedAgentCard',
            '/lf.a2a.v1.A2AService/DeleteTaskPushNotificationConfig',
        ]);
        expect(methods.filter((m) => m.responseStream).map((m) => m.name)).toEqual(['SendStreamingMessage', 'SubscribeToTask']);
    });
});
