# tools

Maintenance scripts for the corpus. All are run from the repository root.

## validate_corpus.py

Corpus-wide integrity check. **Run after every merge, before committing.**

```
python3 tools/validate_corpus.py
```

Checks unique clause and document ids, unique document titles, that every
`clauseOrder` id resolves, that no clause is orphaned, that every authority
clause has a non-empty gap and at least one citation, that every citation has
a url and a quote, that key order matches the documented schema for clauses,
citations and documents, and that every `{{field}}` used in a body or gap is
declared by each document that includes the clause. Every one of these has
caught a real defect at least once.

Also checks every verified authority clause's `checkedDate`: that it's
present, a real calendar date, and not in the future (the key-order check
above only catches the field missing entirely, not present-but-empty or
garbage). And it enforces a recheck cadence — since Phase 4.3, a
per-category one, not a single global window. `config/staleness.json`
gives each of the eight categories its own fatal/warn month pair (law
in a faster-moving category — Hiring, During employment, Ending
employment, Real Estate — goes stale sooner than Confidentiality & IP
or Estate Planning); a clause used by documents in more than one
category (12 clauses, as of the migration that added this) is held to
the strictest — lowest — fatal/warn pair among every category any of
those documents carries, never the most lenient. A verified clause past
its fatal threshold fails the build, since "verified" against a source
checked that long ago isn't the same claim as verified now; a non-fatal
heads-up prints for anything in the warn window so a clause due for
recheck shows up before it turns into a hard failure. The script also
prints how many clauses these category-specific thresholds newly flag
(fatal or warn) that the old single 24-month/18-month window would not
have — the real, measured effect of tightening the window, not just an
assertion that it's tighter (0 today, since the whole corpus is recent).
Exercised by `tests/validate_corpus/test_staleness.py` against a
synthetic corpus with its own small fixture config, independent of
whatever month values `config/staleness.json` actually holds.

Also, since Phase 4.3, every verified authority clause citing a
California statute (a citation whose `url` is `leginfo.legislature.ca.gov`
— this project's own convention for a primary-source statute citation;
case law cites `courtlistener.com` or `courts.ca.gov` instead, never
`leginfo`) must carry `effectiveCycleChecked >=` the current year. CA
statutory amendments generally take effect each January 1, a cadence a
12/18/24-month window doesn't track on its own — a clause in a
slow-moving category could otherwise go up to two Jan-1 cycles without a
recheck. `effectiveCycleChecked` is an optional key, present only on the
authority clauses it applies to, and when present must be the last key
(`AUTH` plus one trailing key) — see `add_effective_cycle_checked.py`
below for the one-time backfill.

Also checks that every document has one or two categories (never zero, never
three — the picker's filter is built on documents being in a small, known
set of categories) and that every category name is one of the eight declared
in the script. It then prints an explicit reconciliation: per-category counts
sum to more than the document count whenever a document carries two
categories (several "Hiring" documents are also "During employment", for
instance) — real, not a bug, but easy to misread as one if the two numbers
are quoted without the reason they differ.

It also reports (does not fail on) coverage of `verification/*.md` against
current document ids. That folder is **not** 1:1 with `documents.json` and
its file count should never be quoted as a document-count proxy: most files
are one per-document build note, but roughly twenty are batch or process
notes — a wave's `granularity-pass-*`, a `checklist-audit-phase*`, a
`nine-item-audit-*`, an N`th-document-*` milestone note, a `*-gap-fix` — that
were never about a single document, and a further ~60 per-document notes
predate a later id or filename change and no longer match by exact id. The
report lists current documents with no matching note under any `_`/`-`
normalization of their id, so that real gap (as of this writing, 57
documents) stays visible instead of being masked by the folder's total count
looking close enough to 740 to seem fine.

Since Phase 2.1, it also validates every document's `fields[]` against
`schema/field.schema.json` — loaded at runtime rather than re-typed here, so
the schema file stays the single source of truth. Checks per field: key
order, that all required keys (`id`, `label`, `type`, `required`) are
present, that `type` is one of the schema's enum values, that `id` matches
the schema's id pattern, and that `label` is non-empty. It also runs the
`{{field}}`-usage check in the other direction — a field a document declares
but no clause body or gap ever substitutes is just as much a defect as an
undeclared field being used, and this direction caught 4 real ones on the
corpus the day it was added (`pto_request`, `salary_change`, and
`interview_scorecard` each had a dead `companyName`; `testamentary_trust_info_sheet`
had a dead `testatorCounty` — see git history around the Phase 2.1 migration
commit). Finally, it validates `showIf` (present on no field in the corpus
yet, but exercised by `tests/validate_corpus/test_showif.py` against a
synthetic corpus): a field's `showIf.field` must name another field in the
same document, never itself, and the full set of `showIf` edges across a
document must not contain a cycle (checked via DFS from every field that has
one).

Since Phase 2.2, it also validates `schema/fields/*.json` (the shared field
library — see `build_field_library.py` below): every entry has the required
`id`/`label`/`type`, a valid `type`, and a unique `id` across all library
files; every document field's `sharedFieldId`, when present, resolves to a
real entry whose `type` agrees with the field's own. It reports (does not
fail on) what percentage of all field instances resolve to a shared
definition, against the 80% target set by the master plan — currently
80.0%. Exercised by `tests/validate_corpus/test_shared_fields.py` against a
synthetic corpus, since the real one is currently too clean to trigger any
of these on its own.

Since Phase 2.2b, it also lints every `whyWeAsk`/`helpText` string —
wherever one can appear, a shared field library entry or a document
field's own — against `lint/advisory_phrases.json` (phrases like "you
should", "we recommend", "make sure to"), case-insensitively. This is the
one place the project's "inform, never advise" rule is checked
mechanically rather than relying on review alone. Exercised by
`tests/validate_corpus/test_advisory_lint.py`.

