/**
 * A FAKE OPENSHELL GATEWAY with state: a real gRPC server built from the
 * VENDORED contract (`vendor/openshell-proto`), so the real
 * `grpcSandboxTransport` talks to it over the wire exactly as it talks to the
 * gateway VM, and every request it sends is decoded by the contract.
 *
 * What it keeps is what the code session's tests ask about: which sandboxes
 * exist, what each was created with (labels, policy, template), and a small
 * file system per sandbox, so "a second run never sees the first one's files"
 * is a question the fake can actually answer.
 *
 * Exec understands three commands, all the fake's own (the real image runs
 * `code-runner`, which Step 3 stages):
 *
 *   write <path> <text>   store text at path in THIS sandbox
 *   read <path>           print it, or exit 1 when this sandbox has no such file
 *   ls                    print this sandbox's paths, one per line
 *
 * And the pinned image's two verbs (Step 3), with the staging protocol of
 * `code-staging.ts`: `code-runner run` unpacks the stdin tar under `/work` and
 * "runs" `program.py`, which the fake reads as one instruction per line (it
 * cannot run Python):
 *
 *   print <text>          a line on stdout
 *   unhex <hex>           a line on stdout, decoded from hex (an output the program text does not carry)
 *   eprint <text>         a line on stderr
 *   cat <path>            print /work/<path>, exit 1 when absent
 *   write <name> <text>   store text at /work/out/<name>
 *   big <n>               print n bytes of 'x' (an over-cap output)
 *   exit <code>           stop with that exit code
 *   hang                  hold the exec open until the sandbox is deleted, then
 *                         end it with UNAVAILABLE (a kill during a code call)
 *
 * and `code-runner collect` writes the base64 tar of /work/out to stdout.
 *
 * Failure switches: `unreachable` (every call answers UNAVAILABLE), and
 * `deletes` = 'COMPLETED' | 'ACCEPTED' | 'FAIL' (FAIL answers INTERNAL and
 * keeps the sandbox).
 */
import * as path from 'node:path';

import { PROTO_DIR, PROTO_ENTRY, type GrpcClientLike } from '@/lib/agentic/openshell/grpc-transport';
import { buildTar, CODE_RUNNER_ENTRYPOINT } from '@/lib/agentic/openshell/code-staging';

/* eslint-disable @typescript-eslint/no-explicit-any */
const grpc = require('@grpc/grpc-js');
const loader = require('@grpc/proto-loader');

export interface FakeSandbox {
    readonly id: string;
    readonly name: string;
    readonly labels: Record<string, string>;
    readonly policy: unknown;
    readonly template: unknown;
    readonly files: Map<string, string>;
}

export class FakeOpenShellGateway {
    readonly sandboxes = new Map<string, FakeSandbox>();
    /** Every sandbox ever created, deleted or not. */
    readonly created: FakeSandbox[] = [];
    /** Names a delete was asked for, in order. */
    readonly deleteCalls: string[] = [];
    unreachable = false;
    deletes: 'COMPLETED' | 'ACCEPTED' | 'FAIL' = 'COMPLETED';
    /** Every exec the fake answered, in order: the sandbox and the command. */
    readonly execs: Array<{ sandbox: string; command: string[] }> = [];
    /**
     * Execs held open by a `hang` program, by sandbox name (Step 6). Deleting
     * the sandbox ends each with an error, as a real gateway's exec stream
     * ends when its container is removed.
     */
    readonly hanging = new Map<string, any[]>();
    private pendingDeletion = new Set<string>();
    private seq = 0;
    private server: any = null;
    private client: GrpcClientLike | null = null;

