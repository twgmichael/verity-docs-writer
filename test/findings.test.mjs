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

test('a report that a feature\'s source evidence is missing is dropped, as a warning or an error', () => {
  const warning = { severity: 'WARNING', missing_item: 'Source evidence for Tasks: bin/todo', should_appear_in: 'Home.md', manifest_source: 'about.json', manifest_path: 'features[name=Tasks].evidence' };
  assert.deepEqual(judge(warning), { keep: false, why: 'source evidence is not page content' });
  assert.equal(judge({ ...warning, severity: 'ERROR' }).keep, false);
  const { report, dropped } = reviewReport({ errors: 0, warnings: 2, findings: [warning, { severity: 'WARNING', missing_item: 'A real warning', manifest_source: 'perl.json', manifest_path: 'components[0]' }] });
  assert.equal(report.warnings, 1);
  assert.equal(dropped.length, 1);
  assert.equal(report.dropped_findings[0].dropped_because, 'source evidence is not page content');
});

test('other findings about about.json, and evidence in other manifests, are kept', () => {
  assert.equal(judge({ severity: 'WARNING', missing_item: 'A feature', manifest_source: 'about.json', manifest_path: 'features[name=Tasks].name' }).keep, true);
  assert.equal(judge({ severity: 'WARNING', missing_item: 'x', manifest_source: 'perl.json', manifest_path: 'components[0].evidence' }).keep, true);
});

test('a report that an unconfirmed README claim is missing is dropped, as a warning or an error', () => {
  for (const severity of ['ERROR', 'WARNING']) {
    const f = { severity, missing_item: 'Unconfirmed README claim: social-sharing buttons', should_appear_in: 'Home.md', manifest_source: 'about.json', manifest_path: 'unconfirmed[1]' };
    assert.deepEqual(judge(f), { keep: false, why: 'unconfirmed README claims are not page content' });
  }
  // The word alone, in another manifest, is not enough.
  assert.equal(judge({ severity: 'WARNING', missing_item: 'unconfirmed route', manifest_source: 'routes.json', manifest_path: 'routes[0]' }).keep, true);
});

test('a report that a zero tenant count is missing is dropped, in a completeness or accuracy finding', () => {
  const completeness = { severity: 'ERROR', missing_item: 'Tenant table count: 0 is not on the page.', should_appear_in: 'Home.md', manifest_source: 'schema.json; routes.json', manifest_path: 'tenant_table_count; tenant_route_count' };
  assert.equal(judge(completeness).keep, false);
  const accuracy = { severity: 'WARNING', page: 'Home.md', what_doc_says: 'does not state the tenant table count', what_manifest_says: 'The scan records 21 central tables and 0 tenant tables.', manifest_file: 'schema.json', manifest_path: 'tenant_table_count' };
  assert.equal(judge(accuracy).why, 'a zero count for a part the project does not have');
});

test('a tenant count above zero, or another path alongside it, is still reported', () => {
  const real = { severity: 'ERROR', missing_item: 'The page omits the 12 tenant tables.', should_appear_in: 'Home.md', manifest_source: 'schema.json', manifest_path: 'tenant_table_count' };
  assert.equal(judge(real).keep, true);
  const mixed = { severity: 'ERROR', missing_item: 'Tenant routes: 0, and the users table is missing.', should_appear_in: 'Routes.md', manifest_source: 'routes.json', manifest_path: 'tenant_route_count; routes[3]' };
  assert.equal(judge(mixed).keep, true);
});