Since Phase 2.4, it also validates clause-level `includeIf`: a
`clauseOrder` entry can now be `{id, includeIf}` instead of a bare
clause id, and every `includeIf.field` must name a field the document
declares, with exactly one of `equals`/`notEquals` set (both or neither
is a condition nothing can execute). Beyond per-entry shape, it
enumerates every real combination of a document's conditional fields
(each one contributing a binary "condition holds / doesn't" split —
enumerated exactly up to 64 branches, sampled beyond that rather than
skipped) and fails if any branch would render zero clauses. It also
extends the existing "every declared field is used" check: a field
referenced only by a `showIf` or `includeIf` condition, with no literal
`{{field}}` anywhere, still counts as used — it changes what the
assembled document looks like even without ever appearing in its text.
Exercised by `tests/validate_corpus/test_include_if.py` against a
synthetic corpus, since nothing in the real one uses `includeIf` yet.

Since Phase 5.1/5.2, also validates `search/lay_terms.json` and
`search/intake_flow.json` when either exists: every document needs a
non-empty, non-blank `lay_terms.json` entry kept in sync with the
corpus (no missing or extra ids — a document added or removed without
updating this file would otherwise go unnoticed until someone
searched for it); every declared category needs an `intake_flow.json`
entry with 2-4 narrowing questions, each with 2-4 options carrying a
real id/label and a string `keywords` field. The advisory-phrase lint
above extends to both files' user-facing text (a lay phrasing or an
intake prompt/option label is exactly the kind of prose "inform, never
advise" has to hold for, same as `whyWeAsk`/`helpText`). Exercised by
`tests/validate_corpus/test_search_data.py` against a synthetic
corpus.

## migrate_fields.py

```
python3 tools/migrate_fields.py        # dry run — prints a report, writes nothing
python3 tools/migrate_fields.py --write  # applies the migration to data/documents.json
```

One-time migration from the old field shape (`id`, `label`, `placeholder`,
`required`) to the one `schema/field.schema.json` now requires (adds `type`
and, where derivable, `example`). It infers each field's `type` from its id
alone, by splitting the camelCase id into lowercase words (keeping an
all-caps acronym like `DOB` or `SSN` as a single token) and matching against
curated word sets — some types match on *any* word in the id (`date`,
`email`, `phone`, `county`, `percent`, `address`), others only on the *last*
word, i.e. the head noun (`money`, `integer`, `longtext`), specifically
because matching anywhere produces real false positives in this corpus:
`payPeriodType` contains "pay" only as a modifier, not as the field's actual
meaning, and `mandateBasis` contains the substring "date" without being a
date. `example` is derived with the same e.g.-prefix-stripping and
instruction-field-override logic `tests/golden/golden.js` already used to
build fixtures, so the two stay in sync rather than drifting.

Before writing anything, it round-trips the untouched corpus through
`json.dump(..., indent=2, ensure_ascii=False)` plus a trailing newline and
confirms the result is byte-identical to the file on disk — a dump without
those exact settings reformats the entire 1.6MB file into a 39,000+ line
diff, which happened once during manual edits (see `GOLDEN_REVIEW.md`) and
is exactly the kind of mistake a migration touching every field in the
corpus can't afford to repeat. Already run once, for the full migration
(3,975 fields across 740 documents); re-running it now against the
post-migration file is a no-op, since every field already has a `type`.

## build_field_library.py

```
python3 tools/build_field_library.py         # dry run — prints the coverage report, writes nothing
python3 tools/build_field_library.py --write  # writes schema/fields/*.json and links documents.json
```

