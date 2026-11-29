// MVP_BUILD_PLAN.md Step 18.2: "one tap starts a fresh copy pre-filled
// with everything except client-specific fields." Focused test for
// app.js's newClientEligibleFields()/blankClientFields()/
// startNewClientCopy() and dashboard.js's "New client" button that
// calls them -- exercises the real functions and the real dashboard
// screen in a headless browser (the same "real render path, not a
// reimplementation" approach as tests/library/versioning.js), not a
// Node-side reimplementation of which fields are client-specific.
//
//   python3 -m http.server 8933 &
//   node tests/dashboard/new_client.js

const fs = require('fs');
const { chromium } = require('playwright');

const BASE_URL = process.env.GOLDEN_BASE_URL || 'http://localhost:8933';

const checks = [];
function check(name, pass, detail) {
  checks.push({ name, pass, detail });
  console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}${detail ? ' -- ' + detail : ''}`);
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
  await page.waitForFunction(() => typeof state !== 'undefined' && state.documents && state.clauses);

  // ---- the pure eligibility/blanking logic, directly ----
  const pureResult = await page.evaluate(() => {
    const out = {};
    out.icFields = newClientEligibleFields('independent_contractor');
    out.ndaFields = newClientEligibleFields('nda');
    out.fsaFields = newClientEligibleFields('freelance_service_agreement');
    out.ineligible = newClientEligibleFields('job_description');

    out.icBlanked = blankClientFields('independent_contractor', {
      companyName: 'Acme Studio LLC', employeeName: 'Old Contractor', scopeOfWork: 'Design work', paymentTerms: '$75/hr',
    });
    out.ndaBlanked = blankClientFields('nda', { companyName: 'Acme Studio LLC', employeeName: 'Old Recipient' });
    out.fsaBlanked = blankClientFields('freelance_service_agreement', {
      hiringPartyName: 'Old Hiring Co', contractorName: 'Jordan Lee', workDescription: 'Design', contractPrice: '$2,500',
      paymentSchedule: '50/50', terminationNoticeDays: '14', dateSigned: '2026-01-01',
    });
    // An ineligible document's answers come back unchanged, not emptied.
    out.ineligibleBlanked = blankClientFields('job_description', { companyName: 'Acme Studio LLC' });
    return out;
  });

  check('independent_contractor: only employeeName is eligible to blank', JSON.stringify(pureResult.icFields) === '["employeeName"]', JSON.stringify(pureResult.icFields));
  check('nda: only employeeName is eligible to blank', JSON.stringify(pureResult.ndaFields) === '["employeeName"]', JSON.stringify(pureResult.ndaFields));
  check('freelance_service_agreement: only hiringPartyName is eligible to blank', JSON.stringify(pureResult.fsaFields) === '["hiringPartyName"]', JSON.stringify(pureResult.fsaFields));
  check('a document outside the three named ones is not eligible at all', pureResult.ineligible === null);

  check('independent_contractor: client field (employeeName) blanked', pureResult.icBlanked.employeeName === '');
  check('independent_contractor: reusable field (companyName) preserved', pureResult.icBlanked.companyName === 'Acme Studio LLC');
  check('independent_contractor: engagement fields preserved, not guessed at', pureResult.icBlanked.scopeOfWork === 'Design work' && pureResult.icBlanked.paymentTerms === '$75/hr');

  check('nda: client field (employeeName) blanked', pureResult.ndaBlanked.employeeName === '');
  check('nda: reusable field (companyName) preserved', pureResult.ndaBlanked.companyName === 'Acme Studio LLC');

  check('freelance_service_agreement: client field (hiringPartyName) blanked', pureResult.fsaBlanked.hiringPartyName === '');
  check('freelance_service_agreement: reusable field (contractorName) preserved', pureResult.fsaBlanked.contractorName === 'Jordan Lee');
  check('freelance_service_agreement: engagement fields preserved', pureResult.fsaBlanked.workDescription === 'Design' && pureResult.fsaBlanked.contractPrice === '$2,500');

  check('an ineligible document\'s answers come back unchanged', pureResult.ineligibleBlanked.companyName === 'Acme Studio LLC');

  // ---- startNewClientCopy(): the real wizard-opening side effect ----
  const copyResult = await page.evaluate(() => {
    localStorage.removeItem('groundtruth-library');
    showScreen('screen-picker');

    const out = {};

    // Eligible document: independent_contractor.
    const icDoc = state.documents.find(d => d.id === 'independent_contractor');
    state.document = icDoc;
    state.answers = { companyName: 'Acme Studio LLC', employeeName: 'Old Contractor', scopeOfWork: 'Design work', paymentTerms: '$75/hr' };
    const icEntry = addToLibrary(icDoc.id, icDoc.title, state.answers);

    showScreen('screen-picker');
    state.document = null;
    state.answers = {};
    const icStarted = startNewClientCopy(icEntry);
    out.icStarted = icStarted;
    out.icScreenActive = document.getElementById('screen-wizard').classList.contains('active');
    out.icAnswersAfter = { ...state.answers };
    out.icEmployeeInput = document.getElementById('field-employeeName') ? document.getElementById('field-employeeName').value : null;
    out.icCompanyInput = document.getElementById('field-companyName') ? document.getElementById('field-companyName').value : null;

    // Ineligible document: job_description -- startNewClientCopy()
    // should refuse (no eligible-field list for it), leaving state and
    // the active screen exactly as they were.
    showScreen('screen-picker');
    const jdDoc = state.documents.find(d => d.id === 'job_description');
    state.document = jdDoc;
    state.answers = {};
    jdDoc.fields.forEach(f => { state.answers[f.id] = 'Acme Holdings LLC'; });
    const jdEntry = addToLibrary(jdDoc.id, jdDoc.title, state.answers);

    showScreen('screen-picker');
    state.document = null;
    state.answers = {};
    const jdStarted = startNewClientCopy(jdEntry);
    out.jdStarted = jdStarted;
    out.jdScreenStillPicker = document.getElementById('screen-picker').classList.contains('active');
    out.jdDocumentUnset = state.document === null;

    return out;
  });

  check('startNewClientCopy() reports success for an eligible document', copyResult.icStarted === true);
  check('startNewClientCopy() opens the wizard screen', copyResult.icScreenActive === true);
  check('the real wizard field for the client name renders blank', copyResult.icEmployeeInput === '');
  check('the real wizard field for the reusable company name renders prefilled', copyResult.icCompanyInput === 'Acme Studio LLC');

  check('startNewClientCopy() refuses an ineligible document', copyResult.jdStarted === false);
  check('a refused call leaves the screen exactly as it was', copyResult.jdScreenStillPicker === true);
  check('a refused call leaves state.document untouched', copyResult.jdDocumentUnset === true);

  // ---- the dashboard screen's own "New client" button ----
  const dashboardResult = await page.evaluate(() => {
    showScreen('screen-picker');
    renderDashboardScreen();
    showScreen('screen-dashboard');

    const out = {};
    const icEntry = loadLibrary().find(e => e.documentId === 'independent_contractor');
    const jdEntry = loadLibrary().find(e => e.documentId === 'job_description');
    out.icButton = !!document.querySelector(`[aria-label="Start a new client copy of ${icEntry.title}"]`);
    out.jdButton = !!document.querySelector(`[aria-label="Start a new client copy of ${jdEntry.title}"]`);

    document.querySelector(`[aria-label="Start a new client copy of ${icEntry.title}"]`).click();
    out.screenAfterClick = document.getElementById('screen-wizard').classList.contains('active');
    out.employeeInputAfterClick = document.getElementById('field-employeeName') ? document.getElementById('field-employeeName').value : null;
    out.companyInputAfterClick = document.getElementById('field-companyName') ? document.getElementById('field-companyName').value : null;
    return out;
  });

  check('dashboard shows a "New client" button for an eligible document', dashboardResult.icButton === true);
  check('dashboard shows no "New client" button for an ineligible document', dashboardResult.jdButton === false);
  check('clicking it opens the wizard', dashboardResult.screenAfterClick === true);
  check('clicking it blanks the client field in the real DOM', dashboardResult.employeeInputAfterClick === '');
  check('clicking it preserves the reusable field in the real DOM', dashboardResult.companyInputAfterClick === 'Acme Studio LLC');

  await browser.close();

  const failures = checks.filter(c => !c.pass);
  if (failures.length > 0) {
    console.error(`\n${failures.length} new-client check(s) failed.`);
    process.exit(1);
  }
  console.log('\nnew-client prefill tests passed');
})();
