// Checks what the test prompts report, so a finding that is not a finding does
// not start a fix round. An ERROR needs two values that differ: what the page
// says and what the data says. Counts come from the findings, not from the
// totals the model wrote.

// A finding that takes itself back.
const WITHDRAWN = /\b(?:withdrawn|withdraw(?:s|ing)? (?:this|the) finding|retract(?:ed|s)?|no issue|no error|not an error|no change (?:is )?(?:needed|required)|false positive|disregard this|placeholder removed)\b/i;

const norm = (value) => String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const text = (value) => typeof value === 'string' && value.trim() !== '';

// The file a feature was confirmed in, kept in about.json. It is not meant to appear
// on a page, so a report that it is missing is not a finding.
const isEvidence = (f) => /about\.json/.test(f?.manifest_source ?? f?.manifest_file ?? '')
  && /\.evidence\b/.test(f?.manifest_path ?? '');

const source = (f) => String(f?.manifest_source ?? f?.manifest_file ?? '');
const everyText = (f) => [f?.missing_item, f?.detail, f?.what_doc_says, f?.what_manifest_says, f?.section].filter(text).join(' ');

// README claims the scan could not confirm, kept in about.json. The writer is told to leave
// them out of the pages, so a report that they are missing is not a finding.
const isUnconfirmed = (f) => /about\.json/.test(source(f))
  && /\bunconfirmed\b/i.test(`${f?.manifest_path ?? ''} ${everyText(f)}`);

// A count of zero for a part the project does not have. Every path named must be a count
// (a field ending _count), and the finding must say the count is zero.
const isZeroCount = (f) => {
  const paths = String(f?.manifest_path ?? '').split(/[;,]/).map((p) => p.trim()).filter(Boolean);
  return paths.length > 0
    && paths.every((p) => /^[a-z]+(_[a-z]+)*_count$/.test(p))
    && /\b(0|zero)\b/i.test(everyText(f));
};

// { keep: true } or { keep: false, why }.
export function judge(finding) {
  if (isEvidence(finding)) return { keep: false, why: 'source evidence is not page content' };
  if (isUnconfirmed(finding)) return { keep: false, why: 'unconfirmed README claims are not page content' };
  if (isZeroCount(finding)) return { keep: false, why: 'a zero count for a part the project does not have' };
  if (finding?.severity !== 'ERROR') return { keep: true };
  const words = [finding.what_doc_says, finding.what_manifest_says, finding.missing_item, finding.detail, finding.section]
    .filter(text).join(' ');
  if (WITHDRAWN.test(words)) return { keep: false, why: 'takes itself back' };
  const accuracy = 'what_doc_says' in finding || 'what_manifest_says' in finding;
  if (accuracy) {
    if (!text(finding.what_doc_says) || !text(finding.what_manifest_says)) return { keep: false, why: 'gives only one of the two values' };
    if (norm(finding.what_doc_says) === norm(finding.what_manifest_says)) return { keep: false, why: 'the two values are the same' };
  } else if (!text(finding.missing_item) && !text(finding.detail)) {
    return { keep: false, why: 'says nothing about what is wrong' };
  }
  return { keep: true };
}

// A report without the findings that fail, with its counts redone. Dropped
// findings stay in the report, under dropped_findings.
export function reviewReport(report) {
  if (!Array.isArray(report?.findings)) return { report, dropped: [] };
  const kept = [];
  const dropped = [];
  for (const finding of report.findings) {
    const verdict = judge(finding);
    if (verdict.keep) kept.push(finding);
    else dropped.push({ ...finding, dropped_because: verdict.why });
  }
  const count = (severity) => kept.filter((f) => f.severity === severity).length;
  return {
    report: { ...report, errors: count('ERROR'), warnings: count('WARNING'), findings: kept, ...(dropped.length ? { dropped_findings: dropped } : {}) },
    dropped,
  };
}
