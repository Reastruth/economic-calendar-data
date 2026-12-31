// Collects first-reported US economic figures from the agencies that publish
// them and saves them to results.json. See README.md.
//
//   node collect.mjs          collect what is due, waiting for a release if close
//   node collect.mjs probe    print the codes and tables each source offers
//
// Needs CENSUS_API_KEY and BEA_API_KEY in the environment. Never print a
// request URL: it contains the key.

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const FILE = 'results.json';
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** Start waiting for a release when it is this close. */
const WAIT_AHEAD = 100 * MINUTE;
/** Keep checking for this long after a release, then leave it to a later run. */
const POLL_FOR = 20 * MINUTE;
/** Look back this far for figures that were missed. */
const LOOK_BACK = 30 * DAY;

const KEYS = { census: process.env.CENSUS_API_KEY?.trim(), bea: process.env.BEA_API_KEY?.trim() };

// ---------------------------------------------------------------------------
// Release calendar. Dates match expo/services/us-official.ts in the app and
// come from the agencies' published schedules. They end in December 2027.
// ---------------------------------------------------------------------------

const GDP_ADVANCE = ['2027-01-28', '2027-04-29', '2027-07-29', '2027-10-28'];
const GDP_SECOND = ['2027-02-25', '2027-05-27', '2027-08-25', '2027-11-24'];
const GDP_THIRD = ['2026-12-23', '2027-03-31', '2027-06-25', '2027-09-30', '2027-12-22'];

// Days the Fed announces a rate decision. The first entry is only used as the
// "previous" for the next. The October 26-27, 2027 meeting has no decision:
// https://www.federalreserve.gov/newsevents/pressreleases/monetary20261112a.htm
const FOMC = ['2026-10-28', '2026-12-09', '2027-01-27', '2027-03-17', '2027-04-28', '2027-06-09',
  '2027-07-28', '2027-09-15', '2027-11-17'];

/** Usual day -> the day it moves to. */
const OIL_HOLIDAYS = {
  '2027-01-20': '2027-01-21', '2027-02-17': '2027-02-18', '2027-06-02': '2027-06-03',
  '2027-07-07': '2027-07-08', '2027-09-08': '2027-09-09', '2027-10-13': '2027-10-14',
};
const GAS_HOLIDAYS = { '2027-11-11': '2027-11-10', '2027-11-25': '2027-11-24' };

/** Every seventh day through 2027, without the holiday weeks. */
function weekly(first, holidays) {
  const dates = [];
  const day = new Date(`${first}T00:00:00Z`);
  while (day.getUTCFullYear() < 2028) {
    const iso = day.toISOString().slice(0, 10);
    if (!holidays[iso]) dates.push(iso);
    day.setUTCDate(day.getUTCDate() + 7);
  }
  return dates;
}

const pct = (v) => `${fixed(v, 1)}%`;
const thousands = (v) => `${fixed(v, 0)}K`;
const thousandsAsM = (v) => `${fixed(v / 1000, 2)}M`;
const millionsAsB = (v) => `${fixed(v / 1000, 1)}B`;

const census = (dataset, category, type, format, min, max) =>
  ({ from: 'census', dataset, category, type, format, min, max });
const gdp = { from: 'bea', table: 'T10101', title: /Real Gross Domestic Product/i, line: /^Gross domestic product$/i, frequency: 'Q', format: pct, min: -40, max: 40 };
const corePce = { from: 'bea', table: 'T20807', title: /Percent Change.*in Price(s| Indexes) for Personal Consumption Expenditures/i, line: /^PCE excluding food and energy\b/i, frequency: 'M', format: pct, min: -3, max: 3 };

