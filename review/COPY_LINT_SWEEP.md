# Copy lint sweep + canonical disclaimer (MVP_BUILD_PLAN.md Step 19A.1)

Scope: Step 19A point 1 ("UPL complaint — #1 trigger"). This sweep widens
`lint/copy_lint.py` from its original 6 files to the real user-facing
surface of the site, cross-checks the banned-word list Step 19A itself
enumerates, and canonicalizes the "this is not legal advice" family of
notices wherever the same notice had drifted into more than one wording.

## 1. Files now scanned by `lint/copy_lint.py`

Already scanned (Phase 9.5, unchanged):
`index.html`, `sign.html`, `app.js`, `account.js`, `sign.js`, `trust.html`.

Added by this sweep, each for a specific reason (see `copy_lint.py`'s own
docstring, which carries the same reasoning so it travels with the code):

| File | Why it's in scope |
|---|---|
| `methodology.html` | Narrative explainer page in Groundtruth's own voice — same category as `index.html`/`trust.html`, not conventional legal-contract language. |
| `changelog.html` | User-facing list of defects found and fixed; could drift into "now fully compliant"-style enforcement-claim language in a careless entry. |
| `supabase/functions/send-review-requests/index.ts` | The only edge function that composes a real email body a subscriber reads (the Phase 17 review-request email). Checked every other `supabase/functions/*/index.ts`: the rest return terse technical error strings (`"Not authenticated"`, `"Missing token"`, …), not copy in Groundtruth's advisory/informing voice, so they're left out on the same logic, not by oversight. |
| `tools/generate_seo_pages.py` | Generates the actual HTML strings served on `build/seo/` pages (document pages + question pages). The generator source *is* the user-facing copy — scanned as source, the same way `tools/validate_corpus.py` scans corpus JSON as source rather than rendering it first. |
| `tools/generate_verify_pages.py` | Same reasoning, for `build/verify/` pages. |

**Deliberately still excluded**, with reasons (not blanket, each written down):

- `privacy.html`, `terms.html`, `storage-notice.html` — pre-existing
  exclusion from Phase 9.5, unchanged: conventional legal-document
  language ("you must", "you agree") describing what using the service
  requires, not Groundtruth advising a reader about their own situation.
- `tools/generate_data_inventory.py` — renders `PRIVACY_DATA_INVENTORY.md`,
  an internal reference document (same category as `DECISIONS.md` /
  `OWNER_TODO.md`) that `tools/build_site.py` already excludes from the
  public site. Nothing a user actually reads.
- Every other `supabase/functions/*/index.ts` — checked individually
  (`admin-refund`, `create-checkout-session`, `create-portal-session`,
  `delete-account`, `list-sessions`, `release-document`, `share-sign`,
  `share-view`, `stripe-webhook`): none compose an email body or other
  prose a user reads; all return short technical error strings.
- `contract_matcher.js`, `contract_worker.js` — pure matching logic, no
  user-visible strings at all (the "Read a contract" screen's actual
  copy lives in `index.html`, which is already scanned).

## 2. Banned-word list (Step 19A point 1(c))

Step 19A's own enumeration: *"review," "recommend," "protect your rights,"
"legal advice," "attorney," "we suggest," "you should."*

Cross-checked against `lint/advisory_phrases.json` /
`lint/enforcement_phrases.json`:

| Word/phrase | Status |
|---|---|
| "you should" | Already present (`advisory_phrases.json`). |
| "we suggest" | Already present (`advisory_phrases.json`). |
| "protect your rights" | **Added** (`advisory_phrases.json`) — clean, specific, zero false-positive risk against the newly-widened scan set. |
| "we recommend" | Already present; covers the operative directive sense of "recommend." |
| "recommend" (bare) | **Not added** — see judgment call below. |
| "attorney" (bare) | **Not added** — see judgment call below. |
| "review" (bare) | **Not added** — see judgment call below. |
| "legal advice" (bare) | **Not added** — see judgment call below; this one is load-bearing, not just noisy. |

### Judgment call — why four of the seven weren't added as literal bans

