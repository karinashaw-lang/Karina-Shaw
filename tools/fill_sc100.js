#!/usr/bin/env node
// MVP_BUILD_PLAN.md STEP 15.2: the SC-100 form-fill tool. Loads the
// real, current SC-100 reference PDF (forms/SC-100/sc100_reference.pdf
// -- see forms/SC-100/SOURCE.json for where/when it was fetched and
// why this is a decrypted copy, not the original), stamps a
// small_claims_info_sheet agreement's answers into it through pdf-lib
// (this project's existing PDF library, same one
// supabase/functions/release-document/index.ts's renderPdf() already
// uses -- see that file for the established "build a PDF server-side"
// pattern this reuses), and writes the filled PDF back out.
//
// This is a different operation from renderPdf(): that function draws
// an entirely new page of content from scratch. This one loads an
// existing AcroForm and sets values on fields that already exist on
// it (`PDFDocument.load()` + `form.getTextField(name).setText(value)`,
// pdf-lib's documented API for exactly this) -- the field map and the
// "which fields get left blank, and why" accounting live in
// supabase/functions/_shared/sc100_form.mjs, imported unchanged here.
//
// Scope: SC-100 only -- the one form STEP 15.2 names. This is not a
// framework for filling arbitrary official forms.
//
// Usage:
//   node tools/fill_sc100.js --out <path.pdf> [--answers <path.json>]
//
// With no --answers, fills from small_claims_info_sheet's own
// documented field examples (data/documents.json), the same
// convention tests/pdf/pdf_golden.js's sampleValueFor() uses for a
// quick, real smoke-fill.
//
// tests/pdf/sc100_golden_parity.js and
// tests/pdf/sc100_fill_and_read_back.js both call fillSc100Pdf()
// below directly rather than shelling out to this CLI, so this file
// also exports it for that reuse.

const fs = require('fs');
const path = require('path');

const REFERENCE_PDF_PATH = path.join(__dirname, '..', 'forms', 'SC-100', 'sc100_reference.pdf');
const DOCUMENTS_JSON_PATH = path.join(__dirname, '..', 'data', 'documents.json');
const ENGINE_MJS_URL = 'file://' + path.join(__dirname, '..', 'supabase', 'functions', '_shared', 'document_engine.mjs');
const SC100_FORM_MJS_URL = 'file://' + path.join(__dirname, '..', 'supabase', 'functions', '_shared', 'sc100_form.mjs');
const SOURCE_JSON_PATH = path.join(__dirname, '..', 'forms', 'SC-100', 'SOURCE.json');

function loadSmallClaimsInfoSheetDocument() {
  const raw = JSON.parse(fs.readFileSync(DOCUMENTS_JSON_PATH, 'utf8'));
  const docs = Array.isArray(raw) ? raw : raw.documents;
  const doc = docs.find(d => d.id === 'small_claims_info_sheet');
  if (!doc) throw new Error('small_claims_info_sheet not found in data/documents.json');
  return doc;
}

function sampleAnswers(doc) {
  const answers = {};
  (doc.fields || []).forEach(f => { answers[f.id] = f.example || f.placeholder || `Sample ${f.label}`; });
  return answers;
}

// Same word-wrap approach as release-document/index.ts's own
// wrapText() -- a small, pure, independently-testable helper, kept
// local for the same reason that file keeps its copy local: pdf-lib
// doesn't wrap or paginate running text for you.
function wrapText(text, font, size, maxWidth) {
  const lines = [];
  for (const paragraph of text.split('\n')) {
    const words = paragraph.split(' ');
    let current = '';
    for (const word of words) {
      const trial = current ? `${current} ${word}` : word;
      if (font.widthOfTextAtSize(trial, size) > maxWidth && current) {
        lines.push(current);
        current = word;
      } else {
        current = trial;
      }
    }
    lines.push(current);
  }
  return lines;
}