const RELEASES = [
  {
    time: '08:30', lag: 1,
    measures: {
      'Retail Sales m/m': census('marts', '44X72', 'MPCSM', pct, -30, 30),
      'Core Retail Sales m/m': census('marts', '44Y72', 'MPCSM', pct, -30, 30),
    },
    dates: ['2026-12-16', '2027-01-15', '2027-02-17', '2027-03-16', '2027-04-16', '2027-05-14', '2027-06-16',
      '2027-07-16', '2027-08-16', '2027-09-16', '2027-10-15', '2027-11-16', '2027-12-15'],
  },
  {
    time: '08:30', lag: 1,
    measures: { 'Durable Goods Orders m/m': census('advm3', 'MDM', 'MPCNO', pct, -40, 40) },
    dates: ['2027-01-27', '2027-02-25', '2027-03-25', '2027-04-27', '2027-05-27', '2027-06-25',
      '2027-07-28', '2027-08-25', '2027-09-27', '2027-10-27', '2027-11-24', '2027-12-22'],
  },
  {
    time: '08:30', lag: 1,
    measures: {
      'Building Permits': census('resconst', 'APERMITS', 'TOTAL', thousandsAsM, 200, 4000),
      'Housing Starts': census('resconst', 'ASTARTS', 'TOTAL', thousandsAsM, 200, 4000),
    },
    dates: ['2027-01-20', '2027-02-18', '2027-03-17', '2027-04-20', '2027-05-18', '2027-06-17',
      '2027-07-20', '2027-08-17', '2027-09-21', '2027-10-19', '2027-11-17', '2027-12-16'],
  },
  {
    time: '10:00', lag: 1,
    measures: { 'New Home Sales': census('ressales', 'ASOLD', 'TOTAL', thousands, 100, 2500) },
    dates: ['2027-01-27', '2027-02-24', '2027-03-23', '2027-04-23', '2027-05-25', '2027-06-24',
      '2027-07-26', '2027-08-24', '2027-09-24', '2027-10-26', '2027-11-24', '2027-12-22'],
  },
  {
    // Trade figures run two months behind.
    time: '08:30', lag: 2,
    measures: { 'Trade Balance': census('ftd', 'BOPGS', 'BAL', millionsAsB, -300_000, 100_000) },
    dates: ['2027-01-07', '2027-02-04', '2027-03-09', '2027-04-06', '2027-05-05', '2027-06-09',
      '2027-07-07', '2027-08-05', '2027-09-08', '2027-10-06', '2027-11-04', '2027-12-07'],
  },
  { time: '08:30', quarterly: true, measures: { 'Advance GDP q/q': gdp }, dates: GDP_ADVANCE },
  { time: '08:30', quarterly: true, measures: { 'Prelim GDP q/q': gdp }, dates: GDP_SECOND },
  { time: '08:30', quarterly: true, measures: { 'Final GDP q/q': gdp }, dates: GDP_THIRD },
  {
    time: '08:30', lag: 1,
    measures: { 'Core PCE Price Index m/m': corePce },
    dates: [...GDP_ADVANCE, ...GDP_SECOND, ...GDP_THIRD],
  },
  { time: '08:30', weekly: true, measures: { 'Unemployment Claims': { from: 'dol' } }, dates: claimsDates() },
  { time: '14:00', meeting: true, measures: { 'Federal Funds Rate': { from: 'fed' } }, dates: FOMC.slice(1) },
  // Energy reports slip to noon the next day in most holiday weeks.
  // https://www.eia.gov/petroleum/supply/weekly/schedule.php
  { time: '10:30', energy: true, measures: { 'Crude Oil Inventories': { from: 'crude' } }, dates: weekly('2026-12-30', OIL_HOLIDAYS) },
  { time: '12:00', energy: true, measures: { 'Crude Oil Inventories': { from: 'crude' } }, dates: Object.values(OIL_HOLIDAYS) },
  // https://ir.eia.gov/ngs/schedule.html
  { time: '10:30', energy: true, measures: { 'Natural Gas Storage': { from: 'gas' } }, dates: weekly('2026-12-31', GAS_HOLIDAYS) },
  { time: '12:00', energy: true, measures: { 'Natural Gas Storage': { from: 'gas' } }, dates: Object.values(GAS_HOLIDAYS) },
];

const ITEMS = RELEASES.flatMap((release) =>
  release.dates.flatMap((date) =>
    Object.entries(release.measures).map(([title, source]) => ({
      id: `us-${date}-${title.toLowerCase().replace(/[^a-z]/g, '')}`,
      title,
      source,
      date,
      at: easternToMs(date, release.time),
      period: release.meeting
        ? date
        : release.energy
        ? weekEnding(date, 5)
        : release.weekly
        ? weekEnding(date, 6)
        : release.quarterly
          ? previousQuarter(date)
          : shiftMonth(date.slice(0, 7), -release.lag),
    })),
  ),
).sort((a, b) => a.at - b.at);

