/**
 * The pilot estate's deployment templates (#3665): the configuration the
 * `Scanner VM` workflow fills in for the production VM, the environment file
 * beside it, and the egress allowlist the overlay confines it to.
 *
 * Since scanent #26 the VM runs scanent's image (`ghcr.io/rodnapamet/scanent`,
 * pinned by digest in deploy/docker-compose.harness-scanner.yml), not the
 * in-repo `packages/agent-harness-scanner`, which was then removed (2026-11-15),
 * so these templates are scanent's configuration and are no longer parsed with
 * that package's code.
 * scanent's parser is not a dependency of this repository (only its contract
 * package is). Two checks therefore stand where the parse stood:
 *
 *  - HERE, the properties a template can quietly lose: it stays credential
 *    free by the contract's own `looksLikeSecret` (the rule scanent's parser
 *    applies before its schema), it names the pilot's six sources (four for
 *    the agent report, two for the integrations report) and the one output, the environment file names exactly its variables, and the
 *    allowlist is exactly the hosts those sources and the ingest reach.
 *  - ON THE VM, before anything is installed, `remote.sh configure` has the
 *    PINNED image parse the staged configuration and print its hosts
 *    (`hosts --format egress-allow`), and refuses a configuration it rejects
 *    or whose hosts differ from EGRESS_ALLOW. That is the parser that runs it.
 *
 * Either failure is otherwise found at the first scan on the VM, which is the
 * slowest place to find it.
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import * as yaml from 'js-yaml';
import { looksLikeSecret } from '@rodnapamet/scanent-contract/harness-contract';

const DIR = path.resolve(__dirname, '../../deploy/harness-scanner');

type PilotConfig = {
    scanner: { agentId: string; signingKeyEnv: string };
    inflect: { baseUrl: string; tenantSlug: string; apiKeyEnv: string; integrationsApiKeyEnv?: string };
    outputs?: Array<{ kind: string }>;
    egress?: { proxyUrl: string; canaryHost: string };
    sources: Array<{ kind: string } & Record<string, unknown>>;
};
const raw = (): unknown => JSON.parse(fs.readFileSync(path.join(DIR, 'config.pilot.example.json'), 'utf8'));
const config = (): PilotConfig => raw() as PilotConfig;

/**
 * The OpenShell gateway source, which stage-config.sh appends to the pilot
 * configuration to make config.openshell.json, read by `openshell-dry-run`
 * only (owner decision 2026-12-18).
 */
type OpenShellSource = {
    kind: string;
    product: string;
    endpoint: string;
    egressPrivateCidrAllowlist: string[];
    servername?: string;
    caFile: string;
    certFile: string;
    keyFile: string;
    readProviders?: boolean;
} & Record<string, unknown>;
const openshellRaw = (): unknown => JSON.parse(fs.readFileSync(path.join(DIR, 'config.openshell-source.json'), 'utf8'));
const openshell = (): OpenShellSource => openshellRaw() as OpenShellSource;
/** The source's endpoint as scanent's `hosts --format egress-allow` prints it: `host:port`, or the bare host for 443. */
const openshellAllowEntry = (): string => {
    const u = new URL(openshell().endpoint);
    return u.port === '' || u.port === '443' ? u.hostname : `${u.hostname}:${u.port}`;
};

/**
 * The hosts scanent fixes for each source kind the pilot reads, as its
 * `packages/scanner/src/hosts.ts` derives them (0.16.0). The Inflect origin
 * comes from the configuration. A kind not listed here fails the test that
 * reads this table rather than contributing no host.
 */
const SCANENT_FIXED_HOSTS: Readonly<Record<string, readonly string[]>> = {
    'entra-sp': ['login.microsoftonline.com', 'graph.microsoft.com'],
    cicd: ['api.github.com'],
    // cloudresourcemanager: doctor's write check, from scanent 0.21.0.
    'gcp-sa': ['oauth2.googleapis.com', 'iam.googleapis.com', 'cloudresourcemanager.googleapis.com'],
    'entra-integrations': ['login.microsoftonline.com', 'graph.microsoft.com'],
    'github-integrations': ['api.github.com'],
    // Read from the configuration's own `inflect.baseUrl`.
    'inflect-register': [],
};

/** Every value of a key ending in `Env` anywhere in the tree: the variables the configuration names. */
function envNamesIn(node: unknown, out: string[] = []): string[] {
    if (Array.isArray(node)) node.forEach((n) => envNamesIn(n, out));
    else if (node !== null && typeof node === 'object') {
        for (const [k, v] of Object.entries(node)) {
            if (k.endsWith('Env') && typeof v === 'string') out.push(v);
            else envNamesIn(v, out);
        }
    }
    return out;
}

