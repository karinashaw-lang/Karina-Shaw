// MVP_BUILD_PLAN.md STEP 15.2-15.4: stamping this project's own
// small_claims_info_sheet interview answers into the real California
// SC-100 ("Plaintiff's Claim and ORDER to Go to Small Claims Court")
// AcroForm fields -- "fill in the official form with your answers,"
// never "we file it for you" (Global Rule 15: clerical self-help only;
// we never pick which form applies or judge applicability).
//
// Scope, stated plainly: SC-100 only, the one form STEP 15.2 names.
// This file is not a form-fill framework -- there is exactly one
// field map below, for exactly one document (small_claims_info_sheet)
// and exactly one official form (SC-100).
//
// Every real SC-100 field name below (SC100_FIELD_NAMES and every
// name inside SC100_BLANK_FIELDS) was read programmatically off the
// actual, current SC-100 PDF -- forms/SC-100/sc100_reference.pdf, the
// decrypted copy of forms/SC-100/sc100_official.pdf fetched straight
// from courts.ca.gov (see forms/SC-100/SOURCE.json for the exact URL,
// fetch/check date, and why a decrypted copy is what gets loaded) --
// with pypdf's PdfReader.get_fields() and independently re-confirmed
// with pdf-lib's own form.getFields(). None of them are guessed from
// the visual layout, and tests/pdf/sc100_golden_parity.js re-checks
// every single one of them against the live reference PDF on every
// run, so a future SC-100 revision that renames or removes a field
// fails loudly here instead of silently mis-filing something.
//
// Plain ESM, zero DOM/Node/Deno/pdf-lib-specific APIs -- the same
// portability rule document_engine.mjs already follows in this same
// directory. fillSc100Form() below takes an already-constructed
// pdf-lib PDFForm object (the result of
// `(await PDFDocument.load(bytes)).getForm()`) rather than importing
// pdf-lib itself, so this file runs unchanged under Node
// (tools/fill_sc100.js, tests/pdf/sc100_golden_parity.js,
// tests/pdf/sc100_fill_and_read_back.js) and would run unchanged
// under Deno (`npm:pdf-lib@1`, release-document/index.ts's own import)
// if this is ever wired into an edge function -- each runtime just
// hands in its own pdf-lib's form object.

export const SC100_DOCUMENT_ID = 'small_claims_info_sheet';

// Real AcroForm field names (dotted XFA-style SOM paths, exactly as
// Adobe LiveCycle Designer wrote them -- this is simply what the real
// field names look like on this form, not something this project
// invented) that this project's small_claims_info_sheet answers can
// actually fill.
export const SC100_FIELD_NAMES = {
  countyCaption: 'SC-100[0].Page1[0].CaptionRight[0].County[0].CourtInfo[0]',
  page2RunningPlaintiff: 'SC-100[0].Page2[0].PxCaption[0].Plaintiff[0]',
  plaintiffName: 'SC-100[0].Page2[0].List1[0].Item1[0].PlaintiffName1[0]',
  defendantName: 'SC-100[0].Page2[0].List2[0].item2[0].DefendantName1[0]',
  claimAmount: 'SC-100[0].Page2[0].List3[0].PlaintiffClaimAmount1[0]',
  basisOfClaim: 'SC-100[0].Page2[0].List3[0].Lia[0].FillField2[0]',
  page3RunningPlaintiff: 'SC-100[0].Page3[0].PxCaption[0].Plaintiff[0]',
  page4RunningPlaintiff: 'SC-100[0].Page4[0].PxCaption[0].Plaintiff[0]',
  signDate: 'SC-100[0].Page4[0].Sign[0].Date1[0]',
  signPlaintiffName: 'SC-100[0].Page4[0].Sign[0].PlaintiffName1[0]',
};

