# Inspect's STANDARD evaluations, for the model comparison (Inspect Phase 3,
# ../plan.json). An image of its own, beside the governed-run harness's: the
# published collection needs a newer inspect-ai than that harness pins, and
# the harness's records name the version they were made with.
#
# The base is pinned by digest and each package by exact version; the collection
# pins its own data by revision (BFCL by commit, IFEval and CoCoNot on Hugging
# Face), and downloads it when a run starts. git is what BFCL's download uses,
# and what fetches IFEval's scorer, which its authors publish on GitHub alone,
# at the revision the collection itself names.
FROM python:3.12-slim@sha256:5e2bdb1b0d542d5039cffb8181c65930093949194a65c365dfb1b0fe13a4fa5b

ARG INSPECT_AI_VERSION=0.3.298
ARG INSPECT_EVALS_VERSION=0.30.0
ARG ANTHROPIC_VERSION=2.25.0
ARG IFEVAL_SCORER_REVISION=0c495b2

ENV PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PYTHONDONTWRITEBYTECODE=1

RUN apt-get update \
    && apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/*

RUN pip install "inspect-ai==${INSPECT_AI_VERSION}" \
        "inspect-evals==${INSPECT_EVALS_VERSION}" \
        "anthropic==${ANTHROPIC_VERSION}" \
        mpmath==1.3.0 langdetect==1.0.9 \
        "instruction_following_eval @ git+https://github.com/josejg/instruction_following_eval@${IFEVAL_SCORER_REVISION}"

RUN useradd --create-home --uid 10001 inspect
WORKDIR /comparison
COPY --chown=inspect:inspect plan.json ./plan.json
COPY --chown=inspect:inspect standard/tasks.py standard/write_standard.py ./
USER inspect

ENTRYPOINT ["inspect"]
