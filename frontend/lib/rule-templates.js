// Ready-made custom rules: one sentence with one to three blanks each. Picking a card and filling its blanks gives a
// rule in the compiler's format (lib/rule-compiler.js); the builder then shows the same read-back, example payments
// and circuit as for any other rule. Pure data and functions, no DOM, so it is tested on its own.

const WEEKDAYS = [0, 1, 2, 3, 4];
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
export const DAY_PRESETS = Object.freeze({
  weekdays: { label: 'Monday to Friday', days: WEEKDAYS },
  everyday: { label: 'every day', days: EVERY_DAY },
  weekends: { label: 'Saturday and Sunday', days: [5, 6] },
});

/// Blank kinds: 'money' (USDT0, up to 2 decimals), 'count' (whole number), 'time' (HH:MM), 'days' (a DAY_PRESETS key).
/// `parts` is the sentence: strings and { blank: key }.
export const TEMPLATES = Object.freeze([
  {
    id: 'helper-allowance',
    icon: '🤖',
    title: 'AI helper allowance',
    blurb: 'Keep your AI helper on a small budget.',
    limits: 'your AI helper',
    blanks: { each: { kind: 'money', value: '5', label: 'Most per payment' }, day: { kind: 'money', value: '10', label: 'Daily total' } },
    parts: ['My AI helper can pay at most ', { blank: 'each' }, ' USDT0 at a time, and only while today’s total stays within ', { blank: 'day' }, ' USDT0.'],
    build: (v) => ({
      appliesTo: ['agent'],
      allOf: [
        { fact: 'amount', max: v.each },
        { fact: 'spent_day', max: v.day },
      ],
    }),
  },
  {
    id: 'weekly-budget',
    icon: '📅',
    title: 'Weekly budget',
    blurb: 'A cap on everything that leaves in any 7 days.',
    limits: 'you and your AI helper',
    blanks: { week: { kind: 'money', value: '200', label: 'Most in any 7 days' } },
    parts: ['No more than ', { blank: 'week' }, ' USDT0 can leave in any 7 days.'],
    build: (v) => ({ appliesTo: ['owner', 'agent'], allOf: [{ fact: 'spent_7d', max: v.week }] }),
  },
  {
    id: 'cushion',
    icon: '🏦',
    title: 'Safety cushion',
    blurb: 'Never let the balance drop below a floor. Withdrawals count too.',
    limits: 'you and your AI helper',
    blanks: { keep: { kind: 'money', value: '100', label: 'Always keep' } },
    parts: ['Always keep at least ', { blank: 'keep' }, ' USDT0 in my CircuitWill.'],
    build: (v) => ({ appliesTo: ['owner', 'agent'], allOf: [{ fact: 'balance_after', min: v.keep }] }),
  },
  {
    id: 'helper-hours',
    icon: '🕘',
    title: 'Working hours only',
    blurb: 'Your AI helper can only pay during the hours you choose.',
    limits: 'your AI helper',
    blanks: {
      days: { kind: 'days', value: 'weekdays', label: 'Days' },
      from: { kind: 'time', value: '09:00', label: 'From' },
      to: { kind: 'time', value: '17:00', label: 'Until' },
    },
    parts: ['My AI helper can pay only on ', { blank: 'days' }, ', from ', { blank: 'from' }, ' until ', { blank: 'to' }, ' (my time).'],
    build: (v) => ({
      appliesTo: ['agent'],
      allOf: [{ fact: 'time', windows: [{ days: [...(DAY_PRESETS[v.days]?.days ?? WEEKDAYS)], from: v.from, to: v.to === '00:00' ? '24:00' : v.to }] }],
    }),
  },
  {
    id: 'paid-before',
    icon: '🤝',
    title: 'Only people I’ve paid before',
    blurb: 'Your AI helper can’t send money to someone new.',
    limits: 'your AI helper',
    blanks: {},
    parts: ['My AI helper can pay only people this CircuitWill has paid before.'],
    build: () => ({ appliesTo: ['agent'], allOf: [{ fact: 'payee_paid_before', is: true }] }),
  },
  {
    id: 'go-quiet',
    icon: '🕊️',
    title: 'If I go quiet',
    blurb: 'Your beneficiary can take a monthly amount if you stop checking in.',
    limits: 'your beneficiary',
    needsBeneficiary: true,
    blanks: { days: { kind: 'count', value: '180', label: 'Days without a check-in' }, month: { kind: 'money', value: '500', label: 'Most per month' } },
    parts: ['If I don’t check in for ', { blank: 'days' }, ' days, my beneficiary can take up to ', { blank: 'month' }, ' USDT0 a month.'],
    build: (v) => ({
      appliesTo: ['beneficiary'],
      allOf: [
        { fact: 'checkin_age_hours', min: Number(v.days) * 24 },
        { fact: 'spent_month', max: v.month },
      ],
    }),
  },
]);

export const templateById = (id) => TEMPLATES.find((t) => t.id === id) ?? null;

/// The default blank values of a template.
export const defaultValues = (t) => Object.fromEntries(Object.entries(t.blanks).map(([k, b]) => [k, b.value]));

/// Checks one blank's value; returns an error message in plain words, or null.
export function blankError(blank, value) {
  const v = String(value ?? '').trim();
  if (!v) return `${blank.label}: fill this in`;
  if (blank.kind === 'money' && !/^\d+(\.\d{1,2})?$/.test(v)) return `${blank.label}: write an amount like 10 or 10.50`;
  if (blank.kind === 'count' && !/^\d+$/.test(v)) return `${blank.label}: write a whole number`;
  if (blank.kind === 'count' && Number(v) < 1) return `${blank.label}: at least 1`;
  if (blank.kind === 'time' && !/^([01]\d|2[0-3]):(00|15|30|45)$/.test(v)) return `${blank.label}: pick a time on the quarter hour`;
  if (blank.kind === 'days' && !DAY_PRESETS[v]) return `${blank.label}: pick the days`;
  return null;
}

/// The rule for `template` with `values` in time zone `tz` (minutes east of UTC), or `{ error }` for the first bad blank.
export function buildFromTemplate(template, values, tz = 0) {
  const v = { ...defaultValues(template), ...values };
  for (const [k, b] of Object.entries(template.blanks)) {
    const err = blankError(b, v[k]);
    if (err) return { error: err };
    v[k] = String(v[k]).trim();
  }
  if (template.blanks.from && template.blanks.to && v.from === v.to) return { error: 'From and Until must be different times' };
  const { appliesTo, allOf } = template.build(v);
  return { rule: { v: 1, tz, appliesTo, anyOf: [{ allOf }] } };
}

/// The browser's UTC offset in minutes, rounded to the 15-minute steps the circuit supports.
export function localTz(date = new Date()) {
  return Math.round(-date.getTimezoneOffset() / 15) * 15;
}