// Which small_claims_info_sheet answer (data/documents.json field id,
// see that document's `fields` array) fills which real SC-100
// field(s). One answer legitimately fills several places when the
// official form itself repeats the same fact -- the plaintiff's name
// prints on the running header of pages 2, 3, and 4 plus the
// signature block, so all five get the one true name the plaintiff
// entered once. That is filling the same fact everywhere the form
// already asks for it again, not inventing new data.
export const SC100_FIELD_MAP = {
  plaintiffName: [
    SC100_FIELD_NAMES.page2RunningPlaintiff,
    SC100_FIELD_NAMES.plaintiffName,
    SC100_FIELD_NAMES.page3RunningPlaintiff,
    SC100_FIELD_NAMES.page4RunningPlaintiff,
    SC100_FIELD_NAMES.signPlaintiffName,
  ],
  defendantName: [SC100_FIELD_NAMES.defendantName],
  // The form prints "The plaintiff claims the defendant owes $____."
  // -- the "$" is already on the page (confirmed by extracting the
  // real PDF's own text), so the value placed in this field must be
  // the bare number, never a second "$". formatMoneyForField() below
  // strips a leading "$" from this project's `money`-typed answer so
  // the filled form doesn't read "owes $$1,850".
  claimAmount: [SC100_FIELD_NAMES.claimAmount],
  basisOfClaim: [SC100_FIELD_NAMES.basisOfClaim],
  // The caption prints "Superior Court of California, County of
  // ____" -- "County" is already on the page, so this field needs the
  // bare county name. formatCountyForField() strips a trailing
  // "County"/"County of" from this project's `county`-typed answer
  // (which is stored inconsistently across this corpus, sometimes
  // with the word "County" and sometimes without) so the filled form
  // doesn't read "County of Sacramento County".
  countyOfFiling: [SC100_FIELD_NAMES.countyCaption],
  dateSigned: [SC100_FIELD_NAMES.signDate],
  // cityState has no corresponding field on SC-100 at all -- its
  // signature block (page 4) asks only for a date and a printed name,
  // never a place signed -- so it is deliberately absent here.
  // SC100_UNUSED_ANSWER_FIELDS below says so explicitly, so this is a
  // documented decision, not silence.
};

export const SC100_UNUSED_ANSWER_FIELDS = {
  cityState: 'SC-100 has no field for where the form was signed -- its signature block (Page 4) asks only for ' +
    'a date and a printed name, not a city/state.',
};

// Every other real field on the form (minus the three action buttons,
// listed separately below, which aren't data fields at all) --
// honestly accounted for and reported, never silently dropped.
// tests/pdf/sc100_golden_parity.js asserts this list plus
// SC100_FIELD_MAP's values plus SC100_ACTION_BUTTONS together equal,
// field for field, the real reference PDF's full AcroForm field list.
const COURT_CLERK_REASON = "The court clerk fills this in when the claim is filed -- it isn't the plaintiff's own " +
  "fact to state, and stamping a value here would risk conflicting with the court's own record.";
const NOT_COLLECTED_REASON = "small_claims_info_sheet's interview doesn't collect this fact -- left blank rather " +
  'than guessing or inferring it.';
const SECOND_PLAINTIFF_REASON = "small_claims_info_sheet's interview collects one plaintiff. SC-100 has room for " +
  'a second plaintiff, left blank rather than duplicating the first plaintiff\'s name or guessing a second one.';
const SERVICE_AGENT_REASON = "This is the defendant's registered agent for service of process (used when the " +
  "defendant is a company or public entity) -- a separate fact small_claims_info_sheet's interview doesn't collect.";
const FILER_JUDGMENT_REASON = 'A checkbox the filer must decide for themselves (whether a legal condition applies, ' +
  'or whether something has already happened) -- Global Rule 15 means this project fills in known facts, and ' +
  'never decides which boxes apply.';
const COURT_PROVIDED_CONTENT_REASON = 'County-specific small-claims-advisor contact information the court itself ' +
  "provides, not a plaintiff-entered fact, and not part of small_claims_info_sheet's own data.";

function reasonList(names, reason) {
  return names.map(field => ({ field, reason }));
}