/** Every string in the tree, keys included. */
function stringsIn(node: unknown, out: string[] = []): string[] {
    if (typeof node === 'string') out.push(node);
    else if (Array.isArray(node)) node.forEach((n) => stringsIn(n, out));
    else if (node !== null && typeof node === 'object') {
        for (const [k, v] of Object.entries(node)) {
            out.push(k);
            stringsIn(v, out);
        }
    }
    return out;
}

/** `NAME=value` lines of a dotenv file, comments and blanks dropped. */
function envAssignments(file: string): Array<[string, string]> {
    return fs
        .readFileSync(path.join(DIR, file), 'utf8')
        .split('\n')
        .filter((l) => l.trim() !== '' && !l.trimStart().startsWith('#'))
        .map((l) => {
            const eq = l.indexOf('=');
            return [l.slice(0, eq), l.slice(eq + 1)] as [string, string];
        });
}

describe('the pilot configuration template', () => {
    it('holds no credential: every string passes the contract\'s secret-shape rule', () => {
        expect(stringsIn(raw()).filter((s) => looksLikeSecret(s))).toEqual([]);
    });

    it('names each credential by an environment variable NAME', () => {
        const names = envNamesIn(raw());
        expect(names.length).toBeGreaterThan(0);
        expect(names.filter((n) => !/^[A-Z][A-Z0-9_]{0,63}$/.test(n))).toEqual([]);
    });

    it('reads the pilot estate\'s six sources and no other', () => {
        // Roadmap decision 10, and #3785 for gcp-sa. Vault, Okta and runtime are
        // not in the pilot, and a code root would need a checkout on the VM.
        // The `mcp` source left on 2026-11-08 (#5004 part C, owner decision):
        // its one server was Inflect's own `/api/mcp`, listed for no agent, and
        // the register source already reads that endpoint on a tool-scoped
        // token, where the raw key it read with is now refused.
        expect(config().sources.map((s) => s.kind).sort()).toEqual(['cicd', 'entra-integrations', 'entra-sp', 'gcp-sa', 'github-integrations', 'inflect-register']);
    });

    it('posts the integrations report on a key of its own, not the agent report\'s', () => {
        // Owner decision 2026-11-14: a key minted for one report does not post
        // the other. scanent refuses the same variable for both.
        const c = config();
        expect(c.inflect.integrationsApiKeyEnv).toBe('INFLECT_INTEGRATIONS_KEY');
        expect(c.inflect.integrationsApiKeyEnv).not.toBe(c.inflect.apiKeyEnv);
    });

    it('reads the integrations sources from the agent sources\' own directory and with no sign-in read', () => {
        // The Entra integrations source shares the entra-sp application and its
        // secret; stage-config.sh fills both from the same two ids. Sign-in
        // activity needs AuditLog.Read.All, which the pilot does not grant.
        const byKind = Object.fromEntries(config().sources.map((s) => [s.kind, s]));
        expect(byKind['entra-integrations'].clientSecretEnv).toBe(byKind['entra-sp'].clientSecretEnv);
        expect(byKind['entra-integrations'].readSignInActivity).toBe(false);
        expect(byKind['github-integrations'].tokenEnv).not.toBe(byKind.cicd.tokenEnv);
    });

    it('delivers to the tenant\'s ingest and nowhere else', () => {
        // A `file` output would need a writable mount the overlay does not give,
        // and its rendering is what scanent's own 1.5 GiB limit is for.
        expect(config().outputs).toEqual([{ kind: 'inflect' }]);
    });
});

