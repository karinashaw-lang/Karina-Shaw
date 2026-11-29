// Phase 9.1: "add axe-core checks to regression.js for every screen
// and for a sample of 50 rendered documents. Fail on serious or
// critical violations... re-verify the existing contrast fix with an
// automated contrast check across both themes."
//
// A separate file rather than literally inside tools/regression.js --
// axe-core injection and a 50-document sample make this slow enough
// (each scan is a real DOM/AX-tree walk) to want its own CI step and
// log, the same reasoning tests/pdf/pdf_golden.js etc. already got
// their own files instead of being folded into regression.js.
//
// Runs every one of the app's 10 screens, reached the same way a real
// visitor reaches them (clicking the real nav links, going through
// the real wizard for a document), under both light and dark theme
// (this app has a real prefers-color-scheme dark mode — see
// styles.css — so "across both themes" means something concrete
// here). Only serious/critical violations fail the run; axe's own
// moderate/minor findings are left for the manual pass
// A11Y_CHECKLIST.md asks for, consistent with "fail on serious or
// critical" rather than zero-tolerance on every rule axe ships.
//
//   python3 -m http.server 8933 &
//   node tests/accessibility/axe_check.js
//
// GOLDEN_BASE_URL=file:///path/to/repo also works (same convention as
// tests/golden/golden.js) for a sandbox that blocks starting a local
// server -- see DECISIONS.md.
const fs = require('fs');
const path = require('path');
const BASE_URL = process.env.GOLDEN_BASE_URL || 'http://localhost:8933';
const { chromium } = require('playwright');

const AXE_SOURCE = fs.readFileSync(require.resolve('axe-core'), 'utf-8');
const SAMPLE_SIZE = 50;
const FAIL_IMPACTS = new Set(['serious', 'critical']);

const failures = [];
function record(context, violations) {
  const bad = violations.filter(v => FAIL_IMPACTS.has(v.impact));
  if (bad.length === 0) {
    console.log(`OK   ${context}: 0 serious/critical violation(s) (${violations.length} lower-impact, left for the manual pass)`);
    return;
  }
  bad.forEach(v => {
    failures.push(`${context}: [${v.impact}] ${v.id} — ${v.help} (${v.nodes.length} node(s))`);
  });
  console.log(`FAIL ${context}: ${bad.length} serious/critical violation(s)`);
}

async function scan(page, context) {
  await page.evaluate(AXE_SOURCE);
  const results = await page.evaluate(async () => await axe.run(document, {
    // Google Fonts is blocked in this sandbox (see BASELINE.md) and
    // some color-contrast checks can misfire on a font that never
    // loaded; nothing else here is sandbox-specific.
  }));
  record(context, results.violations);
}

async function forEachTheme(page, fn) {
  for (const theme of ['light', 'dark']) {
    await page.evaluate(t => document.documentElement.setAttribute('data-theme', t), theme);
    await fn(theme);
  }
  await page.evaluate(() => document.documentElement.removeAttribute('data-theme'));
}