export const SC100_BLANK_FIELDS = [
  ...reasonList([
    'SC-100[0].Page1[0].CaptionRight[0].CN[0].CaseNumber[0]',
    'SC-100[0].Page1[0].CaptionRight[0].CN[0].CaseName[0]',
    'SC-100[0].Page1[0].Order[0].List1[0].LI1[0].TrialDate1[0]',
    'SC-100[0].Page1[0].Order[0].List1[0].LI1[0].TrialTime1[0]',
    'SC-100[0].Page1[0].Order[0].List1[0].LI1[0].TrialDepartment1[0]',
    'SC-100[0].Page1[0].Order[0].List1[0].LI1[0].TrialDateCourtAdd1[0]',
    'SC-100[0].Page1[0].Order[0].List1[0].LI2[0].TrialDate2[0]',
    'SC-100[0].Page1[0].Order[0].List1[0].LI2[0].TrialTime2[0]',
    'SC-100[0].Page1[0].Order[0].List1[0].LI2[0].TrialDepartment2[0]',
    'SC-100[0].Page1[0].Order[0].List1[0].LI2[0].TrialDateCourtAdd2[0]',
    'SC-100[0].Page1[0].Order[0].List1[0].LI3[0].TrialDate3[0]',
    'SC-100[0].Page1[0].Order[0].List1[0].LI3[0].TrialTIme3[0]',
    'SC-100[0].Page1[0].Order[0].List1[0].LI3[0].TrialDepartment3[0]',
    'SC-100[0].Page1[0].Order[0].List1[0].LI3[0].TrialDateCourtAdd3[0]',
    'SC-100[0].Page1[0].Order[0].List1[0].LI3[0].TrialDateClerkSignDate[0]',
    'SC-100[0].Page1[0].Order[0].List1[0].LI3[0].TrialDateClerkSign[0]',
    'SC-100[0].Page2[0].PxCaption[0].CaseNumber[0]',
    'SC-100[0].Page3[0].PxCaption[0].CaseNumber[0]',
    'SC-100[0].Page4[0].PxCaption[0].CaseNumber[0]',
  ], COURT_CLERK_REASON),
  ...reasonList([
    'SC-100[0].Page2[0].List1[0].Item1[0].PlaintiffPhone1[0]',
    'SC-100[0].Page2[0].List1[0].Item1[0].PlaintiffAddress1[0]',
    'SC-100[0].Page2[0].List1[0].Item1[0].PlaintiffCity1[0]',
    'SC-100[0].Page2[0].List1[0].Item1[0].PlaintiffState1[0]',
    'SC-100[0].Page2[0].List1[0].Item1[0].PlaintiffZip1[0]',
    'SC-100[0].Page2[0].List1[0].Item1[0].PlaintiffMailingAddress1[0]',
    'SC-100[0].Page2[0].List1[0].Item1[0].PlaintiffMailingCity1[0]',
    'SC-100[0].Page2[0].List1[0].Item1[0].PlaintiffMailingState1[0]',
    'SC-100[0].Page2[0].List1[0].Item1[0].PlaintiffMailingZip1[0]',
    'SC-100[0].Page2[0].List1[0].Item1[0].EmailAdd1[0]',
    'SC-100[0].Page2[0].List2[0].item2[0].DefendantPhone1[0]',
    'SC-100[0].Page2[0].List2[0].item2[0].DefendantAddress1[0]',
    'SC-100[0].Page2[0].List2[0].item2[0].DefendantCity1[0]',
    'SC-100[0].Page2[0].List2[0].item2[0].DefendantState1[0]',
    'SC-100[0].Page2[0].List2[0].item2[0].DefendantZip1[0]',
    'SC-100[0].Page2[0].List2[0].item2[0].DefendantMailingAddress1[0]',
    'SC-100[0].Page2[0].List2[0].item2[0].DefendantMailingCity1[0]',
    'SC-100[0].Page2[0].List2[0].item2[0].DefendantMailingState1[0]',
    'SC-100[0].Page2[0].List2[0].item2[0].DefendantMailingZip1[0]',
    'SC-100[0].Page3[0].List3[0].Lib[0].Date1[0]',
    'SC-100[0].Page3[0].List3[0].Lib[0].Date2[0]',
    'SC-100[0].Page3[0].List3[0].Lib[0].Date3[0]',
    'SC-100[0].Page3[0].List3[0].Lic[0].FillField1[0]',
    'SC-100[0].Page3[0].List4[0].Item4[0].FillField2[0]',
    'SC-100[0].Page3[0].List5[0].Lie[0].FillField55[0]',
    'SC-100[0].Page3[0].List6[0].item6[0].ZipCode1[0]',
    'SC-100[0].Page3[0].List8[0].item8[0].Date4[0]',
  ], NOT_COLLECTED_REASON),
  ...reasonList([
    'SC-100[0].Page2[0].List1[0].Item1[0].PlaintiffName2[0]',
    'SC-100[0].Page2[0].List1[0].Item1[0].PlaintiffPhone2[0]',
    'SC-100[0].Page2[0].List1[0].Item1[0].PlaintiffAddress2[0]',
    'SC-100[0].Page2[0].List1[0].Item1[0].PlaintiffCity2[0]',
    'SC-100[0].Page2[0].List1[0].Item1[0].PlaintiffState2[0]',
    'SC-100[0].Page2[0].List1[0].Item1[0].PlaintiffZip2[0]',
    'SC-100[0].Page2[0].List1[0].Item1[0].PlaintiffMailingAddress2[0]',
    'SC-100[0].Page2[0].List1[0].Item1[0].PlaintiffMailingCity2[0]',
    'SC-100[0].Page2[0].List1[0].Item1[0].PlaintiffMailingState2[0]',
    'SC-100[0].Page2[0].List1[0].Item1[0].PlaintiffMailingZip2[0]',
    'SC-100[0].Page2[0].List1[0].Item1[0].EmailAdd2[0]',
    'SC-100[0].Page4[0].Sign[0].Date2[0]',
    'SC-100[0].Page4[0].Sign[0].PlaintiffName2[0]',
  ], SECOND_PLAINTIFF_REASON),
  ...reasonList([
    'SC-100[0].Page2[0].List2[0].item2[0].DefendantName2[0]',
    'SC-100[0].Page2[0].List2[0].item2[0].DefendantJob1[0]',
    'SC-100[0].Page2[0].List2[0].item2[0].DefendantAddress2[0]',
    'SC-100[0].Page2[0].List2[0].item2[0].DefendantCity2[0]',
    'SC-100[0].Page2[0].List2[0].item2[0].DefendantState2[0]',
    'SC-100[0].Page2[0].List2[0].item2[0].DefendantZip2[0]',
  ], SERVICE_AGENT_REASON),
  ...reasonList([
    'SC-100[0].Page2[0].List1[0].Item1[0].Checkbox1[0]',
    'SC-100[0].Page2[0].List1[0].Item1[0].Checkbox2[0]',
    'SC-100[0].Page2[0].List1[0].Item1[0].Checkbox3[0]',
    'SC-100[0].Page2[0].List2[0].item2[0].Checkbox4[0]',
    'SC-100[0].Page2[0].List2[0].item2[0].Checkbox5[0]',
    'SC-100[0].Page3[0].List3[0].Checkbox1[0]',
    'SC-100[0].Page3[0].List4[0].Item4[0].Checkbox50[0]',
    'SC-100[0].Page3[0].List4[0].Item4[0].Checkbox50[1]',
    'SC-100[0].Page3[0].List5[0].Lia[0].Checkbox5cb[0]',
    'SC-100[0].Page3[0].List5[0].Lib[0].Checkbox5cb[0]',
    'SC-100[0].Page3[0].List5[0].Lic[0].Checkbox5cb[0]',
    'SC-100[0].Page3[0].List5[0].Lid[0].Checkbox5cb[0]',
    'SC-100[0].Page3[0].List5[0].Lie[0].Checkbox5cb[0]',
    'SC-100[0].Page3[0].List7[0].item7[0].Checkbox60[0]',
    'SC-100[0].Page3[0].List7[0].item7[0].Checkbox60[1]',
    'SC-100[0].Page3[0].List7[0].item7[0].Checkbox11[0]',
    'SC-100[0].Page3[0].List8[0].item8[0].Checkbox61[0]',
    'SC-100[0].Page3[0].List8[0].item8[0].Checkbox61[1]',
    'SC-100[0].Page3[0].List8[0].item8[0].Checkbox14[0]',
    'SC-100[0].Page4[0].List9[0].Item9[0].Checkbox62[0]',
    'SC-100[0].Page4[0].List9[0].Item9[0].Checkbox62[1]',
  ], FILER_JUDGMENT_REASON),
  // Item 10 ("Is your claim for more than $2,500?") is kept separate
  // from the generic filer-judgment list above because it's tempting
  // to think this project could derive it from claimAmount alone --
  // deliberately not done. Checking either box also certifies "you
  // have not filed, and you understand that you may not file, more
  // than two small claims cases for more than $2,500 in California
  // during this calendar year" (the form's own text, confirmed by
  // extracting it), a fact about the plaintiff's filing history this
  // project has no way to know. Leaving both boxes blank is the
  // correct, non-advisory choice under Global Rule 15, not an
  // oversight.
  ...reasonList([
    'SC-100[0].Page4[0].List10[0].li10[0].Checkbox63[0]',
    'SC-100[0].Page4[0].List10[0].li10[0].Checkbox63[1]',
  ], 'This box also certifies a fact about the plaintiff\'s small-claims filing history this project has no way ' +
    'to verify (Code Civ. Proc. § 116.231\'s two-claims-over-$2,500-per-year limit) -- not safely derivable from ' +
    'claimAmount alone, so left for the filer per Global Rule 15.'),
  ...reasonList([
    'SC-100[0].Page5[0].subRIght[0].NeedHelp[0].FillField1[0]',
    'SC-100[0].Page6[0].subRight[0].NeedHelpSpanish[0].FillField2[0]',
  ], COURT_PROVIDED_CONTENT_REASON),
];

