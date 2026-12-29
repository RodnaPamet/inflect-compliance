#!/usr/bin/env node
/**
 * Prove that the scanner sends the sign-in, before it scans.
 *
 * The scans sign in by a header: the login step writes ZAP_AUTH_HEADER,
 * ZAP_AUTH_HEADER_VALUE and ZAP_AUTH_HEADER_SITE, and ZAP adds the header to
 * every request whose HOST NAME contains the site. Until 27 December 2026 the
 * site was `localhost:3006`. No host name holds a port, so ZAP left the header
 * out of every request, said nothing, and each scan of each role stopped at the
 * sign-in page and went green.
 *
 * So this asks ZAP itself. It listens on a port of its own, lets the scanner's
 * image visit that address with the same three variables, and fails unless the
 * header came with every request. A new image, a changed variable or a changed
 * rule in ZAP is caught the same way.
 *
 * Usage: node .zap/assert-scanner-signs-in.mjs <target> [image]
 *   <target>  the address the scan step is given; its host is the one visited
 *   [image]   default: the one the scan actions use
 *
 * Never prints the header's value.
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';

const [target, image = 'ghcr.io/zaproxy/zaproxy:stable'] = process.argv.slice(2);
const names = ['ZAP_AUTH_HEADER', 'ZAP_AUTH_HEADER_VALUE', 'ZAP_AUTH_HEADER_SITE'];
const missing = names.filter((name) => !process.env[name]);
if (!target || missing.length > 0) {
    console.error(target ? `::error::${missing.join(', ')} not set: the login step hands them on` : 'usage: assert-scanner-signs-in.mjs <target> [image]');
    process.exit(2);
}
const header = process.env.ZAP_AUTH_HEADER.toLowerCase();
const expected = process.env.ZAP_AUTH_HEADER_VALUE;

const asked = { with: 0, without: 0 };
const server = createServer((req, res) => {
    asked[req.headers[header] === expected ? 'with' : 'without'] += 1;
    res.setHeader('content-type', 'text/html');
    res.end('<!doctype html><title>probe</title><p>Nothing to find here.</p>');
});
await new Promise((resolve) => server.listen(0, resolve));

const probe = new URL('/', target);
probe.port = String(server.address().port);
const args = ['run', '--rm', '--network=host', ...names.flatMap((name) => ['-e', name]), image, 'zap-baseline.py', '-t', probe.href, '-m', '1', '-I'];
const said = [];
const scanner = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] });
scanner.stdout.on('data', (chunk) => said.push(chunk));
scanner.stderr.on('data', (chunk) => said.push(chunk));
const code = await new Promise((resolve) => {
    scanner.on('error', (err) => {
        said.push(Buffer.from(String(err)));
        resolve(-1);
    });
    scanner.on('close', resolve);
});
server.close();

if (asked.with > 0 && asked.without === 0) {
    console.log(`The scanner signs in: ${asked.with} requests to ${probe.hostname}, each with the sign-in.`);
} else {
    const why =
        asked.with + asked.without === 0
            ? `the scanner never reached ${probe.hostname} (exit ${code})`
            : `${asked.without} of ${asked.with + asked.without} requests came without the sign-in. ZAP adds it only where the host name contains ZAP_AUTH_HEADER_SITE, and a host name holds no port`;
    console.error(Buffer.concat(said).toString('utf8').replaceAll(expected, '***').split('\n').slice(-15).join('\n'));
    console.error(`::error::The scan would not be signed in: ${why}.`);
    process.exitCode = 1;
}
