#!/usr/bin/env bash
#
# The gateway VM's half of its PKI — 5.6 follow-up (#4565), split by agent code
# execution Step H (#6552, owner decision 2026-12-21).
#
# ═══════════════════════════════════════════════════════════════════════════
# WHAT IS ON THIS VM, AND WHAT IS NOT
# ═══════════════════════════════════════════════════════════════════════════
#
# Until Step H this script generated the CA HERE, and its key stayed on the VM
# that runs model-written programs. A program that escaped its sandbox to this
# host could have signed itself any certificate the gateway or the app trusts.
#
# Now the CA lives on the owner's own machine (`offline-ca.sh`). This VM holds:
#
#   ca.crt            the CA's certificate, to verify clients against
#   server/tls.key    born here, never leaves
#   server/tls.crt    signed offline from this VM's CSR
#   jwt/*             the gateway's JWT signing key, born and used here
#
# and never a `ca.key`. `install` removes one left by the old layout.
#
# The PKI is still REGENERABLE rather than backed up (owner decision
# 2026-10-30): a server key or JWT key lost with the disk costs one `server-csr`,
# one offline signature and one `install`.
#
# ═══════════════════════════════════════════════════════════════════════════
# USAGE — run ON the gateway VM, as root
# ═══════════════════════════════════════════════════════════════════════════
#
#   sudo ./regenerate-pki.sh server-csr [--force]
#        makes the server key and the JWT key, and prints the server CSR.
#        Refuses if a server key is present; --force replaces it (the JWT key
#        too), having read what that costs below.
#
#   sudo ./regenerate-pki.sh install <ca.crt> <tls.crt>
#        installs the CA certificate and the server certificate signed
#        offline, after checking the pair, and removes any CA key, serial or
#        client key pair the old layout left behind.
#
#   sudo ./regenerate-pki.sh check
#        reports the layout and fails if a CA key is present.
#
# Then: systemctl restart openshell-gateway && systemctl is-active openshell-gateway
#
# ═══════════════════════════════════════════════════════════════════════════
# WHAT A NEW CA COSTS — READ THIS BEFORE INSTALLING ONE
# ═══════════════════════════════════════════════════════════════════════════
#
# The gateway authorises an inbound caller on `OU=openshell-user`, signed by
# the CA in ca.crt. Installing a different ca.crt
# INVALIDATES EVERY CLIENT CERTIFICATE the old CA signed — the app worker's and
# the harness scanner's — at the next restart. Re-issue them in the same window (their
# keys stay on the app VM; only new CSRs from the existing keys are signed).
#
set -euo pipefail

PKI="${OPENSHELL_PKI_DIR:-/etc/openshell/pki}"

die() { echo "regenerate-pki: $*" >&2; exit 1; }

require_root() {
    [[ $EUID -eq 0 ]] || die "must run as root — the keys are mode 0400 root:root."
}

cmd_server_csr() {
    require_root
    local force="${1:-}"
    if [[ -f "$PKI/server/tls.key" && "$force" != "--force" ]]; then
        # REFUSES BY DEFAULT, before anything is written: a script that
        # silently replaces a working key is a footgun whose failure shows only
        # when an inbound call is refused.
        echo "regenerate-pki: a server key is already present at $PKI/server. Replacing it needs a new offline signature before the gateway can serve again; re-run with --force if that is what you mean." >&2
        exit 2
    fi

    # The SAN carries the VM's own internal address, so it is DERIVED. A
    # hardcoded address fails verification on any other host.
    local ip
    ip="$(hostname -I | awk '{print $1}')"
    [[ -n "$ip" ]] || die "could not determine the internal IP."
    echo "regenerate-pki: internal address $ip" >&2

    install -d -m 0755 -o root -g root "$PKI" "$PKI/jwt" "$PKI/server"
    umask 077
    openssl ecparam -name prime256v1 -genkey -noout -out "$PKI/server/tls.key"
    openssl req -new -key "$PKI/server/tls.key" -out "$PKI/server/tls.csr" \
        -subj "/CN=openshell-server" \
        -addext "subjectAltName = DNS:openshell-gateway, DNS:localhost, IP:127.0.0.1, IP:$ip" 2>/dev/null

    # ── JWT: Ed25519 PKCS8, plus a 32-hex kid with NO trailing newline ────
    openssl genpkey -algorithm ED25519 -out "$PKI/jwt/signing.pem"
    openssl pkey -in "$PKI/jwt/signing.pem" -pubout -out "$PKI/jwt/public.pem"
    openssl rand -hex 16 > "$PKI/jwt/kid"
    truncate -s -1 "$PKI/jwt/kid"

    chown -R root:root "$PKI"
    chmod 0400 "$PKI/server/tls.key" "$PKI/jwt/signing.pem"
    chmod 0644 "$PKI/server/tls.csr" "$PKI/jwt/public.pem" "$PKI/jwt/kid"

    echo "regenerate-pki: sign this CSR offline (offline-ca.sh sign server), then run install." >&2
    cat "$PKI/server/tls.csr"
}