/** Thursdays; Thanksgiving week is Wednesday, Veterans Day week is unknown. */
function claimsDates() {
  const dates = [];
  const day = new Date(Date.UTC(2026, 11, 31));
  while (day.getUTCFullYear() < 2028) {
    const iso = day.toISOString().slice(0, 10);
    if (iso === '2027-11-25') dates.push('2027-11-24');
    else if (iso !== '2027-11-11') dates.push(iso);
    day.setUTCDate(day.getUTCDate() + 7);
  }
  return dates;
}

// ---------------------------------------------------------------------------
// Dates and numbers
// ---------------------------------------------------------------------------

function nthSunday(year, month, n) {
  const first = new Date(Date.UTC(year, month, 1)).getUTCDay();
  return 1 + ((7 - first) % 7) + (n - 1) * 7;
}

function easternToMs(date, time) {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const today = Date.UTC(y, m - 1, d);
  const summer = today >= Date.UTC(y, 2, nthSunday(y, 2, 2)) && today < Date.UTC(y, 10, nthSunday(y, 10, 1));
  return Date.UTC(y, m - 1, d, hh + (summer ? 4 : 5), mm);
}

function shiftMonth(period, by) {
  const [y, m] = period.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
}

function previousQuarter(date) {
  const [y, m] = date.split('-').map(Number);
  const q = Math.ceil(m / 3) - 1;
  return q === 0 ? `${y - 1}Q4` : `${y}Q${q}`;
}

function quarterBefore(period) {
  const [y, q] = period.split('Q').map(Number);
  return q === 1 ? `${y - 1}Q4` : `${y}Q${q - 1}`;
}

/** The last such weekday before a release: 6 (Saturday) for claims, 5 for energy. */
function weekEnding(date, weekday) {
  const day = new Date(`${date}T00:00:00Z`);
  do day.setUTCDate(day.getUTCDate() - 1); while (day.getUTCDay() !== weekday);
  return day.toISOString().slice(0, 10);
}

function fixed(value, digits) {
  const text = value.toFixed(digits);
  return Number(text) === 0 ? (0).toFixed(digits) : text;
}

const toNumber = (text) => {
  const clean = String(text).replace(/,/g, '').trim();
  return /^-?\d*\.?\d+$/.test(clean) ? Number(clean) : NaN;
};

// ---------------------------------------------------------------------------
// Sources. Each returns { actual, previous } or throws saying what is missing.
// ---------------------------------------------------------------------------

function redact(text) {
  let out = String(text);
  for (const key of Object.values(KEYS)) if (key) out = out.split(key).join('[key]');
  return out;
}

async function request(url, tries = 3) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(20_000),
    cache: 'no-store',
    headers: { 'User-Agent': 'economic-calendar-data (github.com/Reastruth/economic-calendar-data)' },
  });
  if (response.status >= 500 && tries > 1) {
    await sleep(2_000);
    return request(url, tries - 1);
  }
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response;
}

async function censusRows(dataset, params) {
  if (!KEYS.census) throw new Error('CENSUS_API_KEY is not set');
  const query = new URLSearchParams({
    get: 'cell_value,time_slot_id,error_data,category_code,seasonally_adj,data_type_code',
    for: 'us:*',
    ...params,
    key: KEYS.census,
  });
  const response = await request(`https://api.census.gov/data/timeseries/eits/${dataset}?${query}`);
  if (response.status === 204) return [];
  const text = await response.text();
  let table;
  try {
    table = JSON.parse(text);
  } catch {
    throw new Error(`Census did not return data: ${text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 160)}`);
  }
  const [head, ...rows] = table;
  return rows.map((row) => Object.fromEntries(head.map((name, i) => [name, row[i]])));
}

/** Recent values by period. */
async function censusValues(item) {
  const { dataset, category, type } = item.source;
  const rows = await censusRows(dataset, { time: `from ${shiftMonth(item.period, -2)}` });
  const values = {};
  for (const row of rows) {
    if (row.category_code !== category || row.data_type_code !== type) continue;
    if (row.seasonally_adj !== 'yes' || row.error_data === 'yes') continue;
    const value = toNumber(row.cell_value);
    if (!Number.isNaN(value)) values[row.time] = value;
  }
  return values;
}

const fromCensus = async (item) => pick(await censusValues(item), item);

const beaInFlight = new Map();