// Not data fields at all -- PDF form "push buttons" wired to the
// form's own embedded JavaScript (Print / Save / Reset). Listed here,
// not silently left off, so the golden-parity test's field-accounting
// has a place for them instead of having to pretend they don't exist.
export const SC100_ACTION_BUTTONS = [
  'SC-100[0].#pageSet[0].MPLast[0].Print[0]',
  'SC-100[0].#pageSet[0].MPLast[0].Save[0]',
  'SC-100[0].#pageSet[0].MPLast[0].Reset[0]',
];

export function formatMoneyForField(value) {
  return String(value || '').trim().replace(/^\$\s*/, '');
}

export function formatCountyForField(value) {
  return String(value || '').trim().replace(/\s+county(\s+of)?\s*$/i, '');
}

const FIELD_FORMATTERS = {
  claimAmount: formatMoneyForField,
  countyOfFiling: formatCountyForField,
};

// Pure data step: this project's small_claims_info_sheet answers ->
// { realSc100FieldName: stringValue }. No pdf-lib involved yet.
export function buildSc100Values(answers) {
  const values = {};
  for (const [answerId, fieldNames] of Object.entries(SC100_FIELD_MAP)) {
    const raw = answers ? answers[answerId] : undefined;
    if (raw === undefined || raw === null || String(raw).trim() === '') continue;
    const format = FIELD_FORMATTERS[answerId] || (v => String(v).trim());
    const formatted = format(raw);
    fieldNames.forEach(name => { values[name] = formatted; });
  }
  return values;
}

