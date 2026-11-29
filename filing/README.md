# filing/

Phase 6.4's "what happens after this document" packets — a structured
section on the output screen, and in every prose export, describing a
real filing or follow-on step a document creates, sourced from an
official agency page or statute with a citation and checked-date like
any clause. Separate from `data/clauses.json` because a next step is a
fact about what happens *after* the document, not part of the
document's own body.

## Scope: a small, real pilot — not category-wide coverage

The master plan's full 6.4 asks for this across every Business
Formation, Estate Planning, Family Law, and Real Estate document with
a real filing or follow-on step (potentially several dozen documents),
plus a separate, heavier sub-requirement: pre-filled official
government forms, with each mapped field covered by a test. Both are
genuinely large undertakings — the first needs real, individually
verified sourcing per document; the second needs a public form and a
verified field mapping before a single line of code is written.

Given that, this phase shipped the real mechanism — the data shape,
`validate_corpus.py` checks, the rendering in every export, and the
`.ics` reminder/export pipeline — proven against **one real, fully
verified pilot document** (`llc_articles_of_organization`) rather than
guessed or partial content across many. Official pre-filled forms were
not attempted at all this pass. Extending `next_steps.json` to more
documents is real future work, following the same pattern: find the
document's real next step, verify its source the way every clause in
this corpus already is, write the entry, run `validate_corpus.py`.

## next_steps.json