/** Callers wanting the same table at the same moment share one request. */
function beaTable(table, frequency, years) {
  const id = `${table} ${frequency} ${years}`;
  if (!beaInFlight.has(id)) {
    const load = loadBeaTable(table, frequency, years).finally(() => beaInFlight.delete(id));
    beaInFlight.set(id, load);
  }
  return beaInFlight.get(id);
}

async function loadBeaTable(table, frequency, years) {
  if (!KEYS.bea) throw new Error('BEA_API_KEY is not set');
  const query = new URLSearchParams({
    UserID: KEYS.bea, method: 'GetData', DataSetName: 'NIPA', TableName: table,
    Frequency: frequency, Year: years, ResultFormat: 'JSON',
  });
  const body = await (await request(`https://apps.bea.gov/api/data/?${query}`)).json();
  const results = body?.BEAAPI?.Results;
  const error = body?.BEAAPI?.Error ?? results?.Error;
  if (error) throw new Error(`BEA: ${error.APIErrorDescription ?? 'request failed'}`);
  const notes = (results?.Notes ?? []).map((n) => n.NoteText ?? '');
  return { rows: results?.Data ?? [], notes };
}

/** Recent values by period, and the day the table was last updated. */
async function beaValues(item) {
  const { table, title, line, frequency } = item.source;
  const year = Number(item.period.slice(0, 4));
  const { rows, notes } = await beaTable(table, frequency, `${year - 1},${year}`);

  // Make sure this is the table we think it is before trusting its numbers.
  if (!notes.some((n) => title.test(n))) throw new Error(`BEA ${table} has an unexpected title: ${notes[0]?.slice(0, 160)}`);

  const stamp = notes.map((n) => /LastRevised:\s*([A-Za-z]+ \d{1,2}, \d{4})/.exec(n)?.[1]).find(Boolean);
  if (!stamp) throw new Error(`BEA ${table} has no revision date`);
  const revised = new Date(`${stamp} UTC`).toISOString().slice(0, 10);

  const values = {};
  for (const row of rows) {
    if (!line.test(String(row.LineDescription).trim())) continue;
    const value = toNumber(row.DataValue);
    const period = String(row.TimePeriod).replace(/^(\d{4})M(\d{2})$/, '$1-$2');
    if (!Number.isNaN(value)) values[period] = value;
  }
  return { values, revised };
}

async function fromBea(item) {
  const { values, revised } = await beaValues(item);
  // Each quarter's GDP is published three times under the same period, so the
  // table must have been updated on or after this release day.
  if (revised < item.date) throw new Error(`BEA ${item.source.table} was last updated ${revised}`);
  return pick(values, item);
}

const isQuarter = (period) => period.includes('Q');
const periodBefore = (period) => (isQuarter(period) ? quarterBefore(period) : shiftMonth(period, -1));
const newestPeriod = (values) => Object.keys(values).sort().pop();

function inRange(value, { min, max }) {
  if (value < min || value > max) throw new Error(`${value} is outside the expected range`);
  return value;
}

/**
 * Only the newest period counts as "just reported". Once a newer one exists
 * this figure may have been revised, and we would rather show nothing.
 */
function pick(values, item) {
  const newest = newestPeriod(values);
  if (newest !== item.period) throw new Error(`newest period is ${newest ?? 'none'}, waiting for ${item.period}`);
  const { format } = item.source;
  const before = values[periodBefore(item.period)];
  return {
    actual: format(inRange(values[item.period], item.source)),
    previous: before === undefined ? undefined : format(before),
  };
}

/** The figure a coming release will be compared with. */
async function latestFor(item) {
  if (item.source.from === 'fed') return pct2(await fedRate(meetingBefore(item.date)));
  if (['dol', 'crude', 'gas'].includes(item.source.from)) {
    const lastWeek = new Date(Date.parse(`${item.period}T00:00:00Z`) - 7 * DAY).toISOString().slice(0, 10);
    return (await SOURCES[item.source.from]({ ...item, period: lastWeek })).actual;
  }
  const values = item.source.from === 'bea' ? (await beaValues(item)).values : await censusValues(item);
  const newest = newestPeriod(values);
  // Second and third GDP estimates revise a quarter that is already published;
  // everything else is compared with the period before.
  const revises = /^(Prelim|Final) GDP/.test(item.title);
  const expected = revises ? item.period : periodBefore(item.period);
  if (newest !== expected) throw new Error(`newest period is ${newest ?? 'none'}, needs ${expected}`);
  return item.source.format(inRange(values[newest], item.source));
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
  'September', 'October', 'November', 'December'];

