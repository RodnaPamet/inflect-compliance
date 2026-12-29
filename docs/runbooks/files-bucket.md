# The files bucket: setting it up and moving to it

Uploaded files are kept on the production server's own disk. Part 1 makes a
Google Cloud Storage bucket in the EU for them and proves that it works. Part 2
moves the files there.

**Part 1 changes nothing for users.** After it, production still stores and
reads its files on the server. Part 2 starts only when you say so, in named
steps you approve one by one, and new files can be sent back to the server at
any time.

You need to be an owner of the Google Cloud project. Part 1 takes about 20
minutes, and each step can be done again without harm.

# Part 1. Setting it up

## Before you start

1. Open <https://console.cloud.google.com> signed in with your own account.
2. Click the **Cloud Shell** button at the top right (the `>_` icon). A black
   window opens at the bottom. Every command below is pasted there, one block at
   a time, followed by Enter.
3. Paste this. It names the project and fetches the files the steps use.

```bash
export PROJECT=hazel-design-419410 BUCKET=inflect-files-hazel
gcloud config set project "$PROJECT"
rm -rf ~/inflect && git clone --depth 1 https://github.com/RodnaPamet/inflect-compliance.git ~/inflect && cd ~/inflect
```

**It worked** if the last line on screen ends in `~/inflect ($PROJECT)$` or
similar, with no line starting `ERROR` or `fatal`. If Cloud Shell closes, paste
this block again before going on.

## Step 1. The bucket

```bash
gcloud storage buckets create "gs://$BUCKET" \
  --location=eu \
  --default-storage-class=standard \
  --uniform-bucket-level-access \
  --public-access-prevention \
  --soft-delete-duration=30d \
  --lifecycle-file=deploy/files-bucket/lifecycle.json
gcloud storage buckets update "gs://$BUCKET" --cors-file=deploy/files-bucket/cors.json --no-versioning
```

What each part does:

- `--location=eu`: the files are kept in the EU, in more than one place.
- `--uniform-bucket-level-access`: who may read is decided for the whole bucket,
  never file by file.