describe('the egress the overlay confines the pilot to (#5004 part C)', () => {
    const overlay = () =>
        yaml.load(fs.readFileSync(path.resolve(DIR, '../docker-compose.harness-scanner.yml'), 'utf8')) as {
            services: Record<string, { image: string; networks?: string[]; environment?: Record<string, string> }>;
            networks: Record<string, { internal?: boolean } | null>;
        };
    const allowlist = (): string[] =>
        String(overlay().services['harness-egress'].environment?.EGRESS_ALLOW ?? '')
            .split(',')
            .map((h) => h.trim())
            .filter((h) => h !== '');

    it('admits exactly the hosts the pilot\'s sources, the ingest and the OpenShell test configuration reach', () => {
        const c = config();
        const unknown = c.sources.map((s) => s.kind).filter((k) => !(k in SCANENT_FIXED_HOSTS));
        expect(unknown).toEqual([]);
        const needed = new Set([
            ...c.sources.flatMap((s) => SCANENT_FIXED_HOSTS[s.kind]),
            new URL(c.inflect.baseUrl).hostname,
            // config.openshell.json's one extra host, on its own port.
            openshellAllowEntry(),
        ]);
        expect(new Set(allowlist())).toEqual(needed);
        // Exact hostnames, each once: no wildcard, no duplicate. A port only
        // beside a host, never on its own.
        expect(allowlist().filter((h) => !/^[a-z0-9.-]+(:[1-9][0-9]{0,4})?$/.test(h))).toEqual([]);
        expect(new Set(allowlist()).size).toBe(allowlist().length);
    });

    it('proves itself against a canary the allowlist refuses, through the overlay\'s own proxy', () => {
        const c = config();
        if (!c.egress) throw new Error('the pilot names no egress proxy');
        expect(allowlist()).not.toContain(c.egress.canaryHost);
        expect(new URL(c.egress.proxyUrl).hostname).toBe('harness-egress');
        expect(overlay().services['harness-scanner'].environment?.HTTPS_PROXY).toBe(c.egress.proxyUrl);
        expect(overlay().services['harness-scanner'].environment?.NODE_USE_ENV_PROXY).toBe('1');
    });

    it('gives the scanner one network, with no route out, and the proxy that network and one more', () => {
        const o = overlay();
        expect(o.services['harness-scanner'].networks).toEqual(['harness-scanner-internal']);
        expect(o.networks['harness-scanner-internal']).toEqual({ internal: true });
        expect(o.services['harness-egress'].networks?.sort()).toEqual(['harness-scanner-egress', 'harness-scanner-internal']);
    });

    it('runs the proxy from the scanner\'s own pinned digest', () => {
        const o = overlay();
        expect(o.services['harness-egress'].image).toBe(o.services['harness-scanner'].image);
        expect(o.services['harness-scanner'].image).toMatch(/@sha256:[0-9a-f]{64}$/);
    });
});

/** The overlay's EGRESS_ALLOW, as a list. */
function allowlistOf(o: { services: Record<string, { environment?: Record<string, string> }> }): string[] {
    return String(o.services['harness-egress'].environment?.EGRESS_ALLOW ?? '')
        .split(',')
        .map((h) => h.trim())
        .filter((h) => h !== '');
}

describe('the environment file template', () => {
    it('names exactly the variables the configuration names', () => {
        const named = new Set(envNamesIn(raw()));
        expect(new Set(envAssignments('scanner.env.example').map(([k]) => k))).toEqual(named);
    });

    it('holds no value', () => {
        expect(envAssignments('scanner.env.example').filter(([, v]) => v !== '')).toEqual([]);
    });
});

describe('the OpenShell test configuration (owner decision 2026-12-18)', () => {
    const overlay = () =>
        yaml.load(fs.readFileSync(path.resolve(DIR, '../docker-compose.harness-scanner.yml'), 'utf8')) as {
            services: Record<string, { volumes?: string[]; environment?: Record<string, string> }>;
        };

    it('is read in test runs only: the schedule\'s configuration names no runtime source', () => {
        // The gateway is stopped most of the time, and an unreachable source
        // marks the whole scan incomplete, which would hold the month's
        // harness evidence at Needs review.
        expect(config().sources.filter((s) => s.kind === 'runtime')).toEqual([]);
        expect(openshell().kind).toBe('runtime');
        expect(openshell().product).toBe('openshell');
    });

    it('holds no credential: its identity is three files, named by path', () => {
        expect(stringsIn(openshellRaw()).filter((s) => looksLikeSecret(s))).toEqual([]);
        expect(envNamesIn(openshellRaw())).toEqual([]);
    });

    it('reaches the gateway by name, on its gRPC port, which the proxy admits for that host only', () => {
        const u = new URL(openshell().endpoint);
        expect(u.protocol).toBe('https:');
        expect(u.port).toBe('17670');
        // The proxy refuses an IP literal.
        expect(u.hostname).not.toMatch(/^[0-9.]+$/);
        expect(allowlistOf(overlay())).toContain(`${u.hostname}:17670`);
    });

    it('names the one private address the proxy may dial, and the proxy names the same', () => {
        expect(openshell().egressPrivateCidrAllowlist).toEqual(['10.132.0.28/32']);
        expect(overlay().services['harness-egress'].environment?.EGRESS_PRIVATE_CIDR_ALLOWLIST).toBe(
            openshell().egressPrivateCidrAllowlist.join(','),
        );
    });

    it('checks the gateway\'s certificate against a name the certificate carries', () => {
        // regenerate-pki.sh writes the server certificate's names; the
        // endpoint's internal DNS name is not one of them.
        const pki = fs.readFileSync(path.resolve(DIR, '../openshell/regenerate-pki.sh'), 'utf8');
        expect(openshell().servername).toBe('openshell-gateway');
        expect(pki).toContain('subjectAltName = DNS:openshell-gateway,');
    });

    it('reads its identity from the directory the overlay mounts read-only into the scanner, and only there', () => {
        const mount = '/etc/inflect/harness-scanner/openshell';
        const o = overlay();
        expect(o.services['harness-scanner'].volumes).toContain(`${mount}:${mount}:ro`);
        expect(o.services['harness-egress'].volumes).toBeUndefined();
        const s = openshell();
        expect([s.caFile, s.certFile, s.keyFile].map((f) => path.posix.dirname(f))).toEqual([mount, mount, mount]);
    });

    it('does not read the sandboxes\' providers, whose listing carries a field marked secret', () => {
        expect(openshell().readProviders ?? false).toBe(false);
    });
});

