#!/usr/bin/env python3
"""Tests for validate_corpus.py's MVP_BUILD_PLAN.md Step 15.1 checks on
filing/filing_sheets.json -- the "filing office or portal URL, current
fee, payment methods, processing time, what the filer gets back" sheet
for every launch-set document that actually gets filed with a
government office. Same sparse-coverage approach as
filing/next_steps.json (see test_filing_next_steps.py): no "every
document must have an entry" check, only "every entry that exists is
real": a known document id, all five required fields present with a
non-empty body, and -- for a field honestly marked `confirmed: true`
(the plan's own "CI fails the build if any fee/URL lacks a corpus
source + current check date") -- a real, non-future checkedDate and at
least one fully-filled-in citation with a valid sourceClass. A field
marked `confirmed: false` is exempt from the citation/date requirement
(a fee that genuinely has no single statewide figure, say), but its
body must still say so, not go missing.

Same approach as test_filing_next_steps.py/test_search_data.py -- a
minimal, otherwise-valid synthetic corpus in a throwaway directory,
running the real validate_corpus.py against it as a subprocess.

Run directly: python3 tests/validate_corpus/test_filing_sheets.py
"""
import copy
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from datetime import date

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
VALIDATE_CORPUS = os.path.join(REPO_ROOT, 'tools', 'validate_corpus.py')
REAL_SCHEMA = os.path.join(REPO_ROOT, 'schema', 'field.schema.json')
REAL_PHRASES = os.path.join(REPO_ROOT, 'lint', 'advisory_phrases.json')
REAL_CONTRADICTION_PAIRS = os.path.join(REPO_ROOT, 'lint', 'contradiction_pairs.json')
REAL_STATUTORY_NOTICE_CLAUSES = os.path.join(REPO_ROOT, 'lint', 'statutory_notice_clauses.json')
TEST_STALENESS_CONFIG = {"defaultFatalMonths": 24, "defaultWarnMonths": 18, "categories": {}}

BASE_CLAUSE = {
    "id": "test_clause",
    "title": "Test Clause",
    "kind": "authority",
    "status": "verified",
    "checkedDate": date.today().isoformat(),
    "body": "Test body.",
    "gap": "Test gap.",
    "citations": [
        {
            "case": "Test v. Case", "cite": "1 Test 1", "url": "https://example.com/1", "quote": "test quote",
            "sourceClass": "primary-official", "state": "CA",
        },
    ],
    "state": "CA",
}

BASE_DOC = {
    "id": "test_doc",
    "title": "Test Document",
    "description": "A test document.",
    "categories": ["Business Formation"],
    "clauseOrder": ["test_clause"],
    "fields": [],
    "state": "CA",
}

VALID_CITATION = {
    "case": "Test Agency Fee Schedule", "cite": "Item 1", "url": "https://example.gov/fees",
    "quote": "the filing fee is $10", "sourceClass": "agency", "state": "CA",
}


def confirmed_field(body='A real, sourced fact.'):
    return {
        "body": body,
        "confirmed": True,
        "checkedDate": date.today().isoformat(),
        "citations": [copy.deepcopy(VALID_CITATION)],
    }


def unconfirmed_field(body='Varies by county; not independently confirmed for this pass.'):
    return {"body": body, "confirmed": False, "checkedDate": None, "citations": []}


def valid_sheet():
    return {
        "id": "test_doc_filing_sheet",
        "title": "Filing instructions: Test Document",
        "state": "CA",
        "filingOffice": confirmed_field(),
        "fee": confirmed_field(),
        "paymentMethods": confirmed_field(),
        "processingTime": confirmed_field(),
        "whatYouGetBack": confirmed_field(),
    }


def valid_filing_sheets():
    return {"test_doc": valid_sheet()}


def build_corpus_dir(filing_sheets=None, doc=None):
    d = tempfile.mkdtemp(prefix='filing_sheets_test_')
    os.makedirs(os.path.join(d, 'data'))
    os.makedirs(os.path.join(d, 'schema'))
    os.makedirs(os.path.join(d, 'lint'))
    os.makedirs(os.path.join(d, 'config'))
    os.makedirs(os.path.join(d, 'filing'))
    with open(os.path.join(d, 'data', 'documents.json'), 'w') as f:
        json.dump([doc if doc is not None else BASE_DOC], f)
    with open(os.path.join(d, 'data', 'clauses.json'), 'w') as f:
        json.dump({"clauses": [BASE_CLAUSE]}, f)
    shutil.copy(REAL_SCHEMA, os.path.join(d, 'schema', 'field.schema.json'))
    shutil.copy(REAL_PHRASES, os.path.join(d, 'lint', 'advisory_phrases.json'))
    shutil.copy(REAL_CONTRADICTION_PAIRS, os.path.join(d, 'lint', 'contradiction_pairs.json'))
    shutil.copy(REAL_STATUTORY_NOTICE_CLAUSES, os.path.join(d, 'lint', 'statutory_notice_clauses.json'))
    with open(os.path.join(d, 'config', 'staleness.json'), 'w') as f:
        json.dump(TEST_STALENESS_CONFIG, f)
    if filing_sheets is not None:
        with open(os.path.join(d, 'filing', 'filing_sheets.json'), 'w') as f:
            json.dump(filing_sheets, f)
    return d


def run_validate(dirpath):
    return subprocess.run(
        [sys.executable, VALIDATE_CORPUS],
        cwd=dirpath, capture_output=True, text=True,
    )


