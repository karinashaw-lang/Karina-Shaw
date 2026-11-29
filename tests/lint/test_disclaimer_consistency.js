// MVP_BUILD_PLAN.md Step 19A.1: "the disclaimer is one canonical
// string with CI placement tests everywhere [it] is... placed." This
// checks the specific places the sweep found the *same* disclaimer
// rendered more than once and canonicalized into one shared source
// (see review/COPY_LINT_SWEEP.md for the full inventory, including
// the related-but-distinct notices this test deliberately leaves
// alone). Pure file-text checks, no browser and no build step needed
// -- same shape as tests/tools/test_error_report_summary.js.
//
//   node tests/lint/test_disclaimer_consistency.js
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const checks = [];
function check(name, cond, detail) {
  checks.push({ name, ok: !!cond, detail });
}

// 1. app.js's WIZARD_FIELDS_DISCLAIMER constant (the wizard's
// field-entry screen notice) is quoted verbatim, word for word, in
// methodology.html's "In practice" example -- a factual claim about
// the real product, not free-standing prose, so it must track the
// real constant rather than a second hand-typed copy.
{
  const appJs = read('app.js');
  const m = appJs.match(/const WIZARD_FIELDS_DISCLAIMER = '([^']+)';/);
  check('app.js defines WIZARD_FIELDS_DISCLAIMER', !!m, 'constant not found in app.js');
  if (m) {
    const canonical = m[1];
    const methodology = read('methodology.html');
    check(
      'methodology.html quotes WIZARD_FIELDS_DISCLAIMER verbatim',
      methodology.includes(`"${canonical}"`),
      `expected methodology.html to contain the quoted sentence: "${canonical}"`
    );
    // Also confirm the wizard actually renders it (not just defines it).
    check(
      'app.js renders WIZARD_FIELDS_DISCLAIMER in the wizard lede',
      /wizard-lede['"]\)\.textContent =\s*\n?\s*`[^`]*\$\{WIZARD_FIELDS_DISCLAIMER\}/.test(appJs),
      'renderWizard() no longer interpolates WIZARD_FIELDS_DISCLAIMER into #wizard-lede'
    );
  }
}

// 2. The shared "Draft — not yet reviewed by an attorney or published
// as final." opening sentence of the legal-draft-notice banner must
// stay identical across all three legal-notice pages that use it.
{
  const DRAFT_SENTENCE = 'Draft — not yet reviewed by an attorney or published as final.';
  const pages = ['privacy.html', 'terms.html', 'storage-notice.html'];
  for (const page of pages) {
    const text = read(page);
    check(
      `${page} legal-draft-notice opens with the canonical draft sentence`,
      text.includes(`<strong>${DRAFT_SENTENCE}</strong>`),
      `expected <strong>${DRAFT_SENTENCE}</strong> in ${page}`
    );
  }
}

// 3. tools/generate_seo_pages.py: render_document_page() and
// render_question_page() had drifted into two different wordings of
// the same "not legal advice" notice (Step 19A.1 finding, see
// review/COPY_LINT_SWEEP.md). Both must now reference the one
// SEO_PAGE_DISCLAIMER constant, not a re-typed literal.
{
  const seoGen = read('tools/generate_seo_pages.py');
  const m = seoGen.match(/SEO_PAGE_DISCLAIMER = "([^"]+)"/);
  check('generate_seo_pages.py defines SEO_PAGE_DISCLAIMER', !!m, 'constant not found');
  if (m) {
    const uses = seoGen.split('<p>{SEO_PAGE_DISCLAIMER}</p>').length - 1;
    check(
      'both render_document_page() and render_question_page() embed SEO_PAGE_DISCLAIMER',
      uses === 2,
      `expected exactly 2 uses of "<p>{SEO_PAGE_DISCLAIMER}</p>", found ${uses}`
    );
    // Guard against a stray hand-typed duplicate reappearing instead
    // of a reference to the constant.
    const canonical = m[1];
    const literalReoccurrences = seoGen.split(canonical).length - 1;
    check(
      'the disclaimer text itself appears only once in the source (the constant)',
      literalReoccurrences === 1,
      `expected the literal disclaimer text to appear exactly once (as the constant definition), found ${literalReoccurrences}`
    );
  }
}

const failed = checks.filter((c) => !c.ok);
checks.forEach((c) => console.log(`${c.ok ? 'OK  ' : 'FAIL'} ${c.name}${!c.ok ? ' -- ' + c.detail : ''}`));
console.log(`\n${checks.length - failed.length}/${checks.length} disclaimer-consistency checks passed.`);
if (failed.length) process.exit(1);
console.log('disclaimer consistency checks passed');
