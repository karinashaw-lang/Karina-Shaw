#!/usr/bin/env python3
"""tools/build_release_bundle.py should be deterministic -- re-running
it with no real data change should produce byte-identical output.
Written after a real non-determinism was found and fixed (2026-11-23):
the `levels` dict used to be built by iterating a set comprehension
(`found_ids`), whose iteration order depends on Python's per-process
string hash seed, so the committed file's key order changed on every
run with no real content change -- a spurious diff, not a bug in the
data itself, but real noise this test exists to catch a return of.

    python3 tests/tools/test_build_release_bundle.py
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'tools'))
import build_release_bundle as bundle  # noqa: E402


class TestBuildReleaseBundleDeterminism(unittest.TestCase):
    def test_levels_output_is_byte_stable_across_runs(self):
        import json
        _, _, levels_out_a, _, _ = bundle.build()
        _, _, levels_out_b, _, _ = bundle.build()
        self.assertEqual(
            json.dumps(levels_out_a, sort_keys=False),
            json.dumps(levels_out_b, sort_keys=False),
            'levels dict key order changed between two runs with no real data change -- '
            'likely built from a set comprehension again instead of a stable-ordered list.',
        )

    def test_docs_and_clauses_output_is_stable_across_runs(self):
        docs_a, clauses_a, _, meta_a, filing_sheets_a = bundle.build()
        docs_b, clauses_b, _, meta_b, filing_sheets_b = bundle.build()
        self.assertEqual(docs_a, docs_b)
        self.assertEqual(clauses_a, clauses_b)
        self.assertEqual(meta_a, meta_b)
        self.assertEqual(filing_sheets_a, filing_sheets_b)

    def test_filing_sheets_output_is_scoped_to_launch_set(self):
        # MVP_BUILD_PLAN.md Step 15.1: the bundle filters
        # filing/filing_sheets.json down to launch-set documents only,
        # the same way it already filters clauses -- every key in the
        # bundled output must be a document the bundle also ships.
        docs_out, _, _, _, filing_sheets_out = bundle.build()
        launch_set_ids = {d['id'] for d in docs_out['documents']}
        bundled_ids = set(filing_sheets_out['filingSheets'].keys())
        self.assertTrue(
            bundled_ids.issubset(launch_set_ids),
            f'filing sheet(s) bundled for non-launch-set document(s): {bundled_ids - launch_set_ids}',
        )


if __name__ == '__main__':
    unittest.main()
