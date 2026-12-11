import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judge, reviewReport } from '../tools/findings.mjs';

const accuracy = (doc, data, extra = {}) => ({ severity: 'ERROR', page: 'A.md', what_doc_says: doc, what_manifest_says: data, ...extra });

test('keeps an error whose two values differ', () => {
  assert.equal(judge(accuracy('29 routes need sign-in', '28 routes need sign-in')).keep, true);
});

test('drops an error that takes itself back', () => {
  for (const data of ['The counts match. This finding is withdrawn.', 'No issue here.', 'This is not an error.', 'False positive.']) {
    assert.equal(judge(accuracy('45 routes', data)).keep, false, data);
  }
  assert.equal(judge({ severity: 'ERROR', page: 'A.md', check: 'links', detail: 'Correction: no issue here.' }).keep, false);
  assert.equal(judge({ severity: 'ERROR', page: 'A.md', check: 'structure', detail: 'Placeholder removed, see below.' }).keep, false);
});

test('drops an error with one value or two equal ones', () => {
  assert.equal(judge(accuracy('45 routes', '')).keep, false);
  assert.equal(judge(accuracy('', '45 routes')).keep, false);
  assert.equal(judge(accuracy('45 routes.', '45  Routes')).keep, false);
});

test('leaves warnings, and errors of other shapes, alone', () => {
  assert.equal(judge(accuracy('same', 'same', { severity: 'WARNING' })).keep, true);
  assert.equal(judge({ severity: 'ERROR', missing_item: 'Table orders', should_appear_in: 'Data.md' }).keep, true);
  assert.equal(judge({ severity: 'ERROR', page: 'A.md', check: 'links', detail: '[[Missing]] is not a page' }).keep, true);
  assert.equal(judge({ severity: 'ERROR' }).keep, false);
});

test('counts the findings that remain, not what the model wrote', () => {
  const { report, dropped } = reviewReport({
    errors: 3, warnings: 0,
    findings: [accuracy('a', 'b'), accuracy('x', 'No issue.'), accuracy('c', 'c'), { severity: 'WARNING', page: 'A.md' }],
  });
  assert.equal(report.errors, 1);
  assert.equal(report.warnings, 1);
  assert.equal(dropped.length, 2);
  assert.equal(report.dropped_findings.length, 2);
  assert.equal(reviewReport({ errors: 2 }).report.errors, 2);
});
