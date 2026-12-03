#!/usr/bin/env node
// html-report.mjs — one self-contained HTML page from a Playwright JSON result, to send to the team
// (Teams / mail / Jira): no server, no zip, screenshots embedded. Works for any app under projects/<app>/.
//
//   node .claude/skills/html-report/scripts/html-report.mjs --app em [--grep PAY-] [--out report.html]
//        [--title "Make Payment"] [--env "test env"] [--images all|key|none] [--in path/to/results.json]
//
// Reads projects/<app>/test-results/results.json (written by the json reporter in each app's playwright.config.ts).
// What it shows, per test: result, time, case annotations (tc, source, jira, data, environment, lock…), steps,
// errors, screenshots attached with evidence() (EVIDENCE=1), before / after screenshot pairs
// (<name>_before_<area> + <name>_after_<area>), and markdown tables such as check-areas.md.
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};
if (args.includes('--help') || args.includes('-h')) {
  console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 11).map(l => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(0);
}

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..', '..');
const app = opt('app', process.env.APP || 'em');
const input = path.resolve(opt('in', path.join(root, 'projects', app, 'test-results', 'results.json')));
if (!fs.existsSync(input)) {
  console.error(`No results at ${input}. Run the tests first (npx playwright test -c projects/${app} …), or pass --in.`);
  process.exit(1);
}
const grep = opt('grep') ? new RegExp(opt('grep')) : null;
const images = opt('images', 'all');
const envLabel = opt('env', process.env.TARGET_ENV || 'test');
const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
const out = path.resolve(opt('out', path.join(root, 'projects', app, 'reports', `${app}-report-${stamp}.html`)));