cmd_install() {
    require_root
    local ca="${1:-}" crt="${2:-}"
    [[ -f "$ca" && -f "$crt" ]] || die "usage: install <ca.crt> <tls.crt>"
    [[ -f "$PKI/server/tls.key" ]] || die "no server key — run server-csr first."

    # ── VERIFY, because a PKI that looks right and is not is the worst outcome
    openssl verify -CAfile "$ca" "$crt" >/dev/null || die "the server certificate does not verify against that CA."
    local want got
    want="$(openssl pkey -in "$PKI/server/tls.key" -pubout | sha256sum)"
    got="$(openssl x509 -in "$crt" -noout -pubkey | sha256sum)"
    [[ "$want" == "$got" ]] || die "the certificate is not for this VM's server key."
    openssl x509 -in "$crt" -noout -ext subjectAltName | grep -q 'DNS:openshell-gateway' \
        || die "the certificate's SAN does not name openshell-gateway."
    openssl x509 -in "$crt" -noout -ext extendedKeyUsage | grep -q 'TLS Web Server Authentication' \
        || die "the certificate is not a server certificate."

    install -o root -g root -m 0644 "$ca" "$PKI/ca.crt"
    install -o root -g root -m 0644 "$crt" "$PKI/server/tls.crt"
    rm -f "$PKI/server/tls.csr"

    # The old layout's CA key, its serial and the unused client pair it made.
    # shred first: rm alone leaves the key's blocks on the disk.
    local stale
    for stale in "$PKI/ca.key" "$PKI/ca.srl" "$PKI/client/tls.key" "$PKI/client/tls.crt"; do
        if [[ -e "$stale" ]]; then
            shred -u "$stale" 2>/dev/null || rm -f "$stale"
            echo "regenerate-pki: removed $stale" >&2
        fi
    done
    rmdir "$PKI/client" 2>/dev/null || true

    cmd_check
    echo "" >&2
    echo "regenerate-pki: installed. Restart the gateway so it loads the new material:" >&2
    echo "  systemctl restart openshell-gateway && systemctl is-active openshell-gateway" >&2
}

cmd_check() {
    local bad=0
    if [[ -e "$PKI/ca.key" ]]; then
        echo "regenerate-pki: A CA KEY IS PRESENT at $PKI/ca.key — it belongs off this VM." >&2
        bad=1
    fi
    printf '  ca subject:     %s\n' "$(openssl x509 -in "$PKI/ca.crt" -noout -subject 2>/dev/null | sed 's/subject=//')" >&2
    printf '  ca sha256:      %s\n' "$(openssl x509 -in "$PKI/ca.crt" -noout -fingerprint -sha256 2>/dev/null | sed 's/.*=//')" >&2
    printf '  server SAN:     %s\n' "$(openssl x509 -in "$PKI/server/tls.crt" -noout -ext subjectAltName 2>/dev/null | tail -1 | xargs)" >&2
    printf '  server expires: %s\n' "$(openssl x509 -in "$PKI/server/tls.crt" -noout -enddate 2>/dev/null | sed 's/notAfter=//')" >&2
    printf '  kid bytes:      %s (expected 32)\n' "$(wc -c < "$PKI/jwt/kid" 2>/dev/null || echo 0)" >&2
    printf '  signing.pem:    %s (expected 400 root:root)\n' "$(stat -c '%a %U:%G' "$PKI/jwt/signing.pem" 2>/dev/null || echo absent)" >&2
    printf '  files:          %s\n' "$(cd "$PKI" 2>/dev/null && find . -type f | sort | xargs)" >&2
    return "$bad"
}

case "${1:-}" in
    server-csr) shift; cmd_server_csr "$@" ;;
    install)    shift; cmd_install "$@" ;;
    check)      cmd_check ;;
    *) die "usage: $0 server-csr [--force] | install <ca.crt> <tls.crt> | check" ;;
esac