async function claimsText(date) {
  const [y, m, d] = date.split('-');
  const urls = [
    'https://www.dol.gov/ui/data.pdf',
    `https://oui.doleta.gov/press/${y}/${m}${d}${y.slice(2)}.pdf`,
  ];
  const problems = [];
  const texts = [];
  for (const url of urls) {
    try {
      const bytes = Buffer.from(await (await request(url)).arrayBuffer());
      if (bytes.subarray(0, 5).toString() !== '%PDF-') throw new Error('not a PDF');
      const text = execFileSync('pdftotext', ['-layout', '-', '-'], { input: bytes, maxBuffer: 20e6 }).toString();
      texts.push(text.replace(/\s+/g, ' ').replace(/[\u2018\u2019]/g, "'"));
    } catch (error) {
      problems.push(`${new URL(url).hostname}: ${error.message}`);
    }
  }
  if (texts.length === 0) throw new Error(problems.join('; '));
  return texts;
}

export function parseClaims(text) {
  const head = /In the week ending ([A-Z][a-z]+) (\d{1,2}), the advance figure for seasonally adjusted initial claims was ([\d,]+)/.exec(text);
  if (!head) return null;
  // Stop at the moving average: continuing claims follow in the same wording.
  const rest = text.slice(head.index, head.index + 700).split(/4-week moving average/i)[0];
  const before =
    /level was revised (?:up|down) by [\d,]+ from [\d,]+ to ([\d,]+)/.exec(rest)?.[1] ??
    /previous week's (?:un)?revised level of ([\d,]+)/.exec(rest)?.[1];
  return {
    month: MONTHS.indexOf(head[1]) + 1,
    day: Number(head[2]),
    actual: toNumber(head[3]),
    previous: before ? toNumber(before) : undefined,
  };
}

async function fromDol(item) {
  const [, month, day] = item.period.split('-').map(Number);
  let seen = 'no claims sentence';
  for (const text of await claimsText(item.date)) {
    const claims = parseClaims(text);
    if (!claims) continue;
    seen = `report is for the week ending ${claims.month}/${claims.day}`;
    if (claims.month !== month || claims.day !== day) continue;
    if (!(claims.actual > 50_000 && claims.actual < 10_000_000)) throw new Error(`${claims.actual} is outside the expected range`);
    return {
      actual: thousands(claims.actual / 1000),
      previous: claims.previous ? thousands(claims.previous / 1000) : undefined,
    };
  }
  throw new Error(`${seen}, waiting for ${month}/${day}`);
}

const pct2 = (v) => `${v.toFixed(2)}%`;
const meetingBefore = (date) => FOMC[FOMC.indexOf(date) - 1];

/** "4-1/4" -> 4.25 */
function fraction(text) {
  const [, whole, top, bottom] = /^(?:(\d+)(?:-|$))?(?:(\d)\/(\d))?$/.exec(text) ?? [];
  return Number(whole ?? 0) + (bottom ? Number(top) / Number(bottom) : 0);
}

/** Upper end of the target range, which is how calendars quote the rate. */
export function parseFedRate(text) {
  const n = String.raw`(\d+-\d\/\d|\d\/\d|\d+)`;
  const range = new RegExp(
    `Committee decided to [^.]{0,60}target range for the federal funds rate [^.]{0,60}?(?:at|to) ${n} to ${n} percent`,
  ).exec(text);
  if (!range) return null;
  const [low, high] = [fraction(range[1]), fraction(range[2])];
  return high > low && high - low <= 0.5 && high < 20 ? high : null;
}

async function fedRate(date) {
  // The statement's address is known in advance; it does not exist until 2 PM.
  const url = `https://www.federalreserve.gov/newsevents/pressreleases/monetary${date.replaceAll('-', '')}a.htm`;
  const text = (await (await request(url)).text())
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&[a-z]*dash;|&#8209;|[\u2010-\u2015]/g, '-')
    .replace(/\s+/g, ' ');
  const rate = parseFedRate(text);
  if (rate === null) throw new Error('no target range found in the Fed statement');
  return rate;
}

const fromFed = async (item) => ({
  actual: pct2(await fedRate(item.date)),
  previous: pct2(await fedRate(meetingBefore(item.date))),
});