const data = JSON.parse(fs.readFileSync(input, 'utf8'));
const E = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const stripAnsi = s => String(s ?? '').replace(/\u001b\[[0-9;]*m/g, '');
const fmt = ms => (ms >= 60_000 ? `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s` : `${(ms / 1000).toFixed(1)}s`);

// ---- collect tests ------------------------------------------------------------------------------------------
const tests = [];
(function walk(suites, file) {
  for (const s of suites ?? []) {
    for (const sp of s.specs ?? []) {
      for (const t of sp.tests ?? []) {
        if (/setup|teardown/i.test(t.projectName)) continue;
        const title = sp.title;
        if (grep && !grep.test(title) && !grep.test(s.title)) continue;
        const results = t.results ?? [];
        const last = results[results.length - 1] ?? { status: 'skipped', duration: 0, steps: [], attachments: [], errors: [] };
        const ann = [...(t.annotations ?? []), ...(last.annotations ?? [])];
        const uniqAnn = ann.filter((a, i) => ann.findIndex(b => b.type === a.type && b.description === a.description) === i);
        tests.push({ title, file: sp.file ?? file, line: sp.line, project: t.projectName, status: last.status, expected: t.expectedStatus,
          outcome: t.status, retries: results.length - 1, duration: last.duration ?? 0, steps: last.steps ?? [],
          attachments: last.attachments ?? [], errors: last.errors ?? (last.error ? [last.error] : []), ann: uniqAnn });
      }
    }
    walk(s.suites, s.file ?? file);
  }
})(data.suites);
if (!tests.length) {
  console.error(`No tests in ${input}${grep ? ` matching ${grep}` : ''}.`);
  process.exit(1);
}

const caseId = t => t.ann.find(a => a.type === 'tc')?.description ?? t.title.split(' ')[0];
const variant = t => /\[(.*?)\]/.exec(t.title)?.[1] ?? '';
const nameOf = t => t.title.replace(/^\S+\s+(\[.*?\]\s*)?/, '');
const annOf = (t, type) => t.ann.filter(a => a.type === type).map(a => a.description ?? '');
const passed = t => t.status === 'passed' && t.expected !== 'failed';
const label = t => (t.status === 'passed' ? (t.outcome === 'flaky' ? 'Passed (flaky)' : 'Passed') : t.status === 'skipped' ? 'Skipped' : t.status === 'timedOut' ? 'Timed out' : 'Failed');
const pill = t => `<span class="pill ${t.status === 'passed' ? 'pass' : t.status === 'skipped' ? 'skip' : 'fail'}">${label(t)}</span>`;

// ---- attachments ------------------------------------------------------------------------------------------------
function body(att) {
  if (att.body) return Buffer.from(att.body, 'base64');
  if (att.path && fs.existsSync(att.path)) return fs.readFileSync(att.path);
  return null;
}
const imgTag = (att, buf) => `<img loading="lazy" alt="${E(att.name)}" src="data:${att.contentType};base64,${buf.toString('base64')}">`;

// Markdown table → HTML. A cell may itself contain " | " (e.g. check-areas values); when a row has more cells than
// the header, the extra middle cells are shared out evenly between the middle columns (before / after have the same shape).
function mdTable(md) {
  const lines = md.trim().split('\n').filter(l => l.trim().startsWith('|'));
  if (lines.length < 2) return `<pre>${E(md)}</pre>`;
  // Split on single pipes only: "||" inside a value stays.
  const cells = l => l.trim().slice(1, -1).split(/(?<!\|)\|(?!\|)/).map(c => c.trim());
  const head = cells(lines[0]);
  let h = `<table class="md"><thead><tr>${head.map(c => `<th>${E(c)}</th>`).join('')}</tr></thead><tbody>`;
  for (const line of lines.slice(2)) {
    let row = cells(line);
    if (row.length > head.length && head.length >= 3) {
      const mid = row.slice(1, -1), cols = head.length - 2, per = Math.floor(mid.length / cols);
      row = [row[0], ...Array.from({ length: cols }, (_, i) => mid.slice(i * per, i === cols - 1 ? undefined : (i + 1) * per).join(' | ')), row[row.length - 1]];
    }
    const changed = row.some(c => /\*\*CHANGED\*\*/.test(c));
    h += `<tr class="${changed ? 'chg' : ''}">${row.map(c => `<td>${E(c.replace(/\*\*(.*?)\*\*/g, '$1')).split(' | ').join('<br>')}</td>`).join('')}</tr>`;
  }
  return h + '</tbody></table>';
}

function stepsHtml(steps, depth = 0) {
  if (!steps?.length) return '';
  return `<ol class="steps${depth ? ' sub' : ''}">${steps.map(s => {
    const kids = depth < 2 && s.steps?.length ? `<details><summary>${s.steps.length} sub-steps</summary>${stepsHtml(s.steps, depth + 1)}</details>` : '';
    return `<li class="${s.error ? 'err' : ''}"><span>${E(s.title)}</span><span class="dur">${fmt(s.duration ?? 0)}</span>${kids}</li>`;
  }).join('')}</ol>`;
}

// ---- sections ---------------------------------------------------------------------------------------------------
const ANN_SKIP = new Set(['tc', 'source', 'jira', 'review', 'doc', 'data', 'environment', 'skip', 'fixme', 'fail', 'slow']);
let imageBytes = 0;
const sections = tests.map((t, i) => {
  const shots = [], pairs = new Map(), files = [];
  for (const att of t.attachments) {
    if (/^(trace|video)$/.test(att.name) || att.contentType?.startsWith('video') || att.contentType === 'application/zip') continue;
    const buf = body(att);
    if (!buf) continue;
    if (att.contentType?.startsWith('image/')) {
      if (images === 'none') continue;
      const m = /^(.*)_(before|after)_(.+)$/i.exec(att.name);
      if (m) {
        if (images !== 'all') continue;
        const p = pairs.get(m[3]) ?? {};
        p[m[2].toLowerCase()] = att; p[`${m[2].toLowerCase()}Buf`] = buf;
        pairs.set(m[3], p);
      } else shots.push([att, buf]);
      imageBytes += buf.length;
    } else if (/markdown|\.md$/.test(att.contentType + att.name)) files.push(`<h4>${E(att.name)}</h4>${mdTable(buf.toString('utf8'))}`);
    else if (/^text\/|json/.test(att.contentType ?? '')) files.push(`<details><summary>${E(att.name)}</summary><pre>${E(buf.toString('utf8').slice(0, 20_000))}</pre></details>`);
  }
  const list = (items, cls = '') => (items.length ? `<ul class="${cls}">${items.map(x => `<li>${E(x)}</li>`).join('')}</ul>` : '<p class="mute">None</p>');
  const other = t.ann.filter(a => !ANN_SKIP.has(a.type)).map(a => `${a.type}: ${a.description ?? ''}`);
  const errors = t.errors.map(e => `<pre class="error">${E(stripAnsi(e.message ?? e.value ?? JSON.stringify(e)).slice(0, 4000))}</pre>`).join('');
  const shotHtml = shots.map(([a, b]) => `<figure>${imgTag(a, b)}<figcaption>${E(a.name)}</figcaption></figure>`).join('');
  const pairHtml = [...pairs].filter(([, p]) => p.before && p.after).map(([k, p]) =>
    `<details><summary>${E(k)}</summary><div class="pair"><figure>${imgTag(p.before, p.beforeBuf)}<figcaption>Before</figcaption></figure><figure>${imgTag(p.after, p.afterBuf)}<figcaption>After</figcaption></figure></div></details>`).join('');
  const meta = [fmt(t.duration), t.retries ? `${t.retries} retr${t.retries > 1 ? 'ies' : 'y'}` : '', annOf(t, 'source').join(', ') && `source ${annOf(t, 'source').join(', ')}`,
    annOf(t, 'jira').join(', ') && `Jira ${annOf(t, 'jira').join(', ')}`, `${t.file}:${t.line}`].filter(Boolean).join(' · ');
  return `<section id="t${i}"><h2>${E(caseId(t))}${variant(t) ? ` <span class="var">[${E(variant(t))}]</span>` : ''}</h2>
<p class="name">${E(nameOf(t))}</p><p class="meta">${pill(t)} ${E(meta)}</p>
${errors ? `<h3>Error</h3>${errors}` : ''}
<div class="grid"><div><h3>Test data</h3>${list(annOf(t, 'data'))}</div><div><h3>Environment notes</h3>${list([...annOf(t, 'environment'), ...other], 'note')}</div></div>
<h3>Steps</h3>${stepsHtml(t.steps) || '<p class="mute">No steps recorded</p>'}
${shotHtml ? `<h3>Screens</h3><div class="shots">${shotHtml}</div>` : ''}
${files.join('')}
${pairHtml ? `<h3>Before / after screens</h3>${pairHtml}` : ''}</section>`;
});

// ---- summary ----------------------------------------------------------------------------------------------------
const nPass = tests.filter(passed).length, nSkip = tests.filter(t => t.status === 'skipped').length, nFail = tests.length - nPass - nSkip;
const cases = [...new Set(tests.map(caseId))];
const rows = tests.map((t, i) => `<tr><td class="case"><a href="#t${i}">${E(caseId(t))}</a></td><td>${E(variant(t))}</td><td>${E(nameOf(t))}</td>
<td>${E(annOf(t, 'source').join(', '))}</td><td>${pill(t)}</td><td class="num">${fmt(t.duration)}</td></tr>`).join('');
const started = data.stats?.startTime ? new Date(data.stats.startTime) : new Date();
const title = opt('title', `${app.toUpperCase()} automation report`);
const notes = opt('notes');

const doc = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${E(title)}</title><style>
:root{--bg:#f7f7f5;--card:#fff;--ink:#1d1d1b;--mute:#6b6b66;--line:#e4e3de;--pass:#1f7a4d;--passbg:#e5f4e4;--fail:#b3261e;--failbg:#fbebeb;--skip:#6b6b66;--skipbg:#ecebe6;--chg:#fff7e0;--accent:#8a6d1f}
@media (prefers-color-scheme:dark){:root{--bg:#161615;--card:#1f1f1d;--ink:#ecebe6;--mute:#a3a29c;--line:#34332f;--passbg:#163524;--failbg:#3d1a18;--skipbg:#2a2a27;--chg:#3a3119;--pass:#6fd39b;--fail:#f08a80;--accent:#d8b45c}}
*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;background:var(--bg);color:var(--ink)}
main{max-width:1180px;margin:0 auto;padding:32px 20px 64px}h1{font-size:26px;margin:0 0 4px}h2{font-size:20px;margin:0}h3{font-size:13px;text-transform:uppercase;letter-spacing:.04em;color:var(--mute);margin:22px 0 8px}h4{font-size:14px;margin:22px 0 8px}
a{color:inherit}.sub,.mute,.meta{color:var(--mute)}.sub{margin:0 0 24px}.name{margin:2px 0 6px}.meta{margin:0;font-size:13.5px}.var{color:var(--mute);font-weight:500}
section,.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:20px 22px;margin:0 0 20px}
table{width:100%;border-collapse:collapse;font-size:13.5px}th,td{text-align:left;padding:7px 10px;border-bottom:1px solid var(--line);vertical-align:top}th{color:var(--mute);font-weight:600}td.num,td.case{font-variant-numeric:tabular-nums;white-space:nowrap}
.pill{display:inline-block;padding:1px 10px;border-radius:999px;font-size:12.5px;font-weight:600;white-space:nowrap}.pass{background:var(--passbg);color:var(--pass)}.fail{background:var(--failbg);color:var(--fail)}.skip{background:var(--skipbg);color:var(--skip)}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:20px}@media(max-width:800px){.grid{grid-template-columns:1fr}}
ul{margin:0;padding-left:18px}.note li{color:var(--accent)}.steps{margin:0;padding-left:22px}.steps li{padding:3px 0;border-bottom:1px dashed var(--line)}.steps.sub{font-size:13px}.steps li.err>span:first-child{color:var(--fail);font-weight:600}.dur{float:right;color:var(--mute);font-variant-numeric:tabular-nums}
pre{white-space:pre-wrap;word-break:break-word;font-size:12.5px;background:var(--bg);border:1px solid var(--line);border-radius:6px;padding:10px;margin:6px 0}pre.error{border-color:var(--fail);color:var(--fail)}
.shots{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:14px}figure{margin:0}figure img{width:100%;border:1px solid var(--line);border-radius:6px;display:block;cursor:zoom-in}figcaption{font-size:12.5px;color:var(--mute);margin-top:4px}
table.md td{font-size:12.5px;word-break:break-word}table.md td:first-child{font-weight:600;white-space:nowrap}table.md td:last-child{white-space:nowrap}table.md tr.chg td{background:var(--chg)}
details{border:1px solid var(--line);border-radius:8px;margin:6px 0;padding:6px 12px}summary{cursor:pointer;font-weight:600}.steps details{border:0;padding:0 0 0 4px;margin:2px 0}.steps summary{font-weight:400;color:var(--mute);font-size:12.5px}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:10px 0 4px}
.kpi{display:flex;gap:32px;flex-wrap:wrap}.kpi b{display:block;font-size:24px}.kpi span{color:var(--mute);font-size:13px}
#zoom{position:fixed;inset:0;background:rgba(0,0,0,.85);display:none;align-items:center;justify-content:center;cursor:zoom-out;z-index:9}#zoom img{max-width:96vw;max-height:96vh}
</style></head><body><main>
<h1>${E(title)}</h1>
<p class="sub">Run ${E(started.toISOString().slice(0, 16).replace('T', ' '))} UTC · environment <b>${E(envLabel)}</b> · Playwright ${E(data.config?.version ?? '')}</p>
<div class="card"><div class="kpi"><div><b>${nPass}/${tests.length}</b><span>tests passed</span></div>${nFail ? `<div><b style="color:var(--fail)">${nFail}</b><span>failed</span></div>` : ''}${nSkip ? `<div><b>${nSkip}</b><span>skipped</span></div>` : ''}<div><b>${cases.length}</b><span>test cases</span></div><div><b>${fmt(data.stats?.duration ?? 0)}</b><span>total run time</span></div></div>
${notes ? `<h3>Notes</h3><p style="margin:0">${E(notes)}</p>` : ''}
<h3>Results</h3><table><thead><tr><th>Case</th><th>Variant</th><th>Test</th><th>Source</th><th>Result</th><th>Time</th></tr></thead><tbody>${rows}</tbody></table></div>
${sections.join('\n')}
</main><div id="zoom"><img alt=""></div><script>
const z=document.getElementById('zoom');document.addEventListener('click',e=>{if(e.target.matches('figure img')){z.firstChild.src=e.target.src;z.style.display='flex'}else if(e.target.closest('#zoom'))z.style.display='none'});
</script></body></html>`;

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, doc);
console.log(`${out}\n${tests.length} tests (${nPass} passed, ${nFail} failed, ${nSkip} skipped) · ${(doc.length / 1e6).toFixed(1)} MB${imageBytes ? ` · ${(imageBytes / 1e6).toFixed(1)} MB of screenshots` : ''}`);
