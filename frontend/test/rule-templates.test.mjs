import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TEMPLATES, buildFromTemplate, defaultValues, blankError, templateById, localTz } from '../lib/rule-templates.js';
import { compileRule, evaluateRule } from '../lib/rule-compiler.js';
import { describeRule, boundaryExamples } from '../lib/rule-english.js';

test('every card builds a rule that compiles, reads back, and whose circuit agrees with every example', () => {
  for (const t of TEMPLATES) {
    for (const tz of [0, 60, -300]) {
      const { rule, error } = buildFromTemplate(t, {}, tz);
      assert.equal(error, undefined, `${t.id}: ${error}`);
      const c = compileRule(rule);
      assert.ok(c.gateCount > 0 && c.gateCount <= 1000, `${t.id}: ${c.gateCount} gates`);
      assert.ok(describeRule(rule).sentence.length > 10, t.id);
      const ex = boundaryExamples(c.rule, c);
      assert.ok(ex.length >= 2, `${t.id}: examples`);
      assert.ok(ex.every((x) => x.agrees), `${t.id}: circuit disagrees with an example`);
      assert.ok(ex.some((x) => x.expected) && ex.some((x) => !x.expected), `${t.id}: needs an allowed and a blocked example`);
    }
  }
});

test('cards limit the people their text names', () => {
  const who = Object.fromEntries(TEMPLATES.map((t) => [t.id, buildFromTemplate(t, {}).rule.appliesTo]));
  assert.deepEqual(who['helper-allowance'], ['agent']);
  assert.deepEqual(who['helper-hours'], ['agent']);
  assert.deepEqual(who['paid-before'], ['agent']);
  assert.deepEqual(who['weekly-budget'], ['owner', 'agent']);
  assert.deepEqual(who['cushion'], ['owner', 'agent']);
  assert.deepEqual(who['go-quiet'], ['beneficiary']);
});

test('filled-in values reach the rule', () => {
  const r = buildFromTemplate(templateById('helper-allowance'), { each: '2.5', day: '7' }).rule;
  assert.deepEqual(r.anyOf[0].allOf, [{ fact: 'amount', max: '2.5' }, { fact: 'spent_day', max: '7' }]);
  const q = buildFromTemplate(templateById('go-quiet'), { days: '30', month: '100' }).rule;
  assert.deepEqual(q.anyOf[0].allOf[0], { fact: 'checkin_age_hours', min: 720 });
  const h = buildFromTemplate(templateById('helper-hours'), { days: 'weekends', from: '10:00', to: '00:00' }, 60).rule;
  assert.deepEqual(h.anyOf[0].allOf[0].windows, [{ days: [5, 6], from: '10:00', to: '24:00' }]);
  assert.equal(h.tz, 60);
});

test('the weekly budget blocks the payment that would pass the limit', () => {
  const { rule } = buildFromTemplate(templateById('weekly-budget'), { week: '200' });
  const c = compileRule(rule);
  const ex = boundaryExamples(c.rule, c);
  const over = ex.find((x) => !x.expected && /7 days|week/i.test(x.label));
  assert.ok(over, 'an over-the-limit example');
  assert.equal(evaluateRule(c.rule, over.facts), false);
});

test('bad blanks give a plain message and no rule', () => {
  assert.match(buildFromTemplate(templateById('weekly-budget'), { week: 'abc' }).error, /amount like 10/);
  assert.match(buildFromTemplate(templateById('weekly-budget'), { week: '1.234' }).error, /amount like 10/);
  assert.match(buildFromTemplate(templateById('cushion'), { keep: '' }).error, /fill this in/);
  assert.match(buildFromTemplate(templateById('go-quiet'), { days: '0' }).error, /at least 1/);
  assert.match(buildFromTemplate(templateById('helper-hours'), { from: '09:10' }).error, /quarter hour/);
  assert.match(buildFromTemplate(templateById('helper-hours'), { from: '09:00', to: '09:00' }).error, /different/);
  assert.equal(blankError({ kind: 'money', label: 'x' }, '10.50'), null);
});

test('defaults and time zone helper', () => {
  assert.deepEqual(defaultValues(templateById('helper-hours')), { days: 'weekdays', from: '09:00', to: '17:00' });
  assert.equal(localTz({ getTimezoneOffset: () => -60 }), 60);
  assert.equal(localTz({ getTimezoneOffset: () => 300 }), -300);
  assert.equal(localTz({ getTimezoneOffset: () => -345 }), 345);
});