/** These files hold only the latest change, so the one before comes from our own record. */
function lastReported(item) {
  const earlier = ITEMS.filter((i) => i.title === item.title && i.date < item.date).pop();
  return earlier && store.results[earlier.id]?.actual;
}

const csvCells = (line) => [...line.matchAll(/"([^"]*)"|([^,]+)/g)].map((m) => (m[1] ?? m[2]).trim());

/** Weekly change in commercial crude stocks, in millions of barrels. */
export function parseCrude(csv) {
  const lines = csv.replace(/^\uFEFF/, '').split(/\r?\n/).map(csvCells);
  const [, month, day, year] = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(lines[0]?.[1] ?? '') ?? [];
  const row = lines.find((cells) => /^Commercial \(Excluding SPR\)/i.test(cells[0] ?? ''));
  if (!year || !row) return null;
  return {
    week: `${year.slice(-2).padStart(4, '20')}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`,
    change: toNumber(row[1]) - toNumber(row[2]),
  };
}

async function fromCrude(item) {
  const csv = await (await request('https://ir.eia.gov/wpsr/table1.csv')).text();
  const report = parseCrude(csv);
  if (!report || Number.isNaN(report.change)) {
    throw new Error(`EIA crude table not understood: ${csv.slice(0, 200).replace(/\s+/g, ' ')}`);
  }
  if (report.week !== item.period) throw new Error(`report is for the week ending ${report.week}, waiting for ${item.period}`);
  return { actual: `${fixed(inRange(report.change, { min: -40, max: 40 }), 1)}M`, previous: lastReported(item) };
}

async function fromGas(item) {
  const text = await (await request('https://ir.eia.gov/ngs/wngsr.json')).text();
  const report = JSON.parse(text.replace(/^\uFEFF/, ''));
  if (report.current_week !== item.period) {
    throw new Error(`report is for the week ending ${report.current_week}, waiting for ${item.period}`);
  }
  const total = report.series.find((s) => s.name === 'total lower 48 states');
  const change = Number(total?.calculated?.net_change ?? NaN);
  if (Number.isNaN(change)) throw new Error('no total in the EIA gas report');
  return { actual: `${fixed(inRange(change, { min: -500, max: 250 }), 0)}B`, previous: lastReported(item) };
}

const SOURCES = { census: fromCensus, bea: fromBea, dol: fromDol, fed: fromFed, crude: fromCrude, gas: fromGas };

// ---------------------------------------------------------------------------
// Collecting
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clock = () => new Date().toISOString().slice(11, 19);

const store = JSON.parse(readFileSync(FILE, 'utf8'));
const lastProblem = {};

/** Try every item once. Returns the ones still missing. */
async function attempt(items) {
  const found = [];
  await Promise.all(items.map(async (item) => {
    try {
      const result = await SOURCES[item.source.from](item);
      // The first figure published is kept; later revisions never replace it.
      store.results[item.id] ??= { ...result, period: item.period, capturedAt: new Date().toISOString() };
      found.push(item);
      console.log(`${clock()} ${item.id}: ${result.actual} (previous ${result.previous ?? 'n/a'})`);
    } catch (error) {
      const message = redact(error.message);
      if (lastProblem[item.id] !== message) console.log(`${clock()} ${item.id}: ${message}`);
      lastProblem[item.id] = message;
    }
  }));
  if (found.length > 0) publish(`Add ${found.map((i) => `${i.title} (${i.date})`).join(', ')}`);
  return items.filter((item) => !store.results[item.id]);
}

/** Refresh `next`: for each indicator's coming release, the latest known figure. */
async function updateNext() {
  const now = Date.now();
  const coming = new Map();
  for (const item of ITEMS) if (item.at > now && !coming.has(item.title)) coming.set(item.title, item);

  // Keep a release that is out but whose own figure has not arrived yet.
  const next = {};
  for (const item of ITEMS) {
    const kept = store.next?.[item.id];
    if (kept && item.at > now - 2 * DAY && !store.results[item.id]) next[item.id] = kept;
  }
  await Promise.all([...coming.values()].map(async (item) => {
    try {
      next[item.id] = await latestFor(item);
    } catch (error) {
      console.log(`${clock()} latest for ${item.id}: ${redact(error.message)}`);
    }
  }));
  const sorted = Object.fromEntries(Object.entries(next).sort(([a], [b]) => a.localeCompare(b)));
  if (JSON.stringify(sorted) === JSON.stringify(store.next ?? {})) return;
  store.next = sorted;
  console.log(`${clock()} next: ${JSON.stringify(sorted)}`);
  publish('Update the latest figures for coming releases');
}

