# tei-embed — Hugging Face Text Embeddings Inference (CPU), with its Debian
# packages brought up to date. Retriever Phase 1.1; owner decision 2026-11-15
# (option B on #5687).
#
# WHY THIS FILE EXISTS. The upstream image, pinned below, carries Debian 12
# packages with fixes available (4 CRITICAL and 13 HIGH on 2026-11-15, all in
# the base layer: perl-base, apt, pcre2, openssl, brotli; none in TEI itself).
# The repository's Trivy gate blocks on exactly that class, so the image the
# production VM runs is this one: the same TEI binary and ONNX Runtime, with
# `apt-get upgrade` applied, scanned before it is published
# (.github/workflows/tei-embed-image.yml) and pinned by digest in the
# canonical Compose file.
#
# NOTHING ELSE CHANGES. No ENTRYPOINT, CMD, ENV, USER or file of ours: the
# router's arguments live in deploy/docker-compose.prod.yml, and the model is
# fetched into a volume at a pinned Hub commit, never baked in.
# `tests/guards/tei-embed-image.test.ts` holds the instruction set.
#
# The FROM digest is the benchmark's engine (TEI_CPU_IMAGE in
# scripts/retriever-benchmark/candidates.ts); the guard holds the two equal.
# Moving it is a reviewed change to both, after a TEI release: 1.9.4 -> 1.10.0
# (#5977) returned bit-identical embeddings for the chosen model; 1.10.0 ->
# 1.10.1 (#6169) differs by at most 2e-8 per component (cosine 1 - 1e-15).
FROM ghcr.io/huggingface/text-embeddings-inference:cpu-1.10.1@sha256:65757d88b73e0a897d63716e4069116e90789b3dd7524dab420133f175e3718f

# One layer: update, upgrade, and leave no package lists behind.
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get -y upgrade \
 && apt-get clean \
 && rm -rf /var/lib/apt/lists/*
