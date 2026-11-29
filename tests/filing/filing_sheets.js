// MVP_BUILD_PLAN.md Step 15.1 acceptance (see filing/README.md for
// exactly what this covers): "Filing instruction sheets for every
// launch-set document that gets filed: filing office or portal URL,
// current fee, payment methods, processing time, what the filer gets
// back... Free in preview; appendix in paid export." Drives the real,
// live resolveFilingSheet()/renderFilingSheet() in a headless browser
// (the same "exercise the real render path" approach as
// tests/filing/next_steps.js uses for the sibling feature), then
// extracts the generated PDF/.docx back out to confirm the appendix is
// real content there too, not just on screen.
//
//   python3 -m http.server 8933 &
//   node tests/filing/filing_sheets.js

const { chromium } = require('playwright');
const fs = require('fs');
const { PDFParse } = require('pdf-parse');
const mammoth = require('mammoth');

const BASE_URL = process.env.GOLDEN_BASE_URL || 'http://localhost:8933';
const ADVISORY_WORDS = /\byou (should|must|need to)\b|\bwe recommend\b|\bmake sure to\b/i;

const PILOT_DOC_ID = 'llc_articles_of_organization';
const BASE_ANSWERS = {
  companyName: 'Acme Ventures, LLC',
  managementStructure: 'member-managed',
  agentName: 'Jordan Lee',
  agentAddress: '123 Main St., Sacramento, CA 95814',
  organizerName: 'Jordan Lee',
};

