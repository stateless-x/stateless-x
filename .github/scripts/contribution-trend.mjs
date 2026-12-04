// Builds an SVG of a user's GitHub contributions over a rolling 12 months.
// A rolling window never resets on January 1, so the chart looks the same
// any day of the year. Usage: node contribution-trend.mjs <login> <out.svg>
// Needs GITHUB_TOKEN in the environment. No dependencies (Node 20+).

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const [login, outPath] = process.argv.slice(2);
const token = process.env.GITHUB_TOKEN;
if (!login || !outPath || !token) {
  console.error("usage: GITHUB_TOKEN=... node contribution-trend.mjs <login> <out.svg>");
  process.exit(1);
}

const DAY = 86_400_000;
const QUERY = `query($login: String!, $from: DateTime!, $to: DateTime!) {
  user(login: $login) {
    contributionsCollection(from: $from, to: $to) {
      contributionCalendar { weeks { contributionDays { date contributionCount } } }
    }
  }
}`;

// The API allows at most one year per query, so fetch three chunks of 364
// whole UTC days each (about 36 months). Chunks never overlap, and each one
// keeps only the days inside its own range, so the merge order can't matter.
async function fetchDays() {
  const days = new Map();
  const todayStart = new Date(new Date().toISOString().slice(0, 10)).getTime();
  for (let k = 0; k < 3; k++) {
    const lastDay = todayStart - k * 364 * DAY;
    const firstDay = lastDay - 363 * DAY;
    const res = await fetch("https://api.github.com/graphql", {
      method: "POST",
      headers: { Authorization: `bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        query: QUERY,
        variables: { login, from: new Date(firstDay).toISOString(), to: new Date(lastDay + DAY - 1).toISOString() },
      }),
    });
    const json = await res.json();
    if (!res.ok || json.errors) {
      throw new Error(`GraphQL request failed (${res.status}): ${JSON.stringify(json.errors ?? json)}`);
    }
    const [first, last] = [iso(firstDay), iso(lastDay)];
    for (const week of json.data.user.contributionsCollection.contributionCalendar.weeks) {
      for (const d of week.contributionDays) {
        if (d.date >= first && d.date <= last) days.set(d.date, d.contributionCount);
      }
    }
  }
  return days;
}

const iso = (t) => new Date(t).toISOString().slice(0, 10);
const fmt = (n) => n.toLocaleString("en-US");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function summarize(days, now = Date.now()) {
  const sumRange = (fromDaysAgo, toDaysAgo) => {
    let total = 0;
    let active = 0;
    for (let i = toDaysAgo; i <= fromDaysAgo; i++) {
      const c = days.get(iso(now - i * DAY)) ?? 0;
      total += c;
      if (c > 0) active++;
    }
    return { total, active };
  };
  const last = sumRange(364, 0);
  const prev = sumRange(729, 365);

  // Twelve calendar months ending with the current (partial) month.
  const today = new Date(now);
  const months = [];
  for (let m = 11; m >= 0; m--) {
    const y = today.getUTCFullYear();
    const start = new Date(Date.UTC(y, today.getUTCMonth() - m, 1));
    const key = start.toISOString().slice(0, 7);
    let total = 0;
    for (const [date, c] of days) if (date.startsWith(key)) total += c;
    months.push({ label: MONTHS[start.getUTCMonth()], year: start.getUTCFullYear(), total, current: m === 0 });
  }
  return { last, prev, months, updated: iso(now) };
}

function renderSvg({ last, prev, months, updated }) {
  const W = 840, H = 250, padX = 32;
  const chartTop = 112, chartBottom = 190, gap = 14;
  const barW = (W - padX * 2 - gap * 11) / 12;
  const max = Math.max(1, ...months.map((m) => m.total));
  const peak = months.reduce((a, b) => (b.total > a.total ? b : a));

  // Growth reads as good news; a drop does not, so show the busiest month instead.
  const growth = prev.total > 0 ? Math.round(((last.total - prev.total) / prev.total) * 100) : null;
  const highlight = growth !== null && growth > 0
    ? `▲ ${fmt(growth)}% vs the 12 months before`
    : `Busiest month: ${peak.label} ${peak.year} (${fmt(peak.total)})`;

  const bars = months.map((m, i) => {
    const x = padX + i * (barW + gap);
    const h = Math.max(2, ((chartBottom - chartTop) * m.total) / max);
    const y = chartBottom - h;
    const cls = m.current ? "bar now" : "bar";
    const yearTick = i === 0 || m.label === "Jan" ? `<text class="tick yr" x="${x + barW / 2}" y="${chartBottom + 30}">${m.year}</text>` : "";
    const value = m === peak ? `<text class="val" x="${x + barW / 2}" y="${y - 6}">${fmt(m.total)}</text>` : "";
    return `<rect class="${cls}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="4"><title>${m.label} ${m.year}: ${fmt(m.total)}${m.current ? " (so far)" : ""}</title></rect>
    ${value}<text class="tick" x="${x + barW / 2}" y="${chartBottom + 16}">${m.label}${m.current ? "*" : ""}</text>${yearTick}`;
  }).join("\n    ");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${fmt(last.total)} GitHub contributions in the last 12 months">
  <style>
    :root { --bg: #ffffff; --fg: #1f2328; --muted: #656d76; --accent: #d97706; --line: #d0d7de; }
    @media (prefers-color-scheme: dark) { :root { --bg: #0d1117; --fg: #e6edf3; --muted: #8b949e; --accent: #f59e0b; --line: #30363d; } }
    text { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; fill: var(--fg); }
    .bg { fill: var(--bg); stroke: var(--line); }
    .label { font-size: 12px; letter-spacing: .08em; fill: var(--muted); font-weight: 600; }
    .big { font-size: 40px; font-weight: 700; }
    .pill { font-size: 14px; fill: var(--accent); font-weight: 600; }
    .side { font-size: 13px; fill: var(--muted); text-anchor: end; }
    .side b, .sidev { font-weight: 700; fill: var(--fg); }
    .bar { fill: var(--accent); }
    .bar.now { opacity: .45; }
    .tick { font-size: 11px; fill: var(--muted); text-anchor: middle; }
    .yr { font-size: 10px; }
    .val { font-size: 11px; font-weight: 700; fill: var(--accent); text-anchor: middle; }
    .foot { font-size: 10px; fill: var(--muted); text-anchor: end; }
  </style>
  <rect class="bg" x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="10"/>
  <text class="label" x="${padX}" y="34">CONTRIBUTIONS · LAST 12 MONTHS</text>
  <text class="big" x="${padX}" y="76">${fmt(last.total)}</text>
  <text class="pill" x="${padX}" y="98">${highlight}</text>
  <text class="side" x="${W - padX}" y="52">Active days <tspan class="sidev">${last.active} / 365</tspan></text>
  <text class="side" x="${W - padX}" y="74">Busiest month <tspan class="sidev">${peak.label} ${peak.year}</tspan></text>
    ${bars}
  <text class="foot" x="${W - padX}" y="${H - 8}">* month in progress · updated ${updated}</text>
</svg>
`;
}

const days = await fetchDays();
const summary = summarize(days);
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, renderSvg(summary));
console.log(`last 12 months: ${summary.last.total}, previous: ${summary.prev.total}, wrote ${outPath}`);