Phase 2.2's one-time build of the shared field library. Ranks every
reused field id (appears in 2+ documents) by frequency and takes as many
as it takes — not a fixed count picked up front — to cover 80% of all
field instances in the corpus, since that's the actual acceptance bar
(the master plan's "40 most frequently reused fields" is a starting
point, not the total; the real long tail needs 172 ids to clear 80%).
Before trusting a field id as the join key between a document field and
its shared definition, it asserts the one thing this whole approach
depends on: no field id maps to more than one `type` anywhere in the
corpus (true today — checked, not assumed). Writes one JSON file per
type bucket under `schema/fields/` (`people.json`, `entities.json`,
`dates.json`, `money.json`, `addresses.json`, `locations.json`,
`text.json` — grouping by type rather than the plan's illustrative
semantic categories because type is objective and already verified
consistent, where a hand-picked category couldn't be checked for
correctness at this scale), then adds `sharedFieldId` (same string as the
field's own `id`) to every linked field in `data/documents.json`,
appended last since that's where the schema puts it — inserting it
anywhere else would silently violate validate_corpus.py's canonical key
order check, which is exactly what the first version of this script did
before being caught and fixed. Same before-writing round-trip safety
check as `migrate_fields.py`. Deliberately leaves `whyWeAsk`/`helpText`
unset on every entry — that's Phase 2.2b.

Already run once: 172 definitions, 3,177/3,971 field instances (80.0%)
linked.

## add_why_we_ask.py

```
python3 tools/add_why_we_ask.py         # dry run
python3 tools/add_why_we_ask.py --write  # writes whyWeAsk into schema/fields/*.json
```

Phase 2.2b's one-time write of `whyWeAsk` text into the shared field
library — plain, factual, non-advisory sentences, one per library id,
from a hardcoded dict in the script. Aborts instead of guessing if the
library and the dict ever disagree on which ids exist (missing text for
a real id, or drafted text for an id no longer in the library), so a
future library change can't silently go undocumented. Deliberately
covers only the 172 ids in `schema/fields/`, not the ~650 field ids
outside it — see `DECISIONS.md` for why that's a scope decision made on
purpose, not a gap to close later by generating something generic for
the rest. Every string it writes is checked against
`lint/advisory_phrases.json` before being trusted (both by hand before
the first `--write`, and by `validate_corpus.py` on every run after).
Already run once: 172/172 entries.

## add_effective_cycle_checked.py

```
python3 tools/add_effective_cycle_checked.py          # dry run — prints a report, writes nothing
python3 tools/add_effective_cycle_checked.py --write   # writes effectiveCycleChecked into data/clauses.json
```

Phase 4.3's one-time backfill of `effectiveCycleChecked` onto every
verified authority clause that cites a California statute (same
`leginfo.legislature.ca.gov` detection `validate_corpus.py` uses).
Backfills the value from the year of the clause's own `checkedDate`,
which is always a correct starting point — checking a clause in, say,
September of a given year inherently happens after that year's own
January 1, so the check already reflects anything that took effect on
that cycle. Same before-writing round-trip safety check as
`migrate_fields.py`/`build_field_library.py`. Already run once: 3,568
verified authority clauses cite a CA statute; all 3,568 backfilled.

## merge_guard.py

```
python3 tools/merge_guard.py <pre-merge-commit>
```

Compares a pre-merge snapshot against the working tree and fails if any
pre-existing clause or document was **modified or dropped**.

This exists because merging a worker branch resolves conflicts in the two
large JSON arrays by union — appending items whose ids are new and otherwise
keeping the current copy. That is correct for additions, which is all a
worker normally produces, but it silently reverts *edits to clauses that
already existed on both sides*, with no conflict reported. A gap note added
during expansion was lost that way once. Run this whenever an edit to an
existing clause is in flight, and prefer to make corpus-wide corrections
while no workers are running.

In CI (`.github/workflows/ci.yml`) this only runs on pull requests, against
the PR's actual base branch — never on a direct push. A direct push isn't a
merge, and this project's own history is full of legitimate direct commits
that edit existing content on purpose (every citation fix is one); gating
every push on "did anything change since the last commit" would fail on
every one of those. First version of the CI job got this wrong and failed
its own author's next commit over a one-field placeholder fix — fixed by
scoping the job to `pull_request` only.

## recheck_citations.py

```
python3 tools/recheck_citations.py [N] [host-substring ...]
```

Re-fetches stored citation URLs and re-checks that each quote is still a
verbatim substring of what comes back.

Quote verification at write time proves a quote was in text the author
fetched; it cannot tell you whether the stored URL still returns that text.
The first sampled run found a citation whose URL resolves to a version-picker
rather than to statutory text, because two versions of the section are on
file and the publisher disambiguates them only through a form submission.

Defaults to statutory publishers. Pass `courtlistener` deliberately and only
when no expansion workers are running, since they share that quota.

Read failures sceptically. Every failure investigated so far but one has
been a defect in the checker rather than in the corpus: a leginfo session
reused across a long run and silently expiring, and tag-stripping in both
directions. Neither way of stripping tags is right for every publisher —
dropping them joins words that markup merely wrapped (Cornell puts a defined
term in its own element mid-sentence), while replacing them with a space is
what separates list items that leginfo puts one per element, where dropping
them yields ";4. Names". The script now accepts a quote if either spelling
matches. Retry with a fresh session and check normalization before reporting
a defect.

## wave_agent_prompt.md

The canonical prompt for a corpus-expansion worker, one per category per wave.
Was previously retyped from memory into every `Agent` call, which is exactly
the drift risk `validate_corpus.py` exists to prevent for the corpus itself —
so it is versioned here instead. Notably fixes the shared-scratchpad
collision: earlier waves told each agent to "use a private directory named
for yourself," which is a convention, not a guarantee, and one agent's
`build.py` was in fact overwritten mid-run by another agent's file of the
same name in the shared session scratchpad. The fix is structural rather than
a naming rule: every agent already has its own git worktree that no other
agent can see, so the template now says to use that, not the scratchpad, for
every temporary file.

## recheck_all.py

```
python3 tools/recheck_all.py [--hosts statutory|courtlistener|all] [--out PATH]
                              [--delay SECONDS] [--run-date YYYY-MM-DD] [--limit N]
```

The whole-corpus version of the sampler. Two things make a full pass
practical: citations share URLs (about 2.7 quotes per unique URL), so each
URL is fetched once and every quote citing it is checked against that one
fetch; and results are appended to a JSONL as they are produced, so a
container restart resumes rather than starting over — pass the same `--out`
and it skips URLs already recorded.

Since Phase 4.5, results go to `recheck/history.jsonl` by default (not a
root-level file), and "already recorded" means "already recorded *in this
run*" (same `checkedAt` date), not "ever" — a later scheduled run
re-checks every URL from scratch instead of skipping it forever after its
first pass, which is what makes this schedulable at all. `--run-date`
overrides the run's own date (default: today); `--limit N` caps how many
URLs one invocation checks, for spreading a full sweep across several
scheduled runs instead of doing all ~3,400 statutory URLs in one sitting.
`done_for_run()` — the pure function behind this — is tested directly
(no network) in `tests/tools/test_recheck_all_resume.py`, since exercising
`main()` for real would mean live network requests in a test. The
per-citation status decision itself (`RATE_LIMITED`/`EMPTY`/
`UNRESOLVED_URL`/`BLOCKED`/`PASS`/`MISMATCH`) is its own pure function,
`classify_status()`, for the same reason — same test file.

`BLOCKED` (added validating Phase 4.5 against the real corpus) means a
leginfo page came back as a >500-byte Cloudflare JS bot-challenge page
(`<title>Just a moment...</title>`, referencing
`challenges.cloudflare.com`) instead of real content — confirmed live on
`billTextClient.xhtml` (enrolled bill text) URLs. curl can't execute the
challenge, so this is recorded as honestly untested, same reasoning as
`RATE_LIMITED`, instead of reporting a false `MISMATCH` on every quote
checked against it (131 of them, in the validation run, before this
status existed).

**PDF extraction is environment-dependent — verify it before trusting
an `EMPTY`/`MISMATCH` on a PDF-hosted citation.** `extract_pdf()` needs
`pypdf` and `pdfminer.six` importable under whichever `python3` runs this
script; if neither is, every PDF citation reports a false `EMPTY`, silently
(an `ImportError` inside `except Exception: pass` looks identical to a
real, empty extraction). This is not theoretical: it happened validating
this phase (8 `courts.ca.gov` PDF URLs, 52 citations, all false — one
confirmed directly as a real, live, 254,886-byte, 17-page PDF). `pip
install pypdf pdfminer.six` is not automatically safe either — in that
same environment it fixed the import but then crashed the whole script
outright with a native ABI conflict against the pre-installed system
`cryptography` package. There is no requirements-pinning setup in this
project to fix this into; treat any PDF-hosted citation's result with
suspicion until you've confirmed `extract_pdf()` actually returns text
for a known-good PDF in the environment you're running from. See
`DECISIONS.md`'s Phase 4.5 entry for the full writeup.

Only `--hosts statutory` is actually schedulable unattended: the
CourtListener curl path is WAF-blocked (see the
`courtlistener_recheck_results.jsonl` section below) and always produces a
false `MISMATCH`, so `--hosts courtlistener`/`all` now prints a loud
warning and should only ever be run through the CourtListener MCP tools in
an agent session instead — the same split `watcher/README.md` documents
for the same underlying constraint.

After a run, `tools/recheck_findings.py` turns the latest run's `EMPTY`
(dead link), `UNRESOLVED_URL` (dead link), and `MISMATCH` (quote no longer
matches) statuses into `recheck/findings.json` — a single JSON object
(`runDate`, `totalChecked`, `findings[]`), not JSONL, specifically so a
fully clean run still records that a run happened rather than looking
identical to "never run." `RATE_LIMITED` is deliberately not a finding —
it's untested, not failed, same reasoning as `recheck_all.py` itself.
`tools/promotion_report.py` reads this file and surfaces a dead-link/quote-
mismatch count — the Phase 4.5 deliverable. Tested against a synthetic
`recheck/history.jsonl` in `tests/tools/test_recheck_findings.py`.

Handles PDFs, which matters more than it sounds: a slip opinion or the CACI
volume fetched as text looks like an empty page, so without extraction every
PDF citation reports a false `EMPTY`. A smoke run before that was added
produced 48 of them.

Statuses are deliberately distinct. `UNRESOLVED_URL` means the page carried
no statutory text at all — a broken citation, not a wrong quote. `EMPTY`
usually means a session expired or a fetch failed. Only `MISMATCH` is a claim
about the quote, and even then check normalization first.

**Assume a high failure rate is this script before you assume it is the
corpus.** The first full run reported 159 EMPTY and 51 MISMATCH in its first
1,631 checks. Every one was a bug here:

- All 159 EMPTY were leginfo at exactly 0 bytes. The JSF session had expired
  and the re-seed only fired on a loop counter, so once a session died every
  later fetch failed the same way. It now re-seeds and retries the moment a
  leginfo body comes back empty.
- The mismatches were PDF extractor disagreement. `extract_pdf` returned the
  first extractor that succeeded, while a quote had been verified against the
  other — one inserts mid-word spaces, the other preserves justified spacing.
  It now returns both texts and accepts a quote found in either.

After that fix the same population came back 1,315 PASS to 1 MISMATCH — and
the one remaining mismatch was also this script. California slip opinions
carry marginal line numbers, which extraction interleaves into the prose, so
a quote spanning a line break reads "what should 20 happen" and matches
neither extractor (they do not even agree on which number lands where).
`extract_pdf` now offers a third candidate with standalone one- and two-digit
numbers removed — an extra way to match, never a replacement, since the
unmodified texts are still checked first.

A long run was also killed outright, almost certainly for memory: pdfminer
holds a whole page tree at once, and doing that on a multi-megabyte volume is
enough to lose the process. Files over 12 MB now go through pypdf only.

A failure rate above a percent or so is a signal to debug this script, not to
start writing up findings.

Run `--hosts courtlistener` only when no expansion workers are running: they
share that quota, and exhausting it stops their research mid-document.

As of the session that added `courtlistener_recheck_results.jsonl` below,
`--hosts courtlistener` no longer works at all: CourtListener's AWS WAF
returns a JavaScript bot-challenge page to `curl` for that host, even on a
single isolated request, so every result in a curl-based run against it is a
false MISMATCH (the "body" fetched is a ~2.4 KB challenge stub, not the
opinion). Statutory hosts are unaffected. Verifying CourtListener-hosted
citations now goes through the CourtListener MCP tools instead (see below),
not this script.

## courtlistener_recheck_results.jsonl / courtlistener_recheck_todo.json

A from-scratch re-verification of every CourtListener-hosted citation in the
corpus (`opinion_id`s extracted from stored URLs), run via the CourtListener
MCP tools (`read_document`, `call_endpoint`) rather than curl, since those
tools use CourtListener's real API and are not WAF-gated the way `curl`
against `www.courtlistener.com` is.

`courtlistener_recheck_results.jsonl` accumulates one JSON line per citation
already checked (`clause`, `url`, `cite`, `case`, `status`, `quote`).
`courtlistener_recheck_todo.json` lists the opinion URLs (grouped, with their
citing clauses) not yet checked. A firing pulls a batch off the todo file,
appends confirmed results to the results file, and commits both — so the
work resumes exactly where it left off across sessions and container
restarts, the same resumability pattern as `recheck_all.py`'s own JSONL, just
split into two files because the MCP tools can only be called from an agent
turn, not from a standalone Python subprocess the way curl can.

The binding constraint is CourtListener's own account-wide API quota (50
requests/hour, 125/day, shared across every tool that hits it — check with
`get_api_usage` before a run) — not compute. Running many verification agents
in parallel against it does not go faster; it just contends for the same
budget and produces a wall of quota-exhaustion errors instead of results,
which is what happened the first time this was tried (parallel batches, most
of it wasted). One agent, one opinion at a time, checking quota headroom
first, is the only version of this that actually makes progress.

