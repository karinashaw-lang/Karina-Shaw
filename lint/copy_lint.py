#!/usr/bin/env python3
"""Phase 9.5 / MVP_BUILD_PLAN.md Step 19A.1: "scans all user-facing
strings ... for advisory phrases and enforcement-claim phrases, and
fails CI on matches."

Corpus text (whyWeAsk/helpText, search copy, filing/next_steps.json)
already has its own check against lint/advisory_phrases.json, in
tools/validate_corpus.py. This script is the other half: Groundtruth's
own voice in its UI chrome, which that check never touched.

Scope deliberately excludes privacy.html/terms.html/storage-notice.html
(Phase 9.5's new legal-notice pages): those are conventional legal
documents that correctly say things like "you must" and "you agree" as
ordinary contract language describing what using the service requires
-- not Groundtruth personally advising a reader about their situation,
which is what "inform, never advise" actually governs. Mixing the two
would either force those pages into unnatural legal English or make
this lint useless by forcing the phrase lists down to nothing.

Step 19A.1 widened SCAN_FILES to the rest of the site's real
user-facing surface, with the same exclusion logic applied explicitly
rather than by omission:
  - methodology.html, changelog.html: in scope. Narrative/explainer
    pages in Groundtruth's own voice, same as index.html/trust.html --
    nothing about them is conventional legal-contract language, so the
    privacy/terms/storage-notice exclusion above doesn't apply.
  - supabase/functions/send-review-requests/index.ts: in scope. The
    only edge function that composes a real email body a user reads
    (the Phase-17 review-request email); the rest of supabase/functions
    return terse technical error strings, not copy in Groundtruth's
    advisory/informing voice, so they're left out on the same
    "ordinary, not advisory" logic, not by oversight.
  - tools/generate_seo_pages.py, tools/generate_verify_pages.py: in
    scope. These generate the actual HTML strings served on SEO/verify
    pages (build/seo/, build/verify/) -- the generator source *is* the
    user-facing copy, the same way corpus JSON is scanned as source by
    tools/validate_corpus.py rather than by rendering it first.
  - tools/generate_data_inventory.py: deliberately NOT added. It
    renders PRIVACY_DATA_INVENTORY.md, an internal reference document
    (same category as DECISIONS.md/OWNER_TODO.md) that build_site.py
    already excludes from the public site -- nothing a user reads.

Scans raw file text, comments included, not just string literals --
deliberately conservative. A comment describing the real UI wording
tends to echo it (this script exists because exactly that happened:
see DECISIONS.md), so a same-phrase hit in a comment is a cheap,
real signal worth a one-line reword, not a false alarm worth
suppressing with a real JS/HTML parser this project has no other need
for.

Usage: python3 lint/copy_lint.py
"""
import json
import re
import sys

# Relative to the current working directory, not this script's own
# location -- the same convention tools/validate_corpus.py uses, and
# for the same reason: it's what lets tests/lint/test_copy_lint.py run
# this against a disposable tmp directory via cwd=, instead of always
# scanning the real repo regardless of what's being tested.
SCAN_FILES = [
    'index.html', 'sign.html', 'app.js', 'account.js', 'sign.js', 'trust.html',
    # Step 19A.1: full-site sweep (see the module docstring above for
    # why each of these is in scope and the rest of the site isn't).
    'methodology.html', 'changelog.html',
    'supabase/functions/send-review-requests/index.ts',
    'tools/generate_seo_pages.py', 'tools/generate_verify_pages.py',
    # Step 18: dashboard.js renders real user-facing prose (the health
    # line, the upcoming-deadlines list, the "New client" action) --
    # same in-scope reasoning as account.js/app.js above, not a new
    # exception. The dashboard screen's markup itself lives in
    # index.html, already in this list.
    'dashboard.js',
    # Step 18C: roommate_hub.js (the dashboard's opt-in control) and
    # roommate.html/roommate.js (the standalone, no-account ledger page
    # a roommate's link opens -- the same kind of page sign.html/sign.js
    # already are, already in this list) are real user-facing prose in
    # Groundtruth's own voice, same in-scope reasoning as every file
    # above. This is also where Step 18C.4's "never characterizes the
    # legal effect of a payment, balance, or missed rent" constraint is
    # mechanically checked, not just reasoned about by hand.
    'roommate_hub.js', 'roommate.html', 'roommate.js',
]


def load_phrases():
    advisory = json.load(open('lint/advisory_phrases.json', encoding='utf-8'))
    enforcement = json.load(open('lint/enforcement_phrases.json', encoding='utf-8'))
    return [(p, 'advisory') for p in advisory] + [(p, 'enforcement-claim') for p in enforcement]


def scan():
    hits = []
    phrases = load_phrases()
    for name in SCAN_FILES:
        text = open(name, encoding='utf-8').read()
        lower = text.lower()
        for phrase, kind in phrases:
            for m in re.finditer(re.escape(phrase.lower()), lower):
                line = text.count('\n', 0, m.start()) + 1
                hits.append(f'{name}:{line}: {kind} phrase "{phrase}"')
    return hits


def main():
    hits = scan()
    if hits:
        print('copy_lint found advisory or enforcement-claim phrasing in user-facing app copy:', file=sys.stderr)
        for h in hits[:30]:
            print(f'  {h}', file=sys.stderr)
        if len(hits) > 30:
            print(f'  ... and {len(hits) - 30} more', file=sys.stderr)
        print(file=sys.stderr)
        print('Groundtruth informs, it never advises -- reword to describe what', file=sys.stderr)
        print('something is or resembles, never what the reader should do or', file=sys.stderr)
        print('whether it will hold up legally. See lint/advisory_phrases.json', file=sys.stderr)
        print('and lint/enforcement_phrases.json for the full banned lists.', file=sys.stderr)
        return 1
    print(f'copy_lint: OK -- no advisory/enforcement-claim phrasing in {", ".join(SCAN_FILES)}.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