// Adds one plain note page after the official form's own 6 pages --
// deliberately a page of its own rather than text drawn over the
// government's printed pages, so nothing here can be mistaken for
// part of the official SC-100 itself. Carries exactly the verify
// stamp every other rendered document in this project already gets
// (verifyPageUrl(), reused unchanged from document_engine.mjs) plus
// the one sentence Global Rule 15 requires: Groundtruth fills in the
// official form with the filer's answers, and does not file it.
async function addNotePage(pdf, { PDFDocument, StandardFonts, rgb }, { documentId, baseUrl, formRevision, checkDate, filledCount, blankCount }, coverage) {
  const PAGE_WIDTH = 612, PAGE_HEIGHT = 792, MARGIN = 56;
  const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  let y = PAGE_HEIGHT - MARGIN;

  function writeLines(text, font, size, color = rgb(0.1, 0.1, 0.1), gapAfter = 10) {
    const lineHeight = size * 1.35;
    for (const line of wrapText(text, font, size, CONTENT_WIDTH)) {
      page.drawText(line, { x: MARGIN, y, size, font, color });
      y -= lineHeight;
    }
    y -= gapAfter;
  }

  writeLines('GROUNDTRUTH — FILLED-COPY NOTE (NOT PART OF THE OFFICIAL SC-100 FORM)', bold, 11, rgb(0, 0, 0), 12);
  writeLines(
    'This copy of SC-100, Plaintiff’s Claim and ORDER to Go to Small Claims Court (Judicial Council of ' +
    'California, ' + formRevision + '), was filled in with the answers saved for Small Claims Court — ' +
    'Information Sheet. Groundtruth fills in the official form with those answers. Groundtruth does not file ' +
    'this form with the court.',
    regular, 10
  );
  writeLines(
    `${filledCount} of the form's own fields were filled from the saved answers. The remaining ${blankCount} ` +
    'were left blank on purpose: fields the court clerk completes when the claim is filed, fields this ' +
    'project’s own interview doesn’t collect, and checkboxes that call for the filer’s own judgment ' +
    '(Global Rule 15: Groundtruth fills in known facts and never decides which boxes apply). Review every blank ' +
    'field and checkbox before filing.',
    regular, 10
  );
  if (coverage.unusedAnswerFields.length) {
    writeLines(
      `Saved answer(s) with no place on SC-100: ${coverage.unusedAnswerFields.join(', ')}.`,
      regular, 9.5, rgb(0.3, 0.32, 0.27)
    );
  }
  writeLines(`Reference form checked ${checkDate} directly against courts.ca.gov.`, regular, 9, rgb(0.3, 0.32, 0.27));
  if (baseUrl) {
    writeLines(`Verify this document's sourcing at: ${baseUrlVerifyLine(baseUrl, documentId)}`, regular, 9, rgb(0.3, 0.32, 0.27));
  }
  const generatedOn = new Date().toISOString().slice(0, 10);
  page.drawText(`${documentId} · sc100 filled copy · generated ${generatedOn}`, { x: MARGIN, y: 26, size: 8, font: regular, color: rgb(0.3, 0.32, 0.27) });
}

function baseUrlVerifyLine(baseUrl, documentId) {
  const base = (baseUrl || '').replace(/\/$/, '');
  return base ? `${base}/verify/${documentId}.html` : `verify/${documentId}.html`;
}

// The actual fill: loads the reference PDF fresh (so repeated calls
// never mutate shared state), fills it via sc100_form.mjs's pure
// fillSc100Form(), appends the note page above, and returns the bytes.
// Exported for tests/pdf/sc100_golden_parity.js and
// tests/pdf/sc100_fill_and_read_back.js to call directly.
async function fillSc100Pdf(answers, { baseUrl = '' } = {}) {
  const pdfLib = require('pdf-lib');
  const { PDFDocument } = pdfLib;
  const sc100Form = await import(SC100_FORM_MJS_URL);

  const referenceBytes = fs.readFileSync(REFERENCE_PDF_PATH);
  const pdf = await PDFDocument.load(referenceBytes);
  const form = pdf.getForm();

  const filled = sc100Form.fillSc100Form(form, answers);
  const coverage = sc100Form.describeSc100Coverage(answers);

  const source = JSON.parse(fs.readFileSync(SOURCE_JSON_PATH, 'utf8'));
  await addNotePage(pdf, pdfLib, {
    documentId: sc100Form.SC100_DOCUMENT_ID,
    baseUrl,
    formRevision: source.formRevision,
    checkDate: source.checkDate,
    filledCount: filled.length,
    blankCount: sc100Form.SC100_BLANK_FIELDS.length,
  }, coverage);

  // Keep the form fillable (not flattened) -- this is a filled copy
  // for the filer to review, not a final locked document, and
  // flattening would also bake in the still-blank fields as
  // permanently blank rather than leaving them completable by hand.
  const bytes = await pdf.save();
  return { bytes, filled, coverage };
}

async function main() {
  const args = process.argv.slice(2);
  const get = flag => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const outPath = get('--out');
  const answersPath = get('--answers');
  if (!outPath) {
    console.error('Usage: node tools/fill_sc100.js --out <path.pdf> [--answers <path.json>]');
    process.exit(1);
  }

  const doc = loadSmallClaimsInfoSheetDocument();
  const answers = answersPath ? JSON.parse(fs.readFileSync(answersPath, 'utf8')) : sampleAnswers(doc);

  const { bytes, filled, coverage } = await fillSc100Pdf(answers, {});
  fs.writeFileSync(outPath, bytes);
  console.log(`Wrote ${outPath} (${bytes.length} bytes).`);
  console.log(`Filled ${filled.length} SC-100 field(s): ${filled.join(', ')}`);
  console.log(`Left blank: ${coverage.blankSc100Fields.length} field(s) (see SC100_BLANK_FIELDS for reasons).`);
  if (coverage.missingAnswerFields.length) {
    console.log(`Note: these mapped answers had no value: ${coverage.missingAnswerFields.join(', ')}`);
  }
}

module.exports = { fillSc100Pdf, loadSmallClaimsInfoSheetDocument, sampleAnswers, REFERENCE_PDF_PATH, SOURCE_JSON_PATH };

if (require.main === module) {
  main().catch(err => { console.error(err); process.exit(1); });
}