- `--public-access-prevention`: nobody can make a file public, by mistake either.
- `--soft-delete-duration=30d`: a deleted file can still be brought back for 30
  days. Google allows 3 to 90
  ([soft delete](https://docs.cloud.google.com/storage/docs/soft-delete)). Deleted
  files are paid for until then.
- `--lifecycle-file`: an upload that was started and never finished is thrown
  away after 8 days. It removes no finished file
  ([lifecycle](https://docs.cloud.google.com/storage/docs/lifecycle)).
- `--cors-file`: a browser on `https://app.inflect.bg`,
  `https://app.infleqt.io` and `https://audit.infleqt.io` may send a file straight to the bucket, with an
  address our server signed. No other site may
  ([CORS](https://docs.cloud.google.com/storage/docs/cross-origin)).
- `--no-versioning`: every file has a name of its own, so there are no older
  versions to keep.

**See that it worked:**

```bash
gcloud storage buckets describe "gs://$BUCKET" --format="yaml(location,uniform_bucket_level_access,public_access_prevention,soft_delete_policy,versioning_enabled,cors_config,lifecycle_config)"
```

It should say `location: EU`, `uniform_bucket_level_access: true`,
`public_access_prevention: enforced`, a soft delete of `2592000` seconds (30
days), the two addresses, and `AbortIncompleteMultipartUpload` with `age: 8`.

**If it says the name is taken** (HTTP 409): bucket names are shared by everyone
using Google Cloud. Stop here and say so, because the name is also written in the
repository.

**Undo** (only while the bucket is empty):
`gcloud storage buckets delete "gs://$BUCKET"`

## Step 2. The account that may use it, and nothing else

```bash
gcloud iam service-accounts create inflect-files --display-name="Inflect: uploaded files"
export ACCOUNT="inflect-files@$PROJECT.iam.gserviceaccount.com"
sleep 15
gcloud storage buckets add-iam-policy-binding "gs://$BUCKET" --member="serviceAccount:$ACCOUNT" --role=roles/storage.objectUser
gcloud storage buckets add-iam-policy-binding "gs://$BUCKET" --member="serviceAccount:$ACCOUNT" --role=roles/storage.legacyBucketReader
```

This is an account for the program, not for a person. It is given two roles on
this one bucket and none on the project, so it cannot see the database backups or
anything else:

- `storage.objectUser`: read, write and delete files, and send large ones in
  pieces.
- `storage.legacyBucketReader`: ask whether the bucket is there. The app's health
  check does that, and the first role does not include it
  ([roles](https://docs.cloud.google.com/storage/docs/access-control/iam-roles)).

**See that it worked:**

```bash
gcloud storage buckets get-iam-policy "gs://$BUCKET" --flatten="bindings[].members" --filter="bindings.members:$ACCOUNT" --format="value(bindings.role)"
gcloud projects get-iam-policy "$PROJECT" --flatten="bindings[].members" --filter="bindings.members:$ACCOUNT" --format="value(bindings.role)"
```

The first prints the two roles. The second prints **nothing**: the account has no
role on the project.

**Undo:** `gcloud iam service-accounts delete "inflect-files@$PROJECT.iam.gserviceaccount.com"`

## Step 3. A cost alert

```bash
gcloud services enable billingbudgets.googleapis.com
export BILLING="$(gcloud billing projects describe "$PROJECT" --format='value(billingAccountName.basename())')"
gcloud billing budgets create --billing-account="$BILLING" \
  --display-name="Inflect: file storage" --budget-amount=20 --calendar-period=month \
  --filter-projects="projects/$PROJECT" --filter-services=services/95FF-2EF5-5EA1 \
  --threshold-rule=percent=0.5 --threshold-rule=percent=0.9 --threshold-rule=percent=1.0
```

It sends an email to the billing administrators at 10, 18 and 20 a month, in the
billing account's own currency. `services/95FF-2EF5-5EA1` is Google's number for
Cloud Storage, so it covers the database backups' bucket too. **A budget only
warns.** It stops nothing and turns nothing off.

**See that it worked:** <https://console.cloud.google.com/billing/budgets> lists
"Inflect: file storage".

**Undo:** delete it on that page.

## Step 4. A size alert

```bash
gcloud monitoring policies create --policy-from-file=infra/alerts/policies/files-bucket-size.json
```

It emails the address the other production alerts go to once the bucket holds
more than 200 GB, deleted files that are still kept included. Google measures a
bucket once a day, so it can be a day late
([bucket size](https://docs.cloud.google.com/storage/docs/getting-bucket-size)).

**See that it worked:** <https://console.cloud.google.com/monitoring/alerting/policies>
lists "inflect files bucket is over 200 GB". An empty bucket reports no size, so
the chart stays empty until the first file.

**Undo:** delete it on that page.

## Step 5. The key, put on the server without showing it

```bash
bash deploy/files-bucket/store-key.sh
```

It makes a key for the account of step 2 and writes it into the server's settings
file as `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`. The names say S3 because
the bucket is spoken to in that common language. The key's secret is never
shown on the screen, and there is nothing to copy. The first time, it may take a minute to
connect.

**It worked** if it ends with `The key is in /opt/inflect/.env.prod on the VM.`
Nothing was restarted, and the running app does not have the key yet.

If it says:

- **"a bucket key is already set"**: an earlier one is there. Run
  `bash deploy/files-bucket/store-key.sh --replace` to make a new one in its place.
- **"the VM did not take the key"**: nothing changed. Run the command it names.
- **"the VM does not answer"**: the connection broke and nobody knows yet whether
  the key arrived. Nothing was deleted. Run the command it names a little later.
- **403 or a word like `restrictAuthTypes`**: the organisation forbids this kind
  of key. Stop here and say so; another way of signing in is needed
  ([HMAC keys](https://docs.cloud.google.com/storage/docs/authentication/hmackeys)).

**Undo:** see "Turning the key off" below.

## Step 6. Prove that it works

1. On GitHub: **Actions** → **VM check** → **Run workflow**, branch `main`, check
   `file-store`, **Run workflow**.
2. Approve the run when it asks.
3. Open the run and read the summary.

From the app's own program on the server, it writes a few small files under
`inflect-probe/` in the bucket and one of 8 MB in two parts, reads them back,
compares every byte, tries an upload address that must work and one that must
not, asks what a browser on each of our two sites is told, and removes everything
it wrote.

| What it says | What it means |
| --- | --- |
| `RESULT: the bucket works (16 of 16 steps)` | Done. |
| `NOT CONFIGURED: … not set` | The key is not on the server yet: step 5. |
| `no verdict: … older than it` | The server does not run the version with this check yet. Wait for the next release and run it again. |
| `FAIL reach the bucket: …(403)` | The second role of step 2 is missing, or the key is less than a minute old. |
| `FAIL reach the bucket: …(404)` | The bucket does not exist or has another name: step 1. |
| `FAIL write: …(403)` | The first role of step 2 is missing. |
| `FAIL a browser on … may upload: NOT_ALLOWED` | The second command of step 1 was not run. |
| Every step fails with `SignatureDoesNotMatch` | The key is damaged: step 5 with `--replace`. |

The check can be run as often as you like. It touches no stored file.

# Part 2. Moving to the bucket

Every step is a **VM apply** action: on GitHub, **Actions** → **VM apply** →
**Run workflow**, branch `main`, choose the action, and approve the run. Each has
a twin ending in `-preflight` that only reports. The log is public, so it shows
counts and sizes, never a file's name.

Do it on a quiet evening. Nobody has to stop working.

| # | Action | What it does | Users notice |
| --- | --- | --- | --- |
| 1 | `apply` | The app learns about the bucket. New files still go to the server. A file somebody deletes from now on is deleted in both places. | A restart of a minute or two |
| 2 | `files-copy` | Copies every file on the server to the bucket and reads each one back. Deletes nothing. | Nothing |
| 3 | `files-bucket-on` | New files go to the bucket. It proves the bucket first, and undoes itself if the app does not come back within 3 minutes. | A restart of a minute or two |
| 4 | `files-rows` | Copies what came in since step 2, then makes each record point at the bucket, but only where the bucket's file has exactly the size and fingerprint (SHA-256) the record holds. | Nothing |
| 5 | `files-remove-local`, **at least 30 days later** | Deletes the server's copy of each file the bucket holds, after comparing the two once more. Refused earlier. | Nothing |

**How to read a run.** The last line starts `RESULT:`. Green means the step did
all its work. Red with `NOT FINISHED` means its 15 minutes were up: run the same
action again, and it goes on from where it stopped. Red with a number of files
or records means those were left exactly as they were and still work; ask for
help with them.

**What changes for users.** A file is served from where its record says it is, so
this holds for new files after step 3, and for files already stored after step 4:

- A file published in the Trust Center can be downloaded. Until then that
  download refuses, because it needs an address only a bucket can give. It is
  the one download that asks for no sign-in: it opens what somebody published,
  through the link the visitor was given.
- A download of evidence is served from Google's address (`storage.googleapis.com`)
  through a link that works for a short time.

**If a run of step 3 is cut off** (cancelled, or the connection broke), run it
again. It asks the running app, not only the setting, and finishes what was left.
Steps 4 and 5 refuse until it has.

**If the server is rebuilt**, run steps 3 and 4 again: the choice is kept on the
server, so a new one sends new files to its own disk until then.

**Going back.** `files-bucket-off`, at any time and in any order: new files go
to the server again, and everything in the bucket is still read from it. It does
not move anything back. From step 3 on, never delete the bucket and never turn
its key off, because files exist only there. Files stored before step 3 are on
the server as well until step 5.

`rollback`, which puts back an earlier version of the server's set-up, refuses a
version from before the bucket once step 3 has run, because with it the app
could not read the files kept there.

# Looking after it

## Changing the key

A key does not expire. Change it if it may have leaked, and otherwise once a year.

```bash
export PROJECT=hazel-design-419410 BUCKET=inflect-files-hazel
gcloud config set project "$PROJECT"
rm -rf ~/inflect && git clone --depth 1 https://github.com/RodnaPamet/inflect-compliance.git ~/inflect && cd ~/inflect
bash deploy/files-bucket/store-key.sh --replace
```

It ends by naming **the key to keep**. Write that name down (it is not a secret).

1. Run the check of step 6. It uses the new key at once.
2. Run **VM apply** → `apply`, so the app uses it too. This restarts the app.
   **Do not go on until it is green:** until then the app uses the old key.
3. List the keys:

```bash
gcloud storage hmac list --long --service-account="inflect-files@$PROJECT.iam.gserviceaccount.com" --format="table(accessId,state,timeCreated)"
```

4. Turn off every one that is `ACTIVE` and is **not** the key to keep:

```bash
gcloud storage hmac update OLD_ACCESS_ID --deactivate
```

5. Run the check of step 6 once more. If something is wrong, the same command with
   `--activate` turns the key on again. If nothing is wrong after a day, delete
   it: `gcloud storage hmac delete OLD_ACCESS_ID`.

If the key script says the VM does not answer, turn no key off. Do what it says
first.

## Turning the key off

```bash
export PROJECT=hazel-design-419410 BUCKET=inflect-files-hazel
gcloud config set project "$PROJECT"
gcloud storage hmac list --long --service-account="inflect-files@$PROJECT.iam.gserviceaccount.com" --format="table(accessId,state,timeCreated)"
```

```bash
gcloud storage hmac update ACCESS_ID --deactivate
```

`--activate` turns it on again. Once production keeps its files in the bucket,
turning the key off makes every file there unreadable until it is on again.

## Bringing back a deleted file

Within 30 days, with the file's key (`FileRecord.pathKey`):

```bash
export PROJECT=hazel-design-419410 BUCKET=inflect-files-hazel
gcloud config set project "$PROJECT"
gcloud storage ls -L --soft-deleted "gs://$BUCKET/THE/KEY"
gcloud storage restore "gs://$BUCKET/THE/KEY#GENERATION"
```

The first of the two `storage` commands prints the `GENERATION`. The record in the
database is a separate matter: a file that was deleted in the product stays deleted
there.

# What was not proved when this was written

The commands' names and options were checked against the `gcloud` program
(version 570), and the check of step 6 against a stand-in that verifies the same
signatures. The move of part 2 was run against the same stand-in, a real database
and a real disk. None of it had been run against Google Cloud itself. Step 6 of
part 1 is what proves that, and `files-bucket-on` asks it again.