A MISMATCH from this pass is not automatically a corpus defect — the same
false-failure sources documented above for `recheck_all.py` apply (PDF
extraction quirks, line-number noise), plus a class specific to RECAP
federal-pleading text: every line is numbered 1-28, and that can collide
with a real short number sitting next to one (e.g. "9 U.S.C." wrapped across
a line boundary reads as two adjacent stray digits). Investigate before
concluding the corpus is wrong; two confirmed real defects this way
(`patentassign_hired_to_invent`'s Standard Parts quote — wrong quote-mark
style, then a separately-discovered silent truncation — and
`mandatoryarb_current_status`'s citation URL pointing at a docket listing
page instead of the actual order) are already fixed as of this writing.

## regression.js

Headless browser check of the application against the current corpus.

```
python3 -m http.server 8933 &
NODE_PATH="$(npm root -g)" node tools/regression.js
```

Confirms that the per-category document counts are level (the wave rotation
keeps them within one of each other), that the most recently added documents
assemble with no raw `{{field}}` placeholders in body or gap, that the output
screen renders clause blocks and badges, and times the contract reader.

It derives both the expected category spread and the documents to exercise
from the corpus itself — documents are appended, so the tail of the array is
the newest wave — rather than naming them, so it does not need editing as the
corpus grows.