// Reports exactly what a given set of answers will and won't fill,
// before any PDF is touched -- the same honesty golden-parity checks
// against the real field list. coveredAnswerFields are
// small_claims_info_sheet field ids this call actually had a non-empty
// value for; missingAnswerFields are mapped ids with no value supplied.
export function describeSc100Coverage(answers) {
  const coveredAnswerFields = [];
  const missingAnswerFields = [];
  for (const answerId of Object.keys(SC100_FIELD_MAP)) {
    const raw = answers ? answers[answerId] : undefined;
    if (raw === undefined || raw === null || String(raw).trim() === '') {
      missingAnswerFields.push(answerId);
    } else {
      coveredAnswerFields.push(answerId);
    }
  }
  return {
    coveredAnswerFields,
    missingAnswerFields,
    unusedAnswerFields: Object.keys(SC100_UNUSED_ANSWER_FIELDS),
    filledSc100Fields: Object.keys(buildSc100Values(answers)),
    blankSc100Fields: SC100_BLANK_FIELDS.map(b => b.field),
  };
}

// Applies buildSc100Values(answers) to an already-loaded pdf-lib
// PDFForm. Takes the form object, not pdf-lib itself or raw PDF
// bytes, so this stays a pure function with no library import (see
// the file header). Throws immediately, by design, if a mapped field
// no longer exists on the given form -- a renamed/removed field on a
// future SC-100 revision should fail a fill loudly, never silently
// skip a field the filer would otherwise expect to see completed.
export function fillSc100Form(form, answers) {
  const values = buildSc100Values(answers);
  const filled = [];
  for (const [fieldName, value] of Object.entries(values)) {
    let field;
    try {
      field = form.getTextField(fieldName);
    } catch (err) {
      throw new Error(`sc100_form: expected SC-100 text field "${fieldName}" was not found on the loaded PDF ` +
        `(form revision drift?): ${err.message}`);
    }
    field.setText(value);
    filled.push(fieldName);
  }
  return filled;
}
