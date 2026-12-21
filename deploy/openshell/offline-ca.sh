#!/usr/bin/env bash
#
# The OpenShell gateway's CA, kept OFF both VMs — agent code execution, Step H
# (#6552, owner decision 2026-12-21).
#
# ═══════════════════════════════════════════════════════════════════════════
# WHERE THIS RUNS
# ═══════════════════════════════════════════════════════════════════════════
#
# On the OWNER'S OWN MACHINE, never on `openshell-gateway` or
# `inflect-compliance`. It refuses to run on either.
#
# Until Step H the CA key was generated ON the gateway VM, beside the sandboxes
# it authorises. A program that escaped a sandbox to that host could then sign
# itself a client certificate the gateway accepts, or a server certificate the
# app would trust. Now the CA key exists only here, and the VMs hold
# certificates and their own keys:
#
#   gateway VM   ca.crt, server/tls.crt, server/tls.key, jwt/*
#   app VM       ca.crt, each client's tls.crt and tls.key
#
# A key is born where it is used and never moves. Only CSRs come here, and only
# certificates go back; both are public.
#
# ═══════════════════════════════════════════════════════════════════════════
# USAGE
# ═══════════════════════════════════════════════════════════════════════════
#
#   ./offline-ca.sh init                       # once; refuses if a CA exists
#   ./offline-ca.sh sign server  gateway.csr   # the gateway's server cert
#   ./offline-ca.sh sign client  worker.csr    # the app worker's client cert
#   ./offline-ca.sh sign scanner scanner.csr   # the harness scanner's
#
# `sign` writes the certificate to stdout. The CA lives in $OPENSHELL_CA_DIR,
# default ~/.openshell-ca, mode 0700. Keep that directory off any synced or
# backed-up folder you do not control: the key is the gateway's whole trust.
#
# Losing it costs a new CA and a re-issue of every certificate (README,
# "The PKI is REGENERABLE"), which is the same price as before Step H.
#
set -euo pipefail

CA_DIR="${OPENSHELL_CA_DIR:-$HOME/.openshell-ca}"

# The two production hosts. The CA key must never be created or used on either.
REFUSED_HOSTS=(openshell-gateway inflect-compliance)

die() { echo "offline-ca: $*" >&2; exit 1; }

refuse_production_host() {
    local h
    h="$(hostname -s 2>/dev/null || hostname)"
    for refused in "${REFUSED_HOSTS[@]}"; do
        [[ "$h" == "$refused" ]] && die "refusing to run on $h — the CA key must never be on a production VM."
    done
    return 0
}

# Lifetimes are fixed by kind, never chosen at the prompt: the same values the
# certificates carried when they were signed on the gateway VM.
days_for() {
    case "$1" in
        server)  echo 825 ;;
        client)  echo 365 ;;
        scanner) echo 90 ;;
        *) die "unknown kind '$1' (server, client or scanner)" ;;
    esac
}

cmd_init() {
    refuse_production_host
    if [[ -e "$CA_DIR/ca.key" ]]; then
        die "a CA already exists at $CA_DIR. A new one invalidates every certificate the old one signed; move the old directory aside yourself if that is what you mean."
    fi
    umask 077
    install -d -m 0700 "$CA_DIR"
    openssl ecparam -name prime256v1 -genkey -noout -out "$CA_DIR/ca.key"
    openssl req -x509 -new -key "$CA_DIR/ca.key" -sha256 -days 3650 -out "$CA_DIR/ca.crt" \
        -subj "/CN=openshell-ca/O=openshell" 2>/dev/null
    chmod 0400 "$CA_DIR/ca.key"
    chmod 0444 "$CA_DIR/ca.crt"
    echo "offline-ca: CA created in $CA_DIR" >&2
    echo "offline-ca: ca.crt is public; send it to both VMs. ca.key stays here." >&2
    openssl x509 -in "$CA_DIR/ca.crt" -noout -subject -enddate -fingerprint -sha256 >&2
    cat "$CA_DIR/ca.crt"
}

# The subject a client certificate must carry, by kind. The gateway authorises
# an mTLS caller by OU=openshell-user; the CN names which caller it is.
expected_cn() {
    case "$1" in
        client)  echo openshell-client ;;
        scanner) echo inflect-harness-scanner ;;
    esac
}

cmd_sign() {
    refuse_production_host
    local kind="${1:-}" csr="${2:-}"
    [[ -n "$kind" && -n "$csr" ]] || die "usage: sign server|client|scanner <csr>"
    [[ -f "$csr" ]] || die "no CSR at $csr"
    [[ -f "$CA_DIR/ca.key" ]] || die "no CA at $CA_DIR — run init first."
    local days
    days="$(days_for "$kind")"

    # A CSR whose signature does not verify was not made by the key it names.
    openssl req -in "$csr" -noout -verify 2>/dev/null || die "the CSR's own signature does not verify."
    local subject
    subject="$(openssl req -in "$csr" -noout -subject -nameopt RFC2253 | sed 's/^subject=//')"

    local ext
    ext="$(mktemp)"
    trap 'rm -f "$ext"' RETURN
    case "$kind" in
        server)
            [[ "$subject" == "CN=openshell-server" ]] || die "a server CSR must be CN=openshell-server, not '$subject'."
            # The SAN is the gateway's own: read off the CSR, which
            # regenerate-pki.sh derives from the VM's address. It must name
            # openshell-gateway, the name every client verifies against.
            local san
            san="$(openssl req -in "$csr" -noout -text | awk '/Subject Alternative Name/{getline; gsub(/^[ \t]+/, ""); print; exit}')"
            [[ "$san" == *"DNS:openshell-gateway"* ]] || die "the server CSR's SAN must name DNS:openshell-gateway (got '${san:-none}')."
            # `IP Address:` is how openssl prints an IP SAN; the extension
            # file wants `IP:`.
            printf 'subjectAltName = %s\nextendedKeyUsage = serverAuth\nbasicConstraints = critical, CA:FALSE\n' \
                "${san//IP Address:/IP:}" > "$ext"
            ;;
        client|scanner)
            local cn
            cn="$(expected_cn "$kind")"
            # openssl prints RFC2253 most-specific first: OU before CN.
            [[ "$subject" == "OU=openshell-user,CN=$cn" ]] || die "a $kind CSR must be CN=$cn/OU=openshell-user, not '$subject'."
            printf 'extendedKeyUsage = clientAuth\nbasicConstraints = critical, CA:FALSE\n' > "$ext"
            ;;
    esac

    # -extfile, never process substitution: bash's <(…) silently produces a
    # certificate with no extensions when this is run through sh.
    openssl x509 -req -in "$csr" -CA "$CA_DIR/ca.crt" -CAkey "$CA_DIR/ca.key" \
        -CAserial "$CA_DIR/ca.srl" -CAcreateserial \
        -out "$CA_DIR/last-$kind.crt" -days "$days" -sha256 -extfile "$ext" 2>/dev/null
    openssl verify -CAfile "$CA_DIR/ca.crt" "$CA_DIR/last-$kind.crt" >&2
    openssl x509 -in "$CA_DIR/last-$kind.crt" -noout -subject -enddate >&2
    cat "$CA_DIR/last-$kind.crt"
}

case "${1:-}" in
    init) cmd_init ;;
    sign) shift; cmd_sign "$@" ;;
    *) die "usage: $0 init | sign server|client|scanner <csr>" ;;
esac