class FilingSheetsTests(unittest.TestCase):
    def setUp(self):
        self._dirs = []

    def tearDown(self):
        for d in self._dirs:
            shutil.rmtree(d, ignore_errors=True)

    def run_with(self, filing_sheets=None, doc=None):
        d = build_corpus_dir(filing_sheets, doc)
        self._dirs.append(d)
        return run_validate(d)

    def test_no_filing_sheets_file_passes(self):
        r = self.run_with()
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn('validation passed', r.stdout)

    def test_sparse_coverage_is_not_an_error(self):
        # No requirement that every document has an entry -- an empty
        # object is valid, same as filing/next_steps.json.
        r = self.run_with(filing_sheets={})
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)

    def test_valid_sheet_passes(self):
        r = self.run_with(filing_sheets=valid_filing_sheets())
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn('validation passed', r.stdout)

    def test_unconfirmed_field_with_no_citations_still_passes(self):
        sheets = valid_filing_sheets()
        sheets['test_doc']['fee'] = unconfirmed_field()
        r = self.run_with(filing_sheets=sheets)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)

    def test_unknown_document_id_caught(self):
        sheets = valid_filing_sheets()
        sheets['no_such_doc'] = valid_sheet()
        r = self.run_with(filing_sheets=sheets)
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn('unknown documents', r.stderr)

    def test_missing_id_caught(self):
        sheets = valid_filing_sheets()
        sheets['test_doc']['id'] = ''
        r = self.run_with(filing_sheets=sheets)
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn('missing id', r.stderr)

    def test_missing_title_caught(self):
        sheets = valid_filing_sheets()
        sheets['test_doc']['title'] = ''
        r = self.run_with(filing_sheets=sheets)
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn('missing title', r.stderr)

    def test_missing_state_caught(self):
        sheets = valid_filing_sheets()
        del sheets['test_doc']['state']
        r = self.run_with(filing_sheets=sheets)
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn('missing or invalid state', r.stderr)

    def test_non_ca_state_caught(self):
        sheets = valid_filing_sheets()
        sheets['test_doc']['state'] = 'NY'
        r = self.run_with(filing_sheets=sheets)
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn('missing or invalid state', r.stderr)

    def test_missing_field_group_caught(self):
        sheets = valid_filing_sheets()
        del sheets['test_doc']['fee']
        r = self.run_with(filing_sheets=sheets)
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn("missing field(s) ['fee']", r.stderr)

    def test_missing_body_caught(self):
        sheets = valid_filing_sheets()
        sheets['test_doc']['fee']['body'] = ''
        r = self.run_with(filing_sheets=sheets)
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn('missing body', r.stderr)

    def test_confirmed_left_unset_caught(self):
        # The whole point of the plan's own CI line -- a field can't
        # silently skip saying whether it's sourced or not.
        sheets = valid_filing_sheets()
        del sheets['test_doc']['fee']['confirmed']
        r = self.run_with(filing_sheets=sheets)
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn('confirmed must be true or false', r.stderr)

    def test_confirmed_true_with_no_citations_caught(self):
        # "CI fails the build if any fee/URL lacks a corpus source" --
        # this is that exact check, for the fee field specifically.
        sheets = valid_filing_sheets()
        sheets['test_doc']['fee']['citations'] = []
        r = self.run_with(filing_sheets=sheets)
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn('confirmed but no citations', r.stderr)

    def test_confirmed_true_with_no_checked_date_caught(self):
        # "...+ current check date" -- the other half of the same line.
        sheets = valid_filing_sheets()
        sheets['test_doc']['filingOffice']['checkedDate'] = None
        r = self.run_with(filing_sheets=sheets)
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn('missing or malformed checkedDate', r.stderr)

    def test_future_checked_date_caught(self):
        sheets = valid_filing_sheets()
        sheets['test_doc']['fee']['checkedDate'] = '2099-01-01'
        r = self.run_with(filing_sheets=sheets)
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn('future checkedDate', r.stderr)

    def test_citation_missing_quote_caught(self):
        sheets = valid_filing_sheets()
        del sheets['test_doc']['fee']['citations'][0]['quote']
        r = self.run_with(filing_sheets=sheets)
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn('citation missing quote', r.stderr)

    def test_citation_url_not_https_caught(self):
        sheets = valid_filing_sheets()
        sheets['test_doc']['fee']['citations'][0]['url'] = 'http://example.gov/fees'
        r = self.run_with(filing_sheets=sheets)
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn('citation url is not https://', r.stderr)

    def test_citation_missing_source_class_caught(self):
        sheets = valid_filing_sheets()
        del sheets['test_doc']['fee']['citations'][0]['sourceClass']
        r = self.run_with(filing_sheets=sheets)
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn('citation missing or invalid sourceClass', r.stderr)

    def test_citation_invalid_source_class_caught(self):
        sheets = valid_filing_sheets()
        sheets['test_doc']['fee']['citations'][0]['sourceClass'] = 'blog-post'
        r = self.run_with(filing_sheets=sheets)
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn('citation missing or invalid sourceClass', r.stderr)

    def test_citation_missing_state_caught(self):
        sheets = valid_filing_sheets()
        del sheets['test_doc']['fee']['citations'][0]['state']
        r = self.run_with(filing_sheets=sheets)
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn('citation missing or invalid state', r.stderr)

    def test_advisory_phrase_in_body_caught(self):
        sheets = valid_filing_sheets()
        sheets['test_doc']['fee']['body'] = 'You must pay this fee promptly.'
        r = self.run_with(filing_sheets=sheets)
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn('advisory phrasing', r.stderr)
        self.assertIn('filing/filing_sheets.json', r.stderr)

    def test_advisory_phrase_in_title_caught(self):
        sheets = valid_filing_sheets()
        sheets['test_doc']['title'] = 'You should file this here'
        r = self.run_with(filing_sheets=sheets)
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn('advisory phrasing', r.stderr)


if __name__ == '__main__':
    unittest.main(verbosity=2)
