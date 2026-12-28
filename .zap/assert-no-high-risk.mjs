#!/usr/bin/env node
/**
 * HIGH+ gate for the OWASP ZAP scans (nightly baseline + weekly full).
 *
 * `fail_action: true` already fails the job on any alert that is not
 * listed in `.zap/rules.tsv`. But an `IGNORE` line in that file silences
 * an alert at ANY risk level — which is what we want for the Medium-and-
 * below framework false-positives the allowlist was built for, and NOT
 * what we want for a High. A High is fixed, not silenced.
 *
 * So this gate re-reads the ZAP JSON report and fails on every alert with
 * riskcode >= 3 (High / Critical) found in EITHER `alerts` (live) or
 * `ignoredAlerts` (allowlisted). Adding a rules.tsv entry therefore cannot
 * turn a High green.
 *
 * One alert it judges itself. Rule 10062 looks for card numbers by their
 * digits alone, and takes twelve digits at the start of a hash for one: every
 * page that loads the script `46015-502962154287c168.js` "discloses" it, night
 * after night, until a build gives the file another name. A number that stands
 * in the name of a file of this build is therefore no finding. Any other is.
 *
 * A missing or unparseable report is also a failure: a scan that produced
 * no report is indistinguishable from a scan that found nothing, and the
 * point of this gate is that a green run means the check actually ran.
 *
 * Usage:  node .zap/assert-no-high-risk.mjs <report_json.json> [folder of the build's files]
 * Exit:   0 = no HIGH+ alerts   1 = HIGH+ found, or report unreadable
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';

/** ZAP riskcode: 3 = High (the top of the scale; "Critical" is not emitted). */
const HIGH_RISK_CODE = 3;

const CARD_NUMBER_RULE = '10062';

const reportPath = process.argv[2] || 'report_json.json';
const buildFolder = process.argv[3];
const builtFiles =
    buildFolder && existsSync(buildFolder)
        ? readdirSync(buildFolder, { recursive: true }).map((file) => basename(String(file)))
        : [];
const namesABuiltFile = ({ evidence }) =>
    /^\d{12,}$/.test(String(evidence)) && builtFiles.some((name) => name.includes(evidence));

/** GitHub Actions surfaces `::error::` lines in the job summary + annotations. */
const fail = (message) => {
    console.error(`::error::${message}`);
    process.exit(1);
};

let report;
try {
    report = JSON.parse(readFileSync(reportPath, 'utf-8'));
} catch (err) {
    fail(
        `ZAP HIGH+ gate could not read the scan report at "${reportPath}" ` +
            `(${err.message}). A missing report is treated as a FAILURE — it means ` +
            `the scan did not run to completion, not that it found nothing.`,
    );
}

const sites = Array.isArray(report.site) ? report.site : [];
if (sites.length === 0) {
    fail(
        `ZAP HIGH+ gate found no scanned site in "${reportPath}". The scan ` +
            `produced a report but recorded no target, so nothing was actually checked.`,
    );
}

const riskCodeOf = (alert) => {
    const code = Number(alert.riskcode);
    if (Number.isFinite(code)) return code;
    // Fall back to the human string ("High (Medium)") if riskcode is absent.
    return /^high|^critical/i.test(String(alert.riskdesc ?? '')) ? HIGH_RISK_CODE : 0;
};

const high = [];
let scanned = 0;
let fileNames = 0;

for (const site of sites) {
    const live = Array.isArray(site.alerts) ? site.alerts : [];
    const ignored = Array.isArray(site.ignoredAlerts) ? site.ignoredAlerts : [];
    scanned += live.length + ignored.length;
    for (const [alerts, allowlisted] of [
        [live, false],
        [ignored, true],
    ]) {
        for (const alert of alerts) {
            if (riskCodeOf(alert) >= HIGH_RISK_CODE) {
                const pluginId = String(alert.pluginid ?? alert.alertRef ?? 'unknown');
                const all = Array.isArray(alert.instances) ? alert.instances : [];
                const instances = pluginId === CARD_NUMBER_RULE ? all.filter((i) => !namesABuiltFile(i)) : all;
                if (instances.length < all.length) {
                    fileNames += all.length - instances.length;
                    if (instances.length === 0) continue;
                }
                high.push({
                    site: site['@name'] ?? '(unknown site)',
                    pluginId,
                    name: alert.alert ?? alert.name ?? '(unnamed alert)',
                    risk: alert.riskdesc ?? `riskcode ${alert.riskcode}`,
                    allowlisted,
                    urls: instances
                        .map((i) => i.uri)
                        .filter(Boolean)
                        .slice(0, 5),
                });
            }
        }
    }
}

if (fileNames > 0) {
    console.log(`ZAP HIGH+ gate: ${fileNames} "card number(s)" stand in the name of a file of this build (rule ${CARD_NUMBER_RULE}).`);
}

if (high.length > 0) {
    console.error(`ZAP HIGH+ gate: ${high.length} High/Critical alert(s) must be triaged:`);
    for (const a of high) {
        console.error(
            `  - [${a.pluginId}] ${a.name} — ${a.risk}` +
                `${a.allowlisted ? ' (ALLOWLISTED in .zap/rules.tsv — an IGNORE line does NOT clear a HIGH)' : ''}`,
        );
        for (const url of a.urls) console.error(`      ${url}`);
    }
    fail(
        `ZAP HIGH+ gate FAILED: ${high.length} High/Critical alert(s) in "${reportPath}". ` +
            `Fix the app — a HIGH cannot be cleared by adding it to .zap/rules.tsv. ` +
            `See docs/dast.md ("Triaging a finding").`,
    );
}

// Say what was checked, so a passing run is evidence the gate ran rather
// than an ambiguous silence.
console.log(
    `ZAP HIGH+ gate PASSED: 0 High/Critical alerts across ${scanned} alert group(s) ` +
        `in ${sites.length} site(s) from "${reportPath}".`,
);