Two console errors are expected in this sandbox and are not defects: the
Google Fonts stylesheet is deliberately aborted by the script itself
(`page.route(...).abort()`, so this one happens in any environment, CI
included), and the Supabase client on jsDelivr is unreachable through this
sandbox's egress proxy. Neither fails the run — only real structural
problems (category imbalance, a document that fails to assemble, a leaked
`{{field}}` placeholder anywhere including the final rendered output) set
the exit code, which is what CI (`.github/workflows/ci.yml`) actually
gates on. In an unrestricted environment (CI included) the Supabase error
won't happen at all, since jsDelivr is reachable — console-error count is
reported but never asserted against, precisely because it legitimately
differs by environment.

## wizard_regression.js

```
python3 -m http.server 8933 &
node tools/wizard_regression.js
```

Phase 2.3's full-corpus acceptance check for the generic wizard renderer
(`renderWizard()`/`renderWizardStep()` in app.js). Drives all 740
documents through the real step-by-step path: fills every currently
visible field with its own `example` value, clicks Next through every
step, reaches the review screen, submits, and fails on a step that never
advances, a document that never reaches review, or a leaked `{{field}}`
brace in the review screen or the final rendered output. Companion to
`regression.js`, which exercises `assembleDocument()`/`renderOutput()`
directly and was and still is unaffected by this phase, since it never
goes through the wizard UI at all.

This is what caught the first version of the money/integer/percent
validators being too strict: a stricter full-format regex rejected real
corpus examples like `"$25,000 cash"` and `"10,000,000 shares of common
stock"` on 15 real documents, found by running this script against the
real corpus before trusting the validator, not by guessing what formats
to allow.

## tests/wizard/wizard_unit.js

```
python3 -m http.server 8933 &
node tests/wizard/wizard_unit.js
```

Phase 2.3/2.4 behavioral checks for the specific claims `wizard_regression.js`'s
happy-path walk doesn't exercise: a field with `showIf` actually hides/
shows and an all-hidden step is actually skipped (against a synthetic
document — no field in the corpus sets `showIf` yet); validation
actually blocks on an empty required field and a malformed email, and
does *not* block on a blank optional field or a realistic money value; a
`sensitive` field gets `data-sensitive` and a note in the DOM (against
`ein_info_sheet`, the one document with a sensitive field); the review
screen's Edit button jumps back to the right step and focuses the right
input; draft resume restores the step the person was on, not always
step 0; and a clause with `includeIf` is actually included/excluded from
`assembleDocument()` and described correctly in both the output
screen's conditional-clauses note and the plain-text export (against a
synthetic document and clauses pushed into `state.documents`/
`state.clauses` — no clause in the corpus sets `includeIf` yet). Each
check failed once for a real reason while this was being written (a
validator too strict, a test that forgot `showScreen()` so nothing could
receive real DOM focus) before being fixed — not written blind and
trusted.

## tiering.py

```
python3 tools/tiering.py           # recompute, write tiers.json, print summary
python3 tools/tiering.py --check   # recompute in memory, exit 1 if tiers.json on
                                    # disk doesn't match (the CI staleness gate)
```

Phase 3.1's tier computation — every document gets Tier A/B/C from
objective, already-real signals, never assigned by hand. Tier B needs a
complete field schema (every field has `type` and a resolvable
`whyWeAsk`, directly or via `sharedFieldId`), every authority clause
verified and within its category's fatal staleness threshold (Phase
4.3's `config/staleness.json`, mirrored here via `thresholds_for()` so
this can't silently drift from `validate_corpus.py`'s own definition
the way it briefly did the day 4.3 shipped — see `DECISIONS.md`), and
at least one golden fixture. Tier A needs all of that plus a clean
adversarial-verifier run and a passed accessibility check — both are
real as of Phase 12 Step 6: every authority clause the document uses
must appear in `verifier/checked.jsonl` with no open (not "fixed" or
"rejected" in `verifier/triage.jsonl` — "accepted" still counts as
open) blocker/major finding, and the document id must have
`"passed": true` in `accessibility.json` (`tools/accessibility_scan.js`,
a real per-document, both-themes axe-core scan — distinct from
`tests/accessibility/axe_check.js`'s 50-document CI sample). A missing
record for either signal is treated as not met, not assumed passing,
so Tier A tracks the checkpoint's real coverage (12% of authority
clauses as of this writing) rather than jumping to "done" the moment
the two systems exist — see `DECISIONS.md`'s Phase 12 Step 6 entry for
the current count and why it's small. `--check` is what keeps
`tiers.json` — committed, fetched by the app like `documents.json` — from
silently drifting out of sync with the corpus; wired into CI right
after `validate_corpus.py`. Tested by `tests/tiering/test_tiering.py`.

## accessibility_scan.js

```
python3 -m http.server 8933 &
node tools/accessibility_scan.js             # scan all documents, write accessibility.json
node tools/accessibility_scan.js --limit=10   # scan only the first N (manual spot-check)
```