function publish(message) {
  store.updatedAt = new Date().toISOString();
  store.results = Object.fromEntries(Object.entries(store.results).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(FILE, `${JSON.stringify(store, null, 2)}\n`);
  if (!process.env.GITHUB_ACTIONS) return;
  const git = (...args) => execFileSync('git', args, { stdio: 'inherit' });
  git('add', FILE);
  git('commit', '-m', message);
  for (let tries = 1; ; tries += 1) {
    try {
      git('push');
      return;
    } catch (error) {
      if (tries === 3) throw error;
      git('pull', '--rebase');
    }
  }
}

async function collect() {
  const missing = ITEMS.filter((item) => !store.results[item.id]);
  const now = Date.now();

  const overdue = missing.filter((item) => item.at <= now && now - item.at < LOOK_BACK);
  if (overdue.length > 0) await attempt(overdue);
  await updateNext();

  // The next release still worth waiting for, including one just out.
  const next = missing.find((item) => !store.results[item.id] && item.at > now - POLL_FOR);
  if (!next || next.at - now > WAIT_AHEAD) {
    console.log(`Nothing due soon. Next: ${next ? `${next.title}, ${new Date(next.at).toISOString()}` : 'calendar has ended'}`);
    return;
  }

  let waiting = missing.filter((item) => item.at === next.at && !store.results[item.id]);
  console.log(`${clock()} waiting for ${waiting.map((i) => i.title).join(', ')} at ${new Date(next.at).toISOString()}`);
  await sleep(Math.max(0, next.at - Date.now()));
  while (waiting.length > 0 && Date.now() - next.at < POLL_FOR) {
    waiting = await attempt(waiting);
    if (waiting.length > 0) await sleep(Date.now() - next.at < 3 * MINUTE ? 10_000 : 30_000);
  }
  if (waiting.length > 0) console.log(`Still missing: ${waiting.map((i) => i.id).join(', ')}. A later run will retry.`);
  await updateNext();
}

/** Print what each source offers, to confirm the codes used above. */
async function probe() {
  const month = shiftMonth(new Date().toISOString().slice(0, 7), -3);
  const wanted = ITEMS.filter((i) => i.source.from === 'census').map((i) => i.source);
  for (const dataset of [...new Set(wanted.map((s) => s.dataset))]) {
    console.log(`\n== Census ${dataset}, ${month}`);
    try {
      const rows = await censusRows(dataset, { time: month });
      const list = (name) => [...new Set(rows.map((r) => r[name]))].sort().join(' ');
      console.log(`categories: ${list('category_code')}\ntypes: ${list('data_type_code')}`);
      const codes = new Set(wanted.filter((s) => s.dataset === dataset).map((s) => `${s.category}/${s.type}`));
      for (const code of codes) {
        const hits = rows.filter((r) => `${r.category_code}/${r.data_type_code}` === code);
        console.log(`${code}: ${hits.map((r) => `${r.cell_value} (adj ${r.seasonally_adj}, err ${r.error_data})`).join(', ') || 'NOT FOUND'}`);
      }
    } catch (error) {
      console.log(redact(error.message));
    }
  }
  const year = new Date().getUTCFullYear();
  for (const source of [gdp, corePce]) {
    console.log(`\n== BEA ${source.table}`);
    try {
      const { rows, notes } = await beaTable(source.table, source.frequency, `${year}`);
      console.log(notes[0]);
      const hits = rows.filter((r) => source.line.test(String(r.LineDescription).trim()));
      console.log(hits.map((r) => `${r.LineDescription} ${r.TimePeriod}: ${r.DataValue}`).join('\n') || `NOT FOUND in: ${[...new Set(rows.map((r) => r.LineDescription))].join(' | ')}`);
    } catch (error) {
      console.log(redact(error.message));
    }
  }
  console.log('\n== DOL weekly claims');
  try {
    for (const text of await claimsText(new Date().toISOString().slice(0, 10))) console.log(parseClaims(text) ?? text.slice(0, 600));
  } catch (error) {
    console.log(redact(error.message));
  }
}

await (process.argv[2] === 'probe' ? probe() : collect());