`copy_lint.py` is a dumb substring scanner by design (its own docstring:
"deliberately conservative," no real parser). That's the right tool for
multi-word directive phrases ("we recommend", "you should"), but banning
the **bare dictionary words** "review," "recommend," "attorney," and
"legal advice" would not catch Groundtruth giving advice — it would break
the build on words the product uses correctly, and in one case directly
contradict the disclaimer this same task requires:

- **"legal advice" is unbannable as a bare phrase**: the canonical
  disclaimer this sweep enforces *is* "nothing here **is legal advice**,"
  "it isn't **legal advice**," "nothing it generates... is **legal
  advice**." A substring ban can't distinguish *asserting* legal advice
  from *denying* it — banning "legal advice" would fail CI on the
  disclaimer itself. The actual UPL risk is Groundtruth claiming to give
  legal advice, which `lint/advisory_phrases.json`'s existing directive
  phrases ("we recommend," "we advise," "you should," "you must," …)
  already catch at the point where that claim would actually appear.
- **"attorney" (bare)** collides with `app.js`'s `attorneyReview` —
  a real, disclosed, Global-Rule-compliant attorney-**referral** feature
  (`referrals.attorneyReview`, "is a referral partner that can connect
  you with one"). That's a legitimate referral link, not Groundtruth
  practicing law; banning the bare word would break a feature this sweep
  has no mandate to touch.
- **"review" (bare)** hits 40+ places across the newly-widened scan set
  on the first try — "Review your answers" (an actual wizard step
  heading), the "review-capture email" feature name, "Read a contract"
  flow comments, etc. — all neutral UI/product vocabulary, none of it
  advisory.
- **"recommend" (bare)** would hit unrelated engineering comments in
  `tools/generate_seo_pages.py` ("rollout recommendation," "not a real
  recommendation" — about *staged publishing*, not legal advice).

Per Global Rule 13: the conservative choice here is the one that doesn't
make the build permanently red over words the product legitimately uses,
and doesn't ban the exact words the mandatory disclaimer must contain.
Logged in `DECISIONS.md` (2026-11-29 entry) rather than silently narrowed.

## 3. Canonical disclaimer: what was found, what was canonicalized, what wasn't

Grepped the whole repo for "not legal advice," "self-help," "not a
substitute for," "does not provide legal advice," "not an attorney," "no
attorney-client," and the quote-pattern copy_lint.py's own docstring warns
about. Found **real, divergent wordings in two places**, and three more
related-but-intentionally-distinct notices that weren't forced together.

### 3a. Canonicalized (real drift, fixed)

**`tools/generate_seo_pages.py`** — `render_document_page()` and
`render_question_page()` had two different sentences for the same notice:

- Document pages: *"This page describes what the document's sourced
  clauses say — it isn't legal advice about any particular situation."*
- Question pages: *"This describes what the sourced clauses say — it
  isn't legal advice about your situation."*

**Canonicalized to the first (fuller, clearer-referent) wording**, now a
single module constant `SEO_PAGE_DISCLAIMER`, used by both render
functions. Regenerated `build/seo/` confirms both document and question
pages now render byte-identical text.

**`app.js` wizard lede / `methodology.html` quote** — the wizard's
field-entry screen says *"Fill in a few details — nothing here is legal
advice, just fields the document needs."* `methodology.html` quotes the
second half of that sentence verbatim, as a factual claim about the real
product ("Every wizard screen states outright: \"...\""). It was a plain
string literal re-typed in `app.js` with no shared source — any future
edit to one would silently break the other's accuracy. Extracted the
quoted half into `app.js`'s `WIZARD_FIELDS_DISCLAIMER` constant; the
wizard lede now interpolates it, so the sentence has one real source.

Both are now covered by `tests/lint/test_disclaimer_consistency.js` (new,
wired into `ci.yml`), which fails CI if either drifts again.

### 3b. Found, NOT canonicalized — flagged for owner judgment

These all say something in the same *family* ("this isn't legal advice
about your situation") but serve genuinely different, narrower claims.
Forcing them into one literal string would make at least one of them say
something inaccurate, which is worse than the inconsistency itself:

- **`trust.html`**: *"A high tier or verification level describes how a
  clause's sourcing was checked — it is not legal advice, and it is not
  a claim that a document is right for your situation."* — scoped
  specifically to what a **verification tier badge** does and doesn't
  claim. Not interchangeable with a generic document-level disclaimer.
- **`terms.html`**: *"It is a document generator and information tool,
  not a lawyer. Using it does not create an attorney-client relationship
  with anyone, and nothing it generates, displays, or says about a
  document you paste in is legal advice. It describes what a clause says
  and what law it cites, or what a pasted passage resembles in its
  library — never whether a document is right for your situation,
  whether it will be enforced the way you want, or what you should
  do."* — the most complete statement in the repo of what Groundtruth
  is and isn't, but it's the Terms of Service's own legal description of
  the product, which is the right (and only sensible) place for the full
  version to live.
- **`methodology.html`** (item 8, "Stays on the informing side, never
  advising"): *"This project is self-help document assembly, not legal
  advice — every clause is read against that line on its own, not
  assumed safe because the facts underneath it are accurate."* —
  explanatory prose about the methodology's own review process, not a
  standalone user notice.
- **Privacy/Terms/Storage-notice `legal-draft-notice` banners**: all
  three already share one identical opening sentence, *"Draft — not yet
  reviewed by an attorney or published as final."*, confirmed byte-for-
  byte identical across the three pages (no action needed), each
  followed by a page-specific second sentence describing *that page*
  (not the product's documents). That's appropriate, page-specific
  content, not drift of the same notice — but there was no mechanism
  enforcing the shared opening sentence either, so it's now covered by
  the new test to catch future drift.
- **`index.html`** "Read a contract" feature, two near-identical
  sentences (front-door teaser vs. full screen): *"...this describes
  what the text resembles, it doesn't assess your contract or tell you
  what to do about it."* / *"This describes what the text resembles. It
  doesn't assess your contract or tell you what to do about it."* —
  same meaning, same file, trivial comma-vs-period/capitalization
  variance from being stitched into two different lead-in sentences.
  Not real drift; left as-is.

**Owner question worth raising**: does the product want one single,
site-wide canonical "this isn't legal advice" sentence used verbatim
everywhere (which would mean rewriting trust.html's and methodology.html's
narrower claims to the generic form, losing some precision), or is the
current "one full statement in the ToS, narrower purpose-scoped notices
elsewhere" structure intentional? This sweep did not decide that on its
own — see the Global Rule 13 note in `DECISIONS.md`.

## 4. A real gap, not fixed here (flagged for a later step)

Step 19A point 1(b) calls for *"the disclaimer is one canonical string
with CI placement tests **everywhere a document is previewed, bought, or
exported**."* Checked `index.html`'s `#screen-output` (the document
preview/edit screen), the signature section, and every export/checkout
code path in `app.js` and `supabase/functions/create-checkout-session` /
`release-document`: **none of them currently render any "not legal
advice" notice at all** — not even one of the existing divergent
wordings. The notice only exists today on secondary pages (`trust.html`,
`methodology.html`) and at the start of data entry (the wizard lede), not
at preview, purchase, or export time.

This sweep's mandate is to reorganize and canonicalize wording that
already exists, not to author new legal-notice placements — doing so here
would mean fabricating new copy, which the task rules out. Flagging this
as a genuine, undone piece of Step 19A point 1(b) for a dedicated future
step (adding an actual disclaimer placement — and its own CI placement
test — at the output screen, the checkout flow, and each export path).

## 5. Verification

- `python3 lint/copy_lint.py` — clean against the full widened
  `SCAN_FILES` list (11 files).
- `python3 tests/lint/test_copy_lint.py -v` — updated for the new scope,
  12/12 passing (6 new tests covering the newly-scanned files and the
  new banned phrase).
- `node tests/lint/test_disclaimer_consistency.js` (new) — 9/9 checks
  passing; verified it actually fails on injected drift before relying
  on it (see commit history / session notes).
- Full gate list in the task (`validate_corpus.py`, `regression.js`,
  `golden.js`, `axe_check.js`) re-run after these changes — see the
  commit message / final report for pass/fail on each.