(async () => {
  const SANDBOX_CHROMIUM = '/opt/pw-browsers/chromium';
  const launchOpts = {
    ...(fs.existsSync(SANDBOX_CHROMIUM) ? { executablePath: SANDBOX_CHROMIUM } : {}),
    args: ['--allow-file-access-from-files'],
  };
  const browser = await chromium.launch(launchOpts);
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.route('https://fonts.googleapis.com/**', r => r.abort());
  await page.goto(`${BASE_URL}/index.html`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => typeof state !== 'undefined' && state.documents && state.filingSheets && typeof pdfMake !== 'undefined' && typeof docx !== 'undefined');

  const checks = [];
  function check(name, pass, detail) {
    checks.push({ name, pass, detail });
    console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}${detail ? ' -- ' + detail : ''}`);
  }

  async function setDocument(docId, answers) {
    return page.evaluate(({ docId, answers }) => {
      const doc = state.documents.find(d => d.id === docId);
      state.document = doc;
      state.answers = { ...answers };
      state.edits = {};
      state.editedClauseIds = new Set();
      state.currentEntryId = null;
      renderOutput();
      showScreen('screen-output');
    }, { docId, answers });
  }

  // --- Shape of the real data: every field on every sheet, every
  // confirmed field carries real citations + a checked-date ---
  const shape = await page.evaluate(() => {
    const sheets = state.filingSheets;
    const docIds = Object.keys(sheets);
    const fieldKeys = ['filingOffice', 'fee', 'paymentMethods', 'processingTime', 'whatYouGetBack'];
    let allFieldsPresent = true, confirmedFieldsSourced = true, unconfirmedFieldsExplainWhy = true;
    docIds.forEach(id => {
      const sheet = sheets[id];
      fieldKeys.forEach(key => {
        const entry = sheet[key];
        if (!entry || !entry.body) { allFieldsPresent = false; return; }
        if (entry.confirmed) {
          if (!entry.checkedDate || !(entry.citations || []).length) confirmedFieldsSourced = false;
        } else if (entry.body.length < 10) {
          unconfirmedFieldsExplainWhy = false;
        }
      });
    });
    return { docCount: docIds.length, allFieldsPresent, confirmedFieldsSourced, unconfirmedFieldsExplainWhy };
  });
  check('at least one launch-set document has a real filing sheet', shape.docCount >= 1, JSON.stringify(shape));
  check('every sheet carries all five fields with a non-empty body', shape.allFieldsPresent, JSON.stringify(shape));
  check('every confirmed field carries a checked-date and at least one citation', shape.confirmedFieldsSourced, JSON.stringify(shape));
  check('every unconfirmed field still explains itself in words, not left blank', shape.unconfirmedFieldsExplainWhy, JSON.stringify(shape));

  // --- Case 1: the pilot document, free on-screen preview ---
  await setDocument(PILOT_DOC_ID, BASE_ANSWERS);
  const case1 = await page.evaluate(() => {
    const content = buildDocumentContent();
    return {
      sectionHidden: document.getElementById('output-filing-sheet').hidden,
      dtCount: document.querySelectorAll('#output-filing-sheet-list dt').length,
      hasFeeText: Array.from(document.querySelectorAll('#output-filing-sheet-list dd')).some(dd => /\$70/.test(dd.textContent)),
      ledeHTML: document.querySelector('#output-filing-sheet .lede').textContent,
      sheetFromContent: !!content.filingSheet,
    };
  });
  check('section is shown once a document with a real filing sheet is rendered', !case1.sectionHidden);
  check('buildDocumentContent() carries the same filingSheet the section renders from', case1.sheetFromContent);
  check('all five labeled fields render as <dt> entries', case1.dtCount === 5, case1.dtCount);
  check('the real $70 LLC-1 fee appears as rendered text, not a placeholder', case1.hasFeeText);
  check('the section intro contains no advisory language', !ADVISORY_WORDS.test(case1.ledeHTML));

  // --- Case 2: a document with no filing-sheet entry at all ---
  const case2 = await page.evaluate(() => {
    const doc = state.documents.find(d => d.id === 'nda');
    state.document = doc;
    state.answers = {};
    (doc.fields || []).forEach(f => { state.answers[f.id] = 'Acme Holdings LLC'; });
    state.edits = {}; state.editedClauseIds = new Set(); state.currentEntryId = null;
    renderOutput();
    return { sectionHidden: document.getElementById('output-filing-sheet').hidden };
  });
  check('a document that is never filed anywhere (nda) hides the section rather than inventing one', case2.sectionHidden);

  // --- Case 3: the sheet appears as real content in every prose export ---
  await setDocument(PILOT_DOC_ID, BASE_ANSWERS);
  const exports = await page.evaluate(async () => {
    const plainText = buildPlainText();
    const pdfBase64 = await pdfMake.createPdf(buildPdfDocDefinition()).getBase64();
    const docxBase64 = await docx.Packer.toBase64String(buildDocxDocument());
    return { plainText, pdfBase64, docxBase64 };
  });
  check('plain-text export includes the filing-instructions heading', exports.plainText.includes('FILING INSTRUCTIONS'));
  check('plain-text export includes the real filing fee', exports.plainText.includes('$70'));
  check('plain-text export has no advisory language in the filing-instructions section', !ADVISORY_WORDS.test(exports.plainText.slice(exports.plainText.indexOf('FILING INSTRUCTIONS'))));

  const pdfBuffer = Buffer.from(exports.pdfBase64, 'base64');
  const pdfParsed = await new PDFParse({ data: pdfBuffer }).getText();
  check('PDF export contains the filing-instructions heading as real extracted text', pdfParsed.text.includes('FILING INSTRUCTIONS'));
  check('PDF export contains the real filing fee as real extracted text', pdfParsed.text.includes('$70'));
  check('PDF export contains no stray \\u0000 (font-glyph coverage, Phase 6.1\'s own check)', !/\u0000/.test(pdfParsed.text));

  const docxBuffer = Buffer.from(exports.docxBase64, 'base64');
  const docxExtracted = await mammoth.extractRawText({ buffer: docxBuffer });
  check('DOCX export contains the filing-instructions heading as real extracted text', docxExtracted.value.includes('FILING INSTRUCTIONS'));
  check('DOCX export contains the real filing fee as real extracted text', docxExtracted.value.includes('$70'));

  await browser.close();

  const failures = checks.filter(c => !c.pass);
  if (failures.length > 0) {
    console.error(`\n${failures.length} filing-sheet check(s) failed.`);
    process.exit(1);
  }
  console.log('\nfiling sheets tests passed');
})();