/**
 * remote.sh's `openshell_identity`, RUN over identities made here. It is what
 * `openshell-dry-run` asks before the scan, and its output is a public log:
 * it may describe the files and never print them.
 */
describe('the OpenShell identity check on the VM', () => {
    const remote = fs.readFileSync(path.join(DIR, 'remote.sh'), 'utf8');
    const fn = /^openshell_identity\(\) \{\n[\s\S]*?\n\}$/m.exec(remote)?.[0];
    const sh = (dir: string, cmd: string) => {
        const r = spawnSync('sh', ['-c', cmd], { cwd: dir, encoding: 'utf8' });
        if (r.status !== 0) throw new Error(`${cmd}: ${r.stderr}`);
    };
    let dir: string;
    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openshell-identity-'));
        sh(dir, 'openssl ecparam -name prime256v1 -genkey -noout -out ca.key');
        sh(dir, 'openssl req -x509 -new -key ca.key -sha256 -days 30 -out ca.crt -subj "/CN=openshell-ca/O=openshell"');
        sh(dir, 'openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout tls.key -out c.csr -subj "/CN=inflect-harness-scanner/OU=openshell-user"');
        sh(dir, "printf 'extendedKeyUsage=clientAuth\\n' > ext.cnf");
        sh(dir, 'openssl x509 -req -in c.csr -CA ca.crt -CAkey ca.key -CAcreateserial -out tls.crt -days 90 -extfile ext.cnf');
        fs.chmodSync(path.join(dir, 'tls.key'), 0o400);
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    const check = (uid: number) => {
        if (fn === undefined) throw new Error('remote.sh defines no openshell_identity');
        const r = spawnSync('bash', ['-c', `${fn}\nOPENSHELL_DIR="$1"; SCANNER_UID="$2"; openshell_identity`, 'check', dir, String(uid)], {
            encoding: 'utf8',
        });
        return { status: r.status, out: r.stdout + r.stderr };
    };
    const me = () => fs.statSync(dir).uid;

    it('accepts a key its uid owns alone, with the certificate the CA signed for it, and prints neither', () => {
        const r = check(me());
        expect(r.status).toBe(0);
        expect(r.out).toContain('CN = inflect-harness-scanner, OU = openshell-user');
        expect(r.out).not.toContain('BEGIN');
        expect(r.out).not.toContain(fs.readFileSync(path.join(dir, 'tls.key'), 'utf8').split('\n')[1]);
    });

    it('refuses a key another uid owns, which the scanner could not open', () => {
        const r = check(me() + 1);
        expect(r.status).toBe(1);
        expect(r.out).toContain(`tls.key is not owned by uid ${me() + 1}`);
    });

    it('refuses a key its group can read, which the scanner refuses', () => {
        fs.chmodSync(path.join(dir, 'tls.key'), 0o440);
        const r = check(me());
        expect(r.status).toBe(1);
        expect(r.out).toContain('tls.key is readable by others than its owner');
    });

    it('refuses a certificate and a key that are not a pair', () => {
        sh(dir, 'openssl ecparam -name prime256v1 -genkey -noout -out other.key && chmod 0600 tls.key && cp other.key tls.key && chmod 0400 tls.key');
        const r = check(me());
        expect(r.status).toBe(1);
        expect(r.out).toContain('the certificate and the key are not a pair');
    });

    it('refuses a certificate another CA signed', () => {
        sh(dir, 'openssl ecparam -name prime256v1 -genkey -noout -out ca2.key && openssl req -x509 -new -key ca2.key -days 30 -out ca.crt -subj "/CN=another-ca"');
        const r = check(me());
        expect(r.status).toBe(1);
        expect(r.out).toContain('ca.crt did not sign the certificate');
    });

    it('refuses a missing file, and a link where the key should be', () => {
        fs.renameSync(path.join(dir, 'tls.key'), path.join(dir, 'real.key'));
        fs.symlinkSync(path.join(dir, 'real.key'), path.join(dir, 'tls.key'));
        fs.rmSync(path.join(dir, 'ca.crt'));
        const r = check(me());
        expect(r.status).toBe(1);
        expect(r.out).toContain('ca.crt absent');
        expect(r.out).toContain('tls.key is a symbolic link');
    });
});