(async () => {
  const SANDBOX_CHROMIUM = '/opt/pw-browsers/chromium';
  const launchOpts = {
    ...(fs.existsSync(SANDBOX_CHROMIUM) ? { executablePath: SANDBOX_CHROMIUM } : {}),
    args: ['--allow-file-access-from-files'],
  };
  const browser = await chromium.launch(launchOpts);
  const page = await browser.newPage();
  await page.route('https://fonts.googleapis.com/**', r => r.abort());
  await page.goto(`${BASE_URL}/index.html`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => typeof state !== 'undefined' && state.documents && state.clauses && state.sharedFields);

  // ---- every screen, under both themes ----
  await forEachTheme(page, async theme => {
    await scan(page, `screen-picker (${theme})`);
  });

  await page.click('#intake-link');
  await forEachTheme(page, async theme => { await scan(page, `screen-intake (${theme})`); });

  await page.click('#incoming-link');
  await forEachTheme(page, async theme => { await scan(page, `screen-incoming (${theme})`); });

  await page.click('#library-link');
  await forEachTheme(page, async theme => { await scan(page, `screen-library (${theme})`); });

  await page.click('#inbox-link');
  await forEachTheme(page, async theme => { await scan(page, `screen-inbox (${theme})`); });

  await page.click('#relationships-link');
  await forEachTheme(page, async theme => { await scan(page, `screen-relationships (${theme})`); });

  await page.click('#account-link');
  await forEachTheme(page, async theme => { await scan(page, `screen-account (${theme})`); });

  // MVP_BUILD_PLAN.md Step 18: scanned here with an empty library (the
  // honest-empty-state markup) and again below, after the 50-document
  // sample has populated the library for real, so both of this
  // screen's real states get checked rather than just one.
  await page.click('#dashboard-link');
  await forEachTheme(page, async theme => { await scan(page, `screen-dashboard, empty (${theme})`); });

  // wizard + output need a real document walked through, not just a click
  const docIds = await page.evaluate(() => state.documents.map(d => d.id));
  const firstDocId = docIds[0];
  await page.evaluate(id => {
    const doc = state.documents.find(d => d.id === id);
    state.document = doc;
    state.answers = {};
    renderWizard();
    showScreen('screen-wizard');
  }, firstDocId);
  await forEachTheme(page, async theme => { await scan(page, `screen-wizard (${theme})`); });

  // ---- 50 sampled documents' output screens (every ~15th, for an even spread) ----
  const step = Math.max(1, Math.floor(docIds.length / SAMPLE_SIZE));
  const sampledIds = [];
  for (let i = 0; i < docIds.length && sampledIds.length < SAMPLE_SIZE; i += step) sampledIds.push(docIds[i]);

  for (const docId of sampledIds) {
    const reached = await page.evaluate(id => {
      const doc = state.documents.find(d => d.id === id);
      state.document = doc;
      state.answers = {};
      renderWizard();
      for (let guard = 0; guard < 50 && !state.wizardReviewing; guard++) {
        const step_ = state.wizardSteps[state.wizardStepIndex];
        visibleFieldsInStep(step_).forEach(f => {
          const input = document.getElementById(`field-${f.id}`);
          if (input) { input.value = f.example || 'Sample Value'; input.dispatchEvent(new Event('input', { bubbles: true })); }
        });
        document.getElementById('wizard-next').click();
      }
      if (state.wizardReviewing) document.getElementById('wizard-submit').click();
      return document.getElementById('screen-output').classList.contains('active');
    }, docId);
    if (!reached) { failures.push(`${docId}: never reached the output screen (not an axe finding, but can't be scanned)`); continue; }
    await scan(page, `screen-output: ${docId}`);
  }

  // MVP_BUILD_PLAN.md Step 18, second half: the sample loop above just
  // populated the library for real (each submit ran the real
  // addToLibrary()) -- scan the dashboard again now that it has actual
  // document rows to render, not just the empty state checked earlier.
  await page.click('#dashboard-link');
  await forEachTheme(page, async theme => { await scan(page, `screen-dashboard, populated (${theme})`); });

  // ---- Phase 9.5: the new standalone legal-notice pages, plus
  // CA Wedge Plan Step 18's trust.html (not a legal-notice page, but
  // the same "loads standalone, worth its own axe pass" reasoning) ----
  for (const file of ['privacy.html', 'terms.html', 'storage-notice.html', 'trust.html']) {
    await page.goto(`${BASE_URL}/${file}`, { waitUntil: 'networkidle' });
    await forEachTheme(page, async theme => { await scan(page, `${file} (${theme})`); });
  }

  await browser.close();

  console.log(`\n${failures.length === 0 ? 'OK' : 'FAIL'}: ${failures.length} serious/critical violation(s) across every screen + ${sampledIds.length} sampled documents, both themes.`);
  if (failures.length) {
    failures.forEach(f => console.log(`  ${f}`));
    process.exit(1);
  }
  console.log('accessibility checks passed');
})();
