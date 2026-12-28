"""What a weekly full scan attacks, and where its hour goes. ZAP calls the last two functions by their names.

A page's scripts are files that the build made: the server hands them out and reads nothing of the
request. They were 146 of the 239 addresses the scan found as the owner of the seed workspace, and each
was attacked with every rule, one of which opens the address in a browser. They are still found and
read by the passive rules. The folders above them and the styles stay in the attack, so the part of the
server that hands out files is attacked too.

Without them that one rule still needed over an hour and a half for the owner's pages, so five jobs share them.
Each finds all of them and attacks its own part, which the job writes into `.zap/attacks`. What no part
names is the part of `the rest`, so a page is never left out by all five. The rule presses the buttons,
fields and boxes of a page one after the other and looks all of them up again after each, so its time grows
with the square of how many a page has. It does so three times for an address, and six times for one with a
parameter. The statement of applicability is one page of 93 rows, so its address with a framework is a part
of its own.
"""
from pathlib import Path

# Where the scan's action mounts the repository. ZAP loads this file without a `__file__`.
ATTACKS = Path("/zap/wrk/.zap/attacks")
BUILT_SCRIPTS = r"^https?://[^/]+/_next/static/chunks/.+$"
BELOW = r"(?:[/?].*)?"
PARTS = {
    "administration": f"admin{BELOW}",
    "registers": f"(?:assets|controls|evidence|findings|policies|tasks|vendors){BELOW}",
    "reports": rf"reports(?!/soa\?){BELOW}",
    "statement": r"reports/soa\?.*",
}


def left_out(attacks):
    """The addresses that this job does not attack, as regular expressions."""
    pages = {name: rf"https?://[^/]+/t/[^/]+/{path}" for name, path in PARTS.items()}
    if attacks == "everything":
        return [BUILT_SCRIPTS]
    if attacks == "the rest":
        return [BUILT_SCRIPTS, *(f"^{page}$" for page in pages.values())]
    return [BUILT_SCRIPTS, f"^(?!{pages[attacks]}$).*$"]


def zap_active_scan(zap, target, policy):
    for addresses in left_out(ATTACKS.read_text().strip()):
        if zap.ascan.exclude_from_scan(addresses) != "OK":
            raise RuntimeError("the scanner did not take the addresses to leave out")
    return zap, target, policy


def zap_pre_shutdown(zap):
    rules = [
        entry["Plugin"]
        for scan in zap.ascan.scans
        for host in zap.ascan.scan_progress(scan["id"])
        if isinstance(host, dict)
        for entry in host.get("HostProcess", [])
        if "Plugin" in entry
    ]
    for name, _, _, _, spent, requests, *_ in sorted(rules, key=lambda rule: -int(rule[4]))[:5]:
        print(f"{name}: {int(spent) / 60000:.1f} minutes, {requests} requests")
