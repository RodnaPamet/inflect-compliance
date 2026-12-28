"""What the weekly full scan attacks, and where its hour goes. ZAP calls the two functions by their names.

A page's scripts are files that the build made: the server hands them out and reads nothing of the
request. They were 146 of the 239 addresses the scan found as the owner of the seed workspace, and each
was attacked with every rule, one of which opens the address in a browser. They are still found and
read by the passive rules. The folders above them and the styles stay in the attack, so the part of the
server that hands out files is attacked too.
"""

import threading
import time

BUILT_SCRIPTS = r"^https?://[^/]+/_next/static/chunks/.+$"


def zap_active_scan(zap, target, policy):
    if zap.ascan.exclude_from_scan(BUILT_SCRIPTS) != "OK":
        raise RuntimeError("the scanner did not take the addresses to leave out")
    threading.Thread(target=report, args=(zap,), daemon=True).start()
    return zap, target, policy


def report(zap):
    """For the trial of 28 December only: which rule is at work, every two minutes."""
    while True:
        time.sleep(120)
        try:
            for scan in zap.ascan.scans:
                for host in zap.ascan.scan_progress(scan["id"]):
                    if isinstance(host, dict):
                        for entry in host.get("HostProcess", []):
                            plugin = entry.get("Plugin")
                            if plugin and plugin[3] != "Pending" and int(plugin[4]) > 20000:
                                print("PROGRESS", time.strftime("%H:%M"), scan["progress"], plugin, flush=True)
        except Exception as problem:  # the trial only watches
            print("PROGRESS", problem, flush=True)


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
