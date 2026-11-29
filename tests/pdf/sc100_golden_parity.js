// MVP_BUILD_PLAN.md STEP 15.3's "golden parity test pins the filled
// PDF against the official blank form's field map."
//
// Loads the real, current SC-100 reference PDF (forms/SC-100/
// sc100_reference.pdf -- see forms/SC-100/SOURCE.json for provenance)
// with pdf-lib -- the same library and the same load path
// tools/fill_sc100.js uses in production, not a separate parsing
// route that could drift from it -- and enumerates its actual
// AcroForm field names. Then asserts, field for field, that:
//
//   1. Every field name sc100_form.mjs's SC100_FIELD_MAP maps an
//      answer onto actually exists on the live reference PDF (catches
//      a typo'd field name, or a future SC-100 revision renaming one,
//      immediately -- rather than fillSc100Form() silently doing
//      nothing for a field that no longer exists. fillSc100Form()
//      itself also throws on this; this test additionally proves it
//      WOULD throw, by checking the map against ground truth
//      directly, without needing a fill to trigger it).
//   2. Every field name SC100_BLANK_FIELDS lists also actually exists
//      (no stale entry describing a field the form no longer has).
//   3. SC100_FIELD_MAP's fields + SC100_BLANK_FIELDS' fields +
//      SC100_ACTION_BUTTONS, all together, with no overlap, equal
//      *exactly* the real PDF's full field list -- so nothing on the
//      real form is silently left unaccounted-for, and nothing in
//      this project's bookkeeping describes a field that isn't real.
//
// Usage: node tests/pdf/sc100_golden_parity.js
const fs = require('fs');
const path = require('path');
const { PDFDocument } = require('pdf-lib');

const REFERENCE_PDF_PATH = path.join(__dirname, '..', '..', 'forms', 'SC-100', 'sc100_reference.pdf');
const SOURCE_JSON_PATH = path.join(__dirname, '..', '..', 'forms', 'SC-100', 'SOURCE.json');
const SC100_FORM_MJS_URL = 'file://' + path.join(__dirname, '..', '..', 'supabase', 'functions', '_shared', 'sc100_form.mjs');

(async () => {
  const failures = [];

  const source = JSON.parse(fs.readFileSync(SOURCE_JSON_PATH, 'utf8'));
  if (!source.checkDate || !/^\d{4}-\d{2}-\d{2}$/.test(source.checkDate)) {
    failures.push(`forms/SC-100/SOURCE.json checkDate is missing or malformed: ${JSON.stringify(source.checkDate)}`);
  } else {
    const today = new Date();
    const checked = new Date(source.checkDate + 'T00:00:00Z');
    if (checked > today) failures.push(`forms/SC-100/SOURCE.json checkDate (${source.checkDate}) is in the future.`);
  }
  if (!source.sourceUrl || !source.sourceUrl.startsWith('https://courts.ca.gov/')) {
    failures.push(`forms/SC-100/SOURCE.json sourceUrl should be a courts.ca.gov URL, got: ${JSON.stringify(source.sourceUrl)}`);
  }
  if (!source.formRevision) failures.push('forms/SC-100/SOURCE.json is missing formRevision.');

  const sc100Form = await import(SC100_FORM_MJS_URL);
  const referenceBytes = fs.readFileSync(REFERENCE_PDF_PATH);
  const pdf = await PDFDocument.load(referenceBytes);
  const form = pdf.getForm();
  const realFieldNames = new Set(form.getFields().map(f => f.getName()));

  console.log(`Reference PDF: ${realFieldNames.size} real AcroForm fields (forms checked ${source.checkDate}, ${source.formRevision}).`);

  // 1 & 2: every name this project claims about actually exists.
  const mappedFieldNames = new Set(Object.values(sc100Form.SC100_FIELD_MAP).flat());
  for (const name of mappedFieldNames) {
    if (!realFieldNames.has(name)) {
      failures.push(`SC100_FIELD_MAP maps an answer onto "${name}", which does not exist on the real reference PDF.`);
    }
  }
  const blankFieldNames = new Set(sc100Form.SC100_BLANK_FIELDS.map(b => b.field));
  for (const entry of sc100Form.SC100_BLANK_FIELDS) {
    if (!realFieldNames.has(entry.field)) {
      failures.push(`SC100_BLANK_FIELDS lists "${entry.field}" as left blank, but it does not exist on the real reference PDF.`);
    }
    if (!entry.reason || !entry.reason.trim()) {
      failures.push(`SC100_BLANK_FIELDS entry for "${entry.field}" has no reason.`);
    }
  }
  const buttonNames = new Set(sc100Form.SC100_ACTION_BUTTONS);
  for (const name of buttonNames) {
    if (!realFieldNames.has(name)) {
      failures.push(`SC100_ACTION_BUTTONS lists "${name}", which does not exist on the real reference PDF.`);
    }
  }

  // No field claimed in more than one of the three buckets.
  const seen = new Map();
  const addSeen = (name, bucket) => {
    if (seen.has(name)) failures.push(`"${name}" appears in both ${seen.get(name)} and ${bucket} -- every real field must be accounted for exactly once.`);
    seen.set(name, bucket);
  };
  mappedFieldNames.forEach(n => addSeen(n, 'SC100_FIELD_MAP'));
  blankFieldNames.forEach(n => addSeen(n, 'SC100_BLANK_FIELDS'));
  buttonNames.forEach(n => addSeen(n, 'SC100_ACTION_BUTTONS'));

  // 3: nothing on the real form is unaccounted for either way.
  const accountedFor = new Set([...mappedFieldNames, ...blankFieldNames, ...buttonNames]);
  const unaccounted = [...realFieldNames].filter(n => !accountedFor.has(n));
  if (unaccounted.length) {
    failures.push(`${unaccounted.length} real SC-100 field(s) are not in SC100_FIELD_MAP, SC100_BLANK_FIELDS, or ` +
      `SC100_ACTION_BUTTONS -- they would be silently dropped: ${JSON.stringify(unaccounted)}`);
  }
  const phantom = [...accountedFor].filter(n => !realFieldNames.has(n));
  // (already reported individually above, but double-check the counts tie out)
  if (accountedFor.size - phantom.length !== realFieldNames.size - unaccounted.length) {
    failures.push('Accounting mismatch between claimed and real field sets beyond what was already reported.');
  }

  console.log(`Mapped (filled from answers): ${mappedFieldNames.size}`);
  console.log(`Blank (accounted for, not filled): ${blankFieldNames.size}`);
  console.log(`Action buttons (not data fields): ${buttonNames.size}`);
  console.log(`Total accounted for: ${accountedFor.size} / ${realFieldNames.size} real fields`);

  if (failures.length > 0) {
    console.error(`\n${failures.length} SC-100 golden parity check(s) failed:`);
    failures.forEach(f => console.error(`  - ${f}`));
    process.exit(1);
  }
  console.log('SC-100 golden parity test passed');
})();