Keyed by document id. **Sparse by design** — unlike `search/lay_terms.json`
(every document needs an entry), only a document that actually has a
real filing or follow-on step gets one; `validate_corpus.py` has no
"every document must have an entry" check for this file, only "every
entry that exists is real": a known document id, a non-empty citation
list per step (case/cite/url/quote all required, same shape as a
clause's own citations), a real non-future `checkedDate`, and the
advisory-phrase lint (Phase 2.2b) extended to `title`/`body`.

Each step is:
```json
{
  "id": "...",
  "title": "...",
  "body": "...",
  "checkedDate": "YYYY-MM-DD",
  "citations": [{"case": "...", "cite": "...", "url": "...", "quote": "..."}],
  "reminder": {"dateFieldId": "...", "offsetDays": 90, "label": "..."}
}
```
`reminder` is optional — only a step whose due date is unambiguously
computable from one date the document already collects gets one (see
below for why the LLC's $800 annual tax deliberately doesn't).
`validate_corpus.py` checks `dateFieldId` names a real, `type: "date"`
field on that document — not a typo that the pre-existing "declares
fields nothing substitutes or conditions on" check would otherwise
either wrongly flag as dead data or silently accept as a reference to
nothing.

## The pilot: `llc_articles_of_organization`

Both of its two steps reuse citations **already verified elsewhere in
this corpus** (`llc_articles_statement_of_information`/
`llc_articles_annual_tax` in `data/clauses.json`, and
`statement_of_information`'s own clauses) rather than fetching
anything new — the facts were already checked, checkedDate and all;
this phase just surfaced them in a new, purpose-built structure.

1. **File an initial Statement of Information** (Cal. Corp. Code
   § 17702.09(a)) — within 90 days of the articles being filed. This
   step has a `reminder`: a new, optional `articlesFiledDate` field was
   added to the document (date type, not required — a user drafting
   before actually filing has no true date to enter), and the due date
   is computed as exactly 90 days after it.
2. **Pay California's $800 annual LLC tax** (Cal. Rev. & Tax. Code
   § 17941) — informational only, deliberately with no `reminder`. The
   statutory due date (the 15th day of the fourth month of the LLC's
   *taxable year*) depends on the LLC's own elected taxable year, which
   this document doesn't collect — approximating it from the filing
   date alone would be a fabricated precision this project's "state
   facts only" rule doesn't allow. The step's own body says this
   plainly instead of silently omitting the due date with no
   explanation.

## The `.ics` export

`buildIcsForStep()` (`app.js`) builds a minimal, valid RFC 5545
VCALENDAR/VEVENT — an all-day event on the computed due date, with the
rule's own citation folded into the `DESCRIPTION` (the master plan's
"with the rule's citation shown," not just a bare date with no source
attached). Downloaded directly from the "Add to calendar (.ics)"
button next to the one step that has a computable due date; a step
whose date field was left blank, or whose entered value couldn't be
parsed as a date, shows a plain, factual note instead ("wasn't entered
above" / "couldn't be read as a calendar date") rather than guessing
or silently showing nothing.

## Why this needed no new golden-fixture regeneration strategy

Adding a real `next_steps.json` entry for `llc_articles_of_organization`
changed that one document's `buildPlainText()` output, which
`tests/golden/golden.js`'s frozen fixture already covers for all 740
documents — `node tests/golden/golden.js --update` regenerated exactly
that one fixture (confirmed by its own diff output) and nothing else,
the same update path that fixture file is designed for.

Full writeup of the design decisions in `DECISIONS.md`'s Phase 6.4
entry; tests in `tests/filing/next_steps.js` (the feature, end to end,
including both export extraction and the `.ics` file's own content)
and `tests/validate_corpus/test_filing_next_steps.py` (the
`validate_corpus.py` checks, in isolation).

## filing_sheets.json (MVP_BUILD_PLAN.md Step 15.1)

A second, separate file -- not an extension of `next_steps.json` above.
`next_steps.json` is reminder/deadline-shaped: a sparse list of future
*steps*, each optionally tied to a computed due-date `reminder` keyed
off a date the document's own `fields` collect. A filing sheet isn't a
future step at all; it's a fixed set of present-tense facts about the
filing a document (or the process it's part of) actually goes through
*right now* -- the filing office or portal, the fee, accepted payment
methods, processing time, and what the filer gets back. Forcing those
five fields into `next_steps.json`'s `{id, title, body, reminder?}`
step shape would have meant either faking a `reminder` that isn't a
reminder, or losing the per-field citation/checked-date granularity the
plan asks for ("Every fee/address/URL/timeline is corpus data with
citation, sourceClass, check date"), since `next_steps.json` sources a
whole step at once, not each individual fact inside it.

Keyed by document id, sparse the same way: only a document that is
*actually filed with a government office* gets an entry (see
`LAUNCH_SET_PROPOSAL.md`'s wedge cluster for the clearest examples --
`llc_articles_of_organization`, `statement_of_information`). A will, an
NDA, an employee handbook -- nothing that stays in the signer's own
file cabinet -- gets one. Each entry:
```json
{
  "<doc_id>": {
    "id": "...", "title": "...", "state": "CA",
    "filingOffice": { "body": "...", "confirmed": true, "checkedDate": "YYYY-MM-DD", "citations": [{"case": "...", "cite": "...", "url": "...", "quote": "...", "sourceClass": "...", "state": "CA"}] },
    "fee": { ... same shape ... },
    "paymentMethods": { ... },
    "processingTime": { ... },
    "whatYouGetBack": { ... }
  }
}
```
All five fields are required on every entry, but `confirmed` lets a
field be honest about a fact this corpus couldn't verify (a county
fee that genuinely has no single statewide figure, for example)
without inventing one: `confirmed: false` drops the citation/
checked-date requirement, but `body` still has to say why in words,
not go silently missing. `confirmed: true` is the normal case and
enforces exactly the plan's own CI line -- "CI fails the build if any
fee/URL lacks a corpus source + current check date" -- the same way
`validate_corpus.py` already enforces it for every clause and for
`next_steps.json` above.

**Display**: "Free in preview; appendix in paid export." The free half
is `app.js`'s `renderFilingSheet()`, right next to `renderNextSteps()`
on the same free, pre-purchase output screen. The paid-export half is
new: unlike `nextSteps` (which `document_engine.mjs`'s own
`buildDocumentContent()` deliberately leaves empty server-side, since
it needs live wizard answers the server doesn't have), a filing sheet
needs nothing but the document id, so it's a real lookup on both
sides -- `document_engine.mjs`'s `filingSheetFor()`, threaded through
`buildDocumentContent()`/`buildPlainText()` there and reused by
`release-document`'s own PDF/DOCX renderers, from a
`launch_set_filing_sheets.json` bundle `tools/build_release_bundle.py`
now produces the same way it already bundles documents/clauses/levels.

**Pilot scope**: all 17 launch-set documents that are genuinely filed
with a government office this pass found -- the Secretary of State
formation/dissolution/statement filings, the EIN application, several
Superior Court petitions, and the Fictitious Business Name Statement
(whose own fee/payment-methods/processing-time are honestly
`confirmed: false`, since they're set per county, not statewide).
Several more petition-information-sheet documents (grandparent
visitation, paternity) are included with a conditional fee (it depends
on whether a family-law case is already open) rather than a single
invented number. Documents this pass deliberately left out, and why,
are in `MVP_BUILD_PLAN.md`'s own Step 15.1 commit notes -- in short,
anything that only ever leaves the signer's own hands (a will, an NDA,
an internal policy), and a short list of genuinely close calls (an IRS
tax election, a required-but-not-fee-bearing state labor notice, a
vital-records declaration) this pass couldn't verify within reasonable
effort and so left out rather than guessed at.
