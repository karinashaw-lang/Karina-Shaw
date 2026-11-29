# forms/

MVP_BUILD_PLAN.md STEP 15.2's official-form-fill pilot. Real, current
California Judicial Council form PDFs, fetched directly from
courts.ca.gov, kept as reference copies for the form-fill tool and its
tests to load -- never hand-edited, never a field name or layout
guessed from the visual page.

Each form gets its own subdirectory, keyed by form number:

- `<FORM-ID>/SOURCE.json` -- provenance: the real courts.ca.gov URL,
  the date it was fetched/checked, the revision line printed on the
  form itself, and a sha256 of every file below (checked by
  `tools/validate_corpus.py` on every run, same discipline as every
  other sourced fact in this corpus carrying a checkedDate).
- `<FORM-ID>/<form>_official.pdf` -- byte-for-byte as fetched. Kept
  for provenance/hash verification, not loaded by code.
- `<FORM-ID>/<form>_reference.pdf` -- the same form, same AcroForm
  field names/values/layout, with any blocking encryption removed so
  this project's existing PDF library (pdf-lib) can actually parse
  it. This is the file the fill tool and the golden-parity test load.
  See the form's own `SOURCE.json.decryptionNote` for why this step
  exists (or whether it was even needed) and how it was verified to
  change nothing else.

## SC-100 (the pilot)

`SC-100/` -- Plaintiff's Claim and ORDER to Go to Small Claims Court.
The one form STEP 15.2 scopes this work to. See:

- `supabase/functions/_shared/sc100_form.mjs` -- the field map (which
  `small_claims_info_sheet` answer fills which real SC-100 field) and
  the honest, field-by-field accounting of everything left blank and
  why.
- `tools/fill_sc100.js` -- the fill tool.
- `tests/pdf/sc100_golden_parity.js` -- pins the field map against the
  real reference PDF's actual field list.
- `tests/pdf/sc100_fill_and_read_back.js` -- fills sample answers,
  re-reads the resulting PDF's own fields back out, confirms they
  match.

Scope note: SC-100 only. SC-100A (additional parties) and
SC-100-INFO are separate Judicial Council forms, not covered here,
and this is deliberately not a framework for filling arbitrary
official forms -- see `SC-100/SOURCE.json.scope`.