Phase 9.1's per-document accessibility signal for `tiering.py` — not a
CI gate itself (that's `tests/accessibility/axe_check.js`'s job, over
every shared screen plus a 50-document sample, fast enough to run on
every push). This one renders every document's output screen directly
(`state.document`/`state.answers`/`renderOutput()`, the same faster
path `tools/regression.js` uses, rather than clicking through each
document's wizard) and runs a real axe-core scan under both light and
dark theme, since a color-contrast violation can be theme-specific.
Only serious/critical violations fail a document, the same bar
`axe_check.js` and `A11Y_CHECKLIST.md` use; moderate/minor findings are
recorded in `accessibility.json` but don't block. Takes roughly 12-15
minutes for the full corpus (~1s/document); not wired into CI — like
the watcher and the verifier's full-corpus run, the judgment of when to
re-run it at full scale is a separate decision, not something to force
on every push.

## build_citation_index.py

```
python3 tools/build_citation_index.py           # recompute, write index/citation_to_clauses.json, print summary
python3 tools/build_citation_index.py --check    # recompute in memory, exit 1 if the file on disk doesn't match
```

Phase 4.4's reverse index from every citation in the corpus to the
authority clause id(s) that cite it, grouped by `url` first (what a
real-world change is actually matched against — a changed leginfo
page, a CourtListener opinion) and then kept distinct by each citation's
own `(case, cite)` pair, since the same statute page is routinely
pin-cited at many different subsections across different clauses, each
a legally distinct proposition. 11,665 citations across 3,897 unique
urls as of this writing; "100% coverage" (the master plan's literal
4.4 acceptance line) holds by construction, since every citation in
`data/clauses.json` produces exactly one index entry. `--check` is the
same staleness gate as `tiering.py --check`, wired into CI right after
it. Tested by `tests/tools/test_build_citation_index.py`.

The watcher that actually uses this index to find real-world changes
lives in `watcher/`, not here — see `watcher/README.md`.

## recheck_findings.py

```
python3 tools/recheck_findings.py                      # use the latest run date in recheck/history.jsonl
python3 tools/recheck_findings.py --run-date 2026-10-20  # a specific earlier run instead
```

Phase 4.5: turns one run's bad statuses from `recheck/history.jsonl`
into `recheck/findings.json`. Fully overwritten each time it runs — it
always reflects what's currently broken as of that run, not an
accumulating list that would keep flagging a URL long after it started
working again. Tested by `tests/tools/test_recheck_findings.py`.

## promotion_report.py

```
python3 tools/promotion_report.py                 # print the report
python3 tools/promotion_report.py --markdown       # GFM output, for a CI job summary
python3 tools/promotion_report.py --write-history  # also append today's snapshot to
                                                    # tiers_history.jsonl (idempotent,
                                                    # once per calendar day — a developer
                                                    # action, never something CI does)
```

Phase 3.3's promotion report: per-category tier counts straight from
`tiers.json` (doesn't recompute — run `tiering.py` first), the 20 Tier C
documents closest to Tier B ranked by fewest blocking gates, and
week-over-week change against `tiers_history.jsonl` once a baseline
entry is genuinely 7+ days old (never against yesterday's entry, and
never fabricated when no history exists yet). Deliberately only ranks
Tier C→B: every Tier B document is blocked from Tier A by the exact
same two missing systems (Phase 4.1/9.1), so ranking them against each
other would report a difference that doesn't exist. CI runs the
default, read-only invocation and pipes `--markdown` into
`$GITHUB_STEP_SUMMARY`; it never writes history itself — see
`DECISIONS.md` for why that's deliberately a developer action.

Since Phase 4.5, also surfaces `recheck/findings.json` (written by
`tools/recheck_findings.py`): the dead-link count (`EMPTY` +
`UNRESOLVED_URL`) and quote-mismatch count (`MISMATCH`) from the most
recent `recheck_all.py` run. Reports "no recheck has been run yet" when
the file doesn't exist at all, rather than reading that absence as zero
problems found. Tested by `tests/tiering/test_promotion_report.py`.

## tests/auth_roundtrip.js

```
SUPABASE_URL=https://xxxx.supabase.co \
SUPABASE_ANON_KEY=sb_publishable_... \
node tests/auth_roundtrip.js
```

A real HTTP round trip through Supabase Auth and the PostgREST API — the
one thing the cloud-sync feature's RLS verification could not cover from
inside this sandbox, since its egress policy blocks the project's domain
(see `DECISIONS.md`). Run it from anywhere that isn't this sandbox.

With just the two env vars above (the same ones `config.js` needs), it
confirms an unauthenticated client reads zero rows from
`public.agreements` and that requesting a magic link succeeds over HTTP.
Add `SUPABASE_SERVICE_ROLE_KEY` (server-side only — never in `config.js`)
to run the complete two-user test: real sessions for two throwaway users
via Supabase's admin `generate_link` (no inbox needed), one user's insert,
and confirmation that the other user's read, update, and delete of that
row each affect zero rows over the real REST API — then deletes the test
row and both test users itself, since a direct REST call with the service
role key isn't subject to the MCP tool gate `DECISIONS.md` describes.

Exits 0 immediately with a clear message if `SUPABASE_URL` /
`SUPABASE_ANON_KEY` aren't set, so it's safe to add to CI later without
breaking a run that has no project configured.

Since Phase 7.1, also covers the same per-table RLS matrix for `orders`,
`order_items`, `audit_log`, `document_versions`, `feedback` (including
Phase 8.2's anonymous-insert and clause-id-required behavior),
`document_shares`/`document_signatures` and the `share-view`/`share-sign`
edge functions (Phase 7.5), `list-sessions`/`delete-account` (Phase 7.4),
and anonymous inserts into `analytics_events` (Phase 8.1) and
`error_reports` (Phase 9.3) — the SQL-level version of each check already
ran during this session via `execute_sql` role/claim impersonation; this
file is the real-HTTP counterpart, for manual verification outside the
sandbox.

## tools/analytics_report.js

```
SUPABASE_URL=https://xxxx.supabase.co \
SUPABASE_SERVICE_ROLE_KEY=... \
node tools/analytics_report.js
```

Phase 8.1's dashboard script: completion/abandonment per document and
step, top no-result searches, and median time-to-next-step per
`client_session_id`, read from `analytics_events` (no SELECT policy for
anyone via the anon key — the service role key is required, and must
never live in `config.js` or this sandbox). No-ops with a clear message
if the env vars aren't set.

## tools/ingest_feedback_findings.js

```
SUPABASE_URL=https://xxxx.supabase.co \
SUPABASE_SERVICE_ROLE_KEY=... \
node tools/ingest_feedback_findings.js [--dry-run]
```

Phase 8.2: pulls unrouted `wrong_or_outdated` rows from the `feedback`
table and appends each as a `category: 'user_reported'` entry in
`verifier/findings.jsonl` (the same key shape `record_result.py` writes,
honestly worded as an unverified report rather than researched
findings), then marks the row routed. Skips (and reports why) a row
whose `clause_id` no longer exists in `data/clauses.json`, rather than
writing a finding against a clause that isn't there. `--dry-run` prints
what would be written without touching `findings.jsonl` or Supabase.

## tools/error_report_summary.js

```
SUPABASE_URL=https://xxxx.supabase.co \
SUPABASE_SERVICE_ROLE_KEY=... \
node tools/error_report_summary.js [--since 24h]
```

Phase 9.3: groups and counts client-side error reports from
`error_reports` (scrubbed before they were ever sent — see
`account.js`'s `scrubErrorText()`/`parseStackFrames()`), most frequent
first, with which pages each occurred on and the first few stack frames.
Real-time alerting is a Supabase Database Webhook, not this script — see
`DECISIONS.md`'s Phase 9.3 entry for the exact recipe once the project
owner has a destination (email/Slack) to point it at.

## tools/generate_seo_pages.py / tools/validate_seo_pages.py

```
python3 tools/generate_seo_pages.py              # writes build/seo/ (gitignored)
python3 tools/generate_seo_pages.py --stage 2    # same, but marks lower-stage pages noindex and shrinks sitemap.xml
python3 tools/validate_seo_pages.py              # generates into a temp dir and checks it (always the full, unstaged set)
```

Phase 8.3: one page per document and one per real, already-verified
question (`tests/search/golden_queries.json`) the corpus can answer with
a cited authority clause. `validate_seo_pages.py` fails on a duplicate
title/description, a too-thin page, or two same-category pages too
similar — wired into CI on every push.

Phase 12 Step 8 added `--stage N`: every document still gets exactly
one page regardless of stage (staging controls indexability, not
existence), but a page outside stage `N` gets
`<meta name="robots" content="noindex">` and is left out of
`sitemap.xml`. A document's stage is computed fresh from `tiers.json`
and `verifier/findings.jsonl`/`triage.jsonl` (`compute_doc_stage()`)
— not a hardcoded list — so it tracks the corpus's real, current
quality signals. See `SEO_LAUNCH_PLAN.md` for what each stage number
means, today's real page counts per stage, and what's still needed
(domain, hosting, Search Console, analytics — all project-owner
items) before any stage could actually be deployed; nothing has been
published anywhere by this mechanism or that plan.

## contract_matcher.js / eval_contract_reader.js (Phase 10.1)

`contract_matcher.js` is the one real copy of the "Read a contract"
feature's TF-IDF matching algorithm (`tokenize`/`buildClauseIndex`/
`rankPassage`/`matchPassage`) — pure, DOM-free JavaScript loaded three
ways: `importScripts()` from `contract_worker.js` (the production
path, off the main thread), `require()` from Node (this tool and its
own unit tests, `tests/contract_matcher/test_contract_matcher.js`),
or a plain `<script>` tag, were one ever needed. It used to be
duplicated directly inside `contract_worker.js`; pulling it out means
an eval or an algorithm experiment measures the exact code that ships,
not a second copy that could quietly drift from it.

```
node tools/eval_contract_reader.js
```

Runs `tests/contract_reader_eval/eval_set.json` (55 real-style
contract passages — 50 with a known-correct expected clause, 5
deliberate distractors expecting no match) through the real matcher
and reports top-1/top-3/top-5 ranking accuracy and the false-positive
rate (a distractor the matcher confidently matched to something
anyway). Fails CI if any metric drops below the measured-baseline-
plus-headroom budgets at the top of the file — the same style as
`tests/performance/performance_budget.js`'s budgets. See
`DECISIONS.md` for the actual measured numbers these were set against
and what was tried to improve them.

## tools/generate_data_inventory.py (Phase 9.5)

`python3 tools/generate_data_inventory.py` writes
`PRIVACY_DATA_INVENTORY.md` by parsing the real
`supabase/schema.sql`/`supabase/migrations/*.sql` table and policy
definitions and the real `localStorage`/`sessionStorage` key constants
in `app.js`/`account.js`/`sign.js` — the factual source
`privacy.html`/`storage-notice.html` are written against. `--check`
(wired into CI) fails if the committed file is stale. A table or
storage key the script doesn't recognize is a hard error — add an
entry to that script's own `TABLE_NOTES`/`LOCAL_KEY_NOTES` dict first.

## lint/copy_lint.py (Phase 9.5)

`python3 lint/copy_lint.py` scans `index.html`, `sign.html`, `app.js`,
`account.js`, and `sign.js` — deliberately not `privacy.html`/
`terms.html`/`storage-notice.html`, which correctly use ordinary legal
language — against `lint/advisory_phrases.json` (the same list
`tools/validate_corpus.py` already checks corpus text against) and the
new `lint/enforcement_phrases.json`. Wired into CI; fails on any
match, with the file and line number.

## Staging and production deploys (Phase 9.3)

`supabase/migrations/` is this project's source of truth for the schema
going forward (see that directory's own `20261028000000_baseline.sql`
header for why it exists now and didn't before). CI's `deploy-staging`
job runs `supabase db push` + `supabase functions deploy` against the
staging project (`ihlszzsnlcmtmuydkkpk`) on every push to the repo's
default branch — but only once the project owner adds two repository
secrets, `SUPABASE_ACCESS_TOKEN` (Account → Access Tokens in the
Supabase dashboard) and `SUPABASE_STAGING_PROJECT_REF`
(`ihlszzsnlcmtmuydkkpk`); neither exists yet, so that job currently
no-ops on every run. Production deploy is deliberately not automated —
run the same two commands by hand, with the production ref
(`impurvwwjdgurbjbnydu`), after reviewing what's about to ship:

```
supabase db push --project-ref impurvwwjdgurbjbnydu
supabase functions deploy --project-ref impurvwwjdgurbjbnydu
```

## Backup and restore (Phase 9.6)

`.github/workflows/backup.yml` runs daily (and on demand via
`workflow_dispatch`): `tools/backup_supabase.sh` dumps the production
database with `supabase db dump`, then `tools/restore_test.sh` restores
that exact dump into a disposable Postgres container the job itself
provisions (never a real Supabase project) and confirms every table
this project owns comes back. The dump is uploaded as a 14-day CI
artifact, never committed — see `backups/` in `.gitignore`.

Both steps no-op (not fail) until the project owner adds two more
repository secrets: `SUPABASE_ACCESS_TOKEN` (the same one
`deploy-staging` uses, if already added) and `SUPABASE_PROD_PROJECT_REF`
(`impurvwwjdgurbjbnydu`). Until then, the restore-test half of the job
still runs on every trigger with nothing to restore, which is expected.

To back up or restore by hand:

```
SUPABASE_ACCESS_TOKEN=... ./tools/backup_supabase.sh production impurvwwjdgurbjbnydu
# or: ./tools/backup_supabase.sh staging ihlszzsnlcmtmuydkkpk

RESTORE_DB_URL=postgresql://postgres:postgres@localhost:5432/postgres \
  ./tools/restore_test.sh backups/production_<timestamp>.sql
```

`RESTORE_DB_URL` must point at a disposable Postgres instance with no
tables of its own yet — never a real project's database; the script
replays the dump's `CREATE TABLE` statements directly.

## Corpus snapshots (Phase 9.6)

`tools/corpus_snapshot.py --tag <name>` writes
`corpus_snapshots/<name>.json`: a SHA-256 hash of every corpus source
file (`data/`, `schema/`, `config/staleness.json`, `config/seo.json`,
`search/`, `filing/next_steps.json`, `index/citation_to_clauses.json`,
`tiers.json`), the current git commit, and the document/clause/
citation counts. Unlike `tiers.json` or the citation index, a snapshot
is a permanent record — the tool refuses to overwrite one that already
exists under the same tag — so running it without `--tag` only prints
a preview and writes nothing.

Tag a real release by running this right before (or right after)
tagging it in git, and commit the resulting file alongside:

```
python3 tools/corpus_snapshot.py --tag v1
git add corpus_snapshots/v1.json
git commit -m "Corpus snapshot for v1"
git tag -a v1 -m "v1"
```

## fill_sc100.js (MVP_BUILD_PLAN.md STEP 15.2-15.4)

Fills California's official SC-100 (Plaintiff's Claim and ORDER to Go
to Small Claims Court) with a `small_claims_info_sheet` agreement's
answers, through pdf-lib (the same PDF library
`supabase/functions/release-document/index.ts` already uses). The one
form STEP 15.2 scopes this to -- not a framework for arbitrary forms.

```
node tools/fill_sc100.js --out /tmp/filled.pdf [--answers answers.json]
```

The real field map and the honest "what's filled vs. left blank, and
why" accounting live in `supabase/functions/_shared/sc100_form.mjs`
(pure data/logic, no pdf-lib import, so it runs the same way under
Node or Deno). The reference PDF it loads, `forms/SC-100/
sc100_reference.pdf`, and its provenance are in `forms/` (see
`forms/README.md`). Tests: `tests/pdf/sc100_golden_parity.js` (the
field map pinned against the real reference PDF's own field list) and
`tests/pdf/sc100_fill_and_read_back.js` (fill, then re-read the result
back out and confirm it matches). `tools/validate_corpus.py` checks
every `forms/*/SOURCE.json`'s check date and file hashes on every run.

## Branch and commit discipline (CA Wedge Plan Step 4)

Global Rule 12: "Agent work goes on child branches or worktrees and is
handed over for review. Do not commit directly to the main working
branch." Global Rule 7: "Never auto-edit legal clause text from
verifier output. Write patch files, show me the diff, wait for
approval." Both are mechanically checked now, not just written down —
`tools/check_commit_discipline.py` (tested by
`tests/tools/test_check_commit_discipline.py`) requires:

- Every commit landing directly on the branch named in
  `.claude-protected-branch` to carry a `Reviewed-By:` trailer in its
  message. A delegated subagent's own prompt never tells it to add
  this, so a plain `git commit` from one fails here — this is the
  actual, repeated failure mode this session hit three times before
  this step existed (a subagent told not to commit, committing
  anyway), not a hypothetical to guard against speculatively.
- Any commit that changes the legal text of an already-existing
  clause (its `body`, `gap`, or a citation's `case`/`cite`/`url`/
  `quote` — not `status`, `checkedDate`, `sourceClass`, or `state`,
  which routine re-verification legitimately touches without
  rewriting the text) to also carry a `Patch-ID:` trailer.

Run `bash tools/install_hooks.sh` once per clone (`core.hooksPath` is
a local git setting, never cloned with the repo) to wire these into
real `.githooks/commit-msg` and `.githooks/pre-push` hooks. The
`branch-discipline` CI job is the server-side backstop for a clone
that never ran that script, or a hook bypassed with `--no-verify` —
it re-checks every commit a push actually introduces.
