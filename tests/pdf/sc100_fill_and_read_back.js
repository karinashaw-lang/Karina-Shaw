// MVP_BUILD_PLAN.md STEP 15.2's fill-and-read-back check: fill SC-100
// with sample answers through tools/fill_sc100.js's real
// fillSc100Pdf(), then re-read the resulting PDF's own field values
// back out with pdf-lib (a fresh PDFDocument.load() on the saved
// bytes, the same way any later consumer -- a browser, Acrobat, this
// project's own code -- would open the file) and confirm they match
// what was written. Also confirms the blank fields really did stay
// blank (sc100_form.mjs's accounting isn't just describing intent)
// and that the note page (the verify stamp + "fills, doesn't file"
// sentence) is really present in the output.
//
// Usage: node tests/pdf/sc100_fill_and_read_back.js
const { PDFDocument } = require('pdf-lib');
const { fillSc100Pdf, loadSmallClaimsInfoSheetDocument, sampleAnswers } = require('../../tools/fill_sc100.js');

(async () => {
  const failures = [];
  const doc = loadSmallClaimsInfoSheetDocument();
  const answers = sampleAnswers(doc);
  console.log('Sample answers:', JSON.stringify(answers));

  const { bytes, filled, coverage } = await fillSc100Pdf(answers, { baseUrl: 'https://example-groundtruth-test.invalid' });

  const readBack = await PDFDocument.load(bytes);
  const form = readBack.getForm();

  const expected = {
    'SC-100[0].Page1[0].CaptionRight[0].County[0].CourtInfo[0]': answers.countyOfFiling.replace(/\s+county(\s+of)?\s*$/i, ''),
    'SC-100[0].Page2[0].PxCaption[0].Plaintiff[0]': answers.plaintiffName,
    'SC-100[0].Page2[0].List1[0].Item1[0].PlaintiffName1[0]': answers.plaintiffName,
    'SC-100[0].Page2[0].List2[0].item2[0].DefendantName1[0]': answers.defendantName,
    'SC-100[0].Page2[0].List3[0].PlaintiffClaimAmount1[0]': answers.claimAmount.replace(/^\$\s*/, ''),
    'SC-100[0].Page2[0].List3[0].Lia[0].FillField2[0]': answers.basisOfClaim,
    'SC-100[0].Page3[0].PxCaption[0].Plaintiff[0]': answers.plaintiffName,
    'SC-100[0].Page4[0].PxCaption[0].Plaintiff[0]': answers.plaintiffName,
    'SC-100[0].Page4[0].Sign[0].Date1[0]': answers.dateSigned,
    'SC-100[0].Page4[0].Sign[0].PlaintiffName1[0]': answers.plaintiffName,
  };

  if (filled.length !== Object.keys(expected).length) {
    failures.push(`fillSc100Pdf() reported filling ${filled.length} field(s), expected ${Object.keys(expected).length}.`);
  }

  for (const [fieldName, expectedValue] of Object.entries(expected)) {
    let actual;
    try {
      actual = form.getTextField(fieldName).getText();
    } catch (err) {
      failures.push(`Could not read back "${fieldName}" after re-loading the filled PDF: ${err.message}`);
      continue;
    }
    if (actual !== expectedValue) {
      failures.push(`"${fieldName}" read back as ${JSON.stringify(actual)}, expected ${JSON.stringify(expectedValue)}.`);
    }
  }

  // Spot-check a representative sample of fields that must stay blank
  // -- a court-clerk field, a not-collected field, a second-plaintiff
  // field, a service-of-process field, and a filer-judgment checkbox
  // -- rather than every one of the 90 (sc100_golden_parity.js already
  // proves the full accounting against the real field list).
  const mustStayBlank = [
    'SC-100[0].Page1[0].CaptionRight[0].CN[0].CaseNumber[0]',
    'SC-100[0].Page2[0].List1[0].Item1[0].PlaintiffAddress1[0]',
    'SC-100[0].Page2[0].List1[0].Item1[0].PlaintiffName2[0]',
    'SC-100[0].Page2[0].List2[0].item2[0].DefendantJob1[0]',
    'SC-100[0].Page4[0].List10[0].li10[0].Checkbox63[0]',
  ];
  for (const fieldName of mustStayBlank) {
    if (!coverage.blankSc100Fields.includes(fieldName)) {
      failures.push(`Expected "${fieldName}" to be in coverage.blankSc100Fields.`);
    }
    const field = form.getField(fieldName);
    const isBlank = typeof field.getText === 'function' ? !field.getText() : (field.isChecked ? !field.isChecked() : true);
    if (!isBlank) failures.push(`Expected "${fieldName}" to stay blank/unchecked in the filled PDF, but it wasn't.`);
  }

  if (coverage.unusedAnswerFields.join(',') !== 'cityState') {
    failures.push(`Expected coverage.unusedAnswerFields to be exactly ["cityState"], got ${JSON.stringify(coverage.unusedAnswerFields)}.`);
  }

  // The note page: verify stamp + the "fills, doesn't file" sentence,
  // both read back from the PDF's own text, not just asserted true of
  // the code that wrote it.
  const pdfParseMod = require('pdf-parse');
  const { PDFParse } = pdfParseMod;
  const parser = new PDFParse({ data: Buffer.from(bytes) });
  const parsed = await parser.getText();
  const text = parsed.text;
  if (readBack.getPageCount() !== 7) failures.push(`Expected 7 pages (6 official + 1 note page), got ${readBack.getPageCount()}.`);
  if (!text.includes('Groundtruth fills in the official form')) {
    failures.push('Note page is missing the "Groundtruth fills in the official form" sentence.');
  }
  if (text.includes('we file it for you') || text.includes('files this form') || /Groundtruth\s+files/.test(text)) {
    failures.push('Note page copy appears to claim Groundtruth files the form -- it must not (Global Rule 15).');
  }
  if (!text.includes('example-groundtruth-test.invalid') || !text.includes('Verify this document')) {
    failures.push('Note page is missing the verify-stamp line.');
  }
  if (!text.includes('cityState')) {
    failures.push('Note page should name cityState as a saved answer with no place on SC-100.');
  }

  console.log(`Filled ${filled.length} field(s), read back ${Object.keys(expected).length} expected value(s), ${readBack.getPageCount()} page(s) total.`);

  if (failures.length > 0) {
    console.error(`\n${failures.length} SC-100 fill-and-read-back check(s) failed:`);
    failures.forEach(f => console.error(`  - ${f}`));
    process.exit(1);
  }
  console.log('SC-100 fill-and-read-back test passed');
})();
