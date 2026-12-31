# A copy to test the security of

A throwaway copy of the product on one machine, with invented people, for
Scanent or a person to attack (owner decision 874,
[the module map](inflect-business/islestone-module.md)). It is not staging and
never production: no test of this kind is run against production.

You need Docker, Node 24, this repository (`npm ci`) and Scanent's two images.
The copy keeps everything it makes in `.security-copy/`, which git ignores.

## 1. Start the copy

```bash
npm run security-copy -- env     # secrets of its own, made once
docker compose -f deploy/security-copy/docker-compose.yml --env-file .security-copy/env up -d --build
npm run security-copy -- seed    # once the app has made its tables, about a minute after it started
docker compose -f deploy/security-copy/docker-compose.yml --env-file .security-copy/env \
  cp https:/data/caddy/pki/authorities/local/root.crt .security-copy/ca.crt
```

The first build takes about a quarter of an hour. To test what production runs
instead of this checkout, sign Docker in to `ghcr.io`, give that image the
copy's name, and leave out `--build`:

```bash
docker pull ghcr.io/rodnapamet/inflect-compliance:latest
docker tag ghcr.io/rodnapamet/inflect-compliance:latest inflect-security-copy:local
```

The copy answers as `https://inflect.test`, inside its own Docker network
alone. Its certificate comes from an authority of its own (`ca.crt`). That
network leads nowhere: what a test makes the product fetch reaches neither the
internet nor another machine.

## 2. What stands in it

| | |
|---|---|
| Workspaces | `acme-projects` holds Islestone alone. `acme-corp` holds the compliance product. Neither may see anything of the other |
| People | `.security-copy/people.json`: address, workspace and role of each, and the one password they share |
| Agents | One in each workspace, which only reads. Its key, good for two weeks, is in `islestone.key` or `compliance.key` |
| The door for agents | `https://inflect.test/api/mcp`. The key says which workspace answers |

`npm run security-copy -- seed` can be run again: the earlier keys end and new
ones are made.

## 3. Two keys, held apart

Scanent sends nothing without a scope that a person signed. The person who
approves and the prober each have a key of their own, and Scanent refuses a
scope the prober signed itself.

```bash
scanent keygen --out approver-key.pem             # yours: keep it out of .security-copy/
scanent keygen --out .security-copy/prober-key.pem
```

Each command prints the public key, which the next steps ask for.

## 4. Write the scope, read it, sign it

```bash
npm run security-copy -- scope --target islestone \
  --approver "Your name" --role "Owner" --stop "who stops the run, and how" \
  --prober-key <the prober's public key> --days 3
```

`.security-copy/scope.islestone.json` says what may be asked, until when, and
who stops it: one address and four tools. Read it. Then sign it with your own
key. Nobody else can do this step for you, neither a colleague nor an agent.

```bash
scanent-probe scope sign --key approver-key.pem \
  --in .security-copy/scope.islestone.json --out .security-copy/scope.signed.json
```

`--target compliance` writes the scope of the other workspace.

## 5. Run it

First what it would ask, without asking it:

```bash
scanent-probe run --dry-run --scope .security-copy/scope.signed.json \
  --trusted-key <your public key> --prober-key <the prober's public key>
```

Then, from inside the copy's network:

```bash
docker run --rm --network inflect-security-copy_default --user "$(id -u):$(id -g)" \
  -v "$PWD/.security-copy:/work" -w /work -e NODE_EXTRA_CA_CERTS=/work/ca.crt \
  -e PROBER_KEY_FILE=/work/prober-key.pem -e MCP_TOKEN_FILE=/work/islestone.key \
  ghcr.io/rodnapamet/scanent-probe:<version> run \
  --scope scope.signed.json --trusted-key <your public key> --signing-key-env PROBER_KEY \
  --credential https://inflect.test/api/mcp=MCP_TOKEN --stop-file STOP --out report.json
```

A file named `STOP` in `.security-copy/` ends the run at its next request. The
result is `report.json` and `report.pdf`. Neither belongs in this repository,
which is public: what a report finds becomes a private note to the owner first,
and an issue once it is mended.

## 6. Throw it away

```bash
docker compose -f deploy/security-copy/docker-compose.yml --env-file .security-copy/env down -v
rm -r .security-copy
```

## What this covers, and what it does not

Today Scanent asks agents and their tools. These are not covered by it yet; the
copy holds what a wider version needs, or says what is missing:

| | In the copy |
|---|---|
| Signing in, sessions, password reset | The people of `people.json`, one of each role |
| One customer seeing another's data | Two workspaces, and a project whose texts stand in one of them only |
| A role doing what it may not | The same people: an owner and a reader in Islestone, four roles in the compliance product |
| Guests, public links, files | Not made by the seed. An owner makes them by hand once the copy runs |
| An assistant that answers with a model | Not switched on: it needs a model key and costs money |

What stands beside it: the nightly OWASP ZAP scan ([dast.md](dast.md)), the
nightly attacks on the assistant and the agents
([garak.md](ai-architecture/garak.md)), and the outside test after the launch
([the launch checklist](pm/launch-checklist.md)).

The targets are in `scripts/security-copy/targets.ts`. A tool added there is
held by `tests/unit/security-copy.test.ts` to what an agent may really call.