    async start(): Promise<GrpcClientLike> {
        const def = loader.loadSync(PROTO_ENTRY, {
            includeDirs: [path.resolve(process.cwd(), PROTO_DIR)],
            keepCase: true,
            longs: String,
            enums: String,
            defaults: true,
            oneofs: true,
        });
        const pkg = grpc.loadPackageDefinition(def);
        this.server = new grpc.Server();
        this.server.addService(pkg.openshell.v1.OpenShell.service, this.handlers());
        const port: number = await new Promise((resolve, reject) =>
            this.server.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (e: Error | null, p: number) =>
                e ? reject(e) : resolve(p),
            ),
        );
        this.client = new pkg.openshell.v1.OpenShell(`127.0.0.1:${port}`, grpc.credentials.createInsecure()) as GrpcClientLike;
        return this.client;
    }

    async stop(): Promise<void> {
        this.client?.close?.();
        if (this.server) await new Promise<void>((r) => this.server.tryShutdown(() => r()));
    }

    private unavailable(cb: (e: unknown) => void): boolean {
        if (!this.unreachable) return false;
        cb({ code: grpc.status.UNAVAILABLE, details: 'the fake gateway is unreachable' });
        return true;
    }

    /** `code-runner run` and `code-runner collect`, as the pinned image answers them. */
    private codeRunner(sbx: FakeSandbox, call: any): void {
        const verb = (call.request.command as string[])[1];
        const stdout: string[] = [];
        const stderr: string[] = [];
        let exit = 0;
        if (verb === 'run') {
            const stdin: Buffer = Buffer.from(call.request.stdin ?? []);
            for (const m of untar(stdin)) sbx.files.set(`/work/${m.name}`, m.content.toString('utf8'));
            const program = sbx.files.get('/work/program.py') ?? '';
            for (const line of program.split('\n')) {
                const [op, a, ...rest] = line.split(' ');
                if (op === 'print') stdout.push([a, ...rest].join(' ') + '\n');
                else if (op === 'unhex') stdout.push(Buffer.from(a, 'hex').toString('utf8') + '\n');
                else if (op === 'eprint') stderr.push([a, ...rest].join(' ') + '\n');
                else if (op === 'cat') {
                    const v = sbx.files.get(`/work/${a}`);
                    if (v === undefined) {
                        exit = 1;
                        break;
                    }
                    stdout.push(v);
                } else if (op === 'write') sbx.files.set(`/work/out/${a}`, rest.join(' '));
                else if (op === 'big') stdout.push('x'.repeat(Number(a)));
                else if (op === 'hang') {
                    // Held until the sandbox is deleted: what a kill during a
                    // code call meets. Nothing is written, and the stream
                    // never ends on its own.
                    const held = this.hanging.get(sbx.name) ?? [];
                    held.push(call);
                    this.hanging.set(sbx.name, held);
                    return;
                }
                else if (op === 'exit') {
                    exit = Number(a);
                    break;
                }
            }
        } else if (verb === 'collect') {
            const members = [...sbx.files.entries()]
                .filter(([k]) => k.startsWith('/work/out/'))
                .map(([k, v]) => ({ name: k.slice('/work/out/'.length), content: Buffer.from(v) }));
            stdout.push(buildTar(members).toString('base64'));
        } else {
            exit = 2;
        }
        for (const t of stdout) call.write({ stdout: { data: Buffer.from(t) } });
        for (const t of stderr) call.write({ stderr: { data: Buffer.from(t) } });
        call.write({ exit: { exit_code: exit } });
        call.end();
    }

    /** End every exec a `hang` program holds in `name`, as its container going away does. */
    private endHanging(name: string): void {
        for (const call of this.hanging.get(name) ?? []) {
            call.emit('error', { code: grpc.status.UNAVAILABLE, details: 'the sandbox was deleted' });
        }
        this.hanging.delete(name);
    }

    private handlers(): Record<string, (call: any, cb?: any) => void> {
        return {
            CreateSandbox: (call: any, cb: any) => {
                if (this.unavailable(cb)) return;
                this.seq += 1;
                // The name and the id differ, as on the real gateway (#6204).
                const sbx: FakeSandbox = {
                    id: `00000000-0000-4000-8000-${String(this.seq).padStart(12, '0')}`,
                    name: `fake-sandbox-${this.seq}`,
                    labels: { ...(call.request.labels ?? {}) },
                    policy: call.request.spec?.policy ?? null,
                    template: call.request.spec?.template ?? null,
                    files: new Map(),
                };
                this.sandboxes.set(sbx.name, sbx);
                this.created.push(sbx);
                cb(null, { sandbox: { metadata: { id: sbx.id, name: sbx.name }, status: { phase: 'SANDBOX_PHASE_READY' } } });
            },
            GetSandbox: (call: any, cb: any) => {
                if (this.unavailable(cb)) return;
                const name = call.request.name;
                if (this.pendingDeletion.has(name)) {
                    // An ACCEPTED delete is performed by the first read after it.
                    this.pendingDeletion.delete(name);
                    this.sandboxes.delete(name);
                    this.endHanging(name);
                }
                const sbx = this.sandboxes.get(name);
                if (!sbx) return cb({ code: grpc.status.NOT_FOUND, details: 'no such sandbox' });
                cb(null, { sandbox: { metadata: { id: sbx.id, name: sbx.name }, status: { phase: 'SANDBOX_PHASE_READY' } } });
            },
            DeleteSandbox: (call: any, cb: any) => {
                if (this.unavailable(cb)) return;
                const name = call.request.name;
                this.deleteCalls.push(name);
                if (!this.sandboxes.has(name)) return cb(null, { outcome: 'DELETION_OUTCOME_ALREADY_ABSENT' });
                if (this.deletes === 'FAIL') return cb({ code: grpc.status.INTERNAL, details: 'the fake refused the delete' });
                if (this.deletes === 'ACCEPTED') {
                    this.pendingDeletion.add(name);
                    return cb(null, { outcome: 'DELETION_OUTCOME_ACCEPTED' });
                }
                this.sandboxes.delete(name);
                this.endHanging(name);
                cb(null, { outcome: 'DELETION_OUTCOME_COMPLETED' });
            },
            ExecSandbox: (call: any) => {
                if (this.unreachable) {
                    call.emit('error', { code: grpc.status.UNAVAILABLE, details: 'unreachable' });
                    return;
                }
                const sbx = this.sandboxes.get(call.request.sandbox);
                if (!sbx) {
                    call.emit('error', { code: grpc.status.NOT_FOUND, details: 'no such sandbox' });
                    return;
                }
                this.execs.push({ sandbox: sbx.name, command: [...(call.request.command as string[])] });
                if ((call.request.command as string[])[0] === CODE_RUNNER_ENTRYPOINT) {
                    this.codeRunner(sbx, call);
                    return;
                }
                const [verb, p, ...rest] = call.request.command as string[];
                const out = (text: string) => call.write({ stdout: { data: Buffer.from(text) } });
                let exit = 0;
                if (verb === 'write') sbx.files.set(p, rest.join(' '));
                else if (verb === 'read') {
                    const v = sbx.files.get(p);
                    if (v === undefined) exit = 1;
                    else out(v);
                } else if (verb === 'ls') out([...sbx.files.keys()].join('\n'));
                else exit = 127;
                call.write({ exit: { exit_code: exit } });
                call.end();
            },
        };
    }
}

/** The regular files of a ustar archive, as the fake's runner reads them. */
function untar(tar: Buffer): Array<{ name: string; content: Buffer }> {
    const out: Array<{ name: string; content: Buffer }> = [];
    let off = 0;
    while (off + 512 <= tar.length) {
        const h = tar.subarray(off, off + 512);
        if (h.every((b) => b === 0)) break;
        const nameEnd = h.indexOf(0);
        const name = h.subarray(0, nameEnd === -1 || nameEnd > 100 ? 100 : nameEnd).toString('utf8');
        const size = parseInt(h.subarray(124, 135).toString('ascii'), 8);
        out.push({ name, content: Buffer.from(tar.subarray(off + 512, off + 512 + size)) });
        off += 512 + Math.ceil(size / 512) * 512;
    }
    return out;
}
