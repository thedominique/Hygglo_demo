/* Developer-shell recorder: `npm run test:regression:record -w @demo/web`.
 * Runs the focused unit tests, then the real mocked-API Chromium QA (builds the app first),
 * and writes public/test-results/regression.json from ACTUAL outcomes. Never invoked by the web app.
 * Env as qa/user-regressions.cjs (PLAYWRIGHT_MODULE, CHROME_PATH, QA_PORT, QA_API_PORT, QA_WIDTHS).
 * Defaults to ports 4540/4541 so it does not collide with other QA runs.
 */
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const web = path.resolve(__dirname, '..'), root = path.resolve(web, '../..');
const out = process.env.REGRESSION_REPORT_OUT || path.join(web, 'public/test-results/regression.json');
const widths = (process.env.QA_WIDTHS || '390,1280').split(',').map(Number);
const git = (...a) => { try { return execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim(); } catch { return null; } };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'regression-'));
const qaFile = path.join(tmp, 'qa.json');
const sh = (cmd, args, env = {}, capture = false) => spawnSync(cmd, args, { cwd: web, env: { ...process.env, ...env }, encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit', maxBuffer: 1 << 26 });

const unitRun = sh('npx', ['tsx', '--test', '--test-reporter', './qa/report-reporter.cjs', 'test/user-regressions.test.ts'], {}, true);
const unitCases = (unitRun.stdout || '').split('\n').filter(l => l.startsWith('{')).flatMap(l => { try { const c = JSON.parse(l); return [{ name: c.name, viewport: null, status: c.status, error: c.error }]; } catch { return []; } });
const unitNote = unitCases.length ? null : 'Unit run produced no case results (did not execute or crashed).';

const qaRun = sh('npm', ['run', 'qa:regression'], { QA_REPORT_OUT: qaFile, QA_PORT: process.env.QA_PORT || '4540', QA_API_PORT: process.env.QA_API_PORT || '4541' });
let qa = null;
try { qa = JSON.parse(fs.readFileSync(qaFile, 'utf8')); } catch {}
const qaCases = (qa && Array.isArray(qa.cases)) ? qa.cases : [];
const qaNote = !qa ? 'QA run wrote no results (build or browser launch failed).' : (qa.fatal ? 'QA run aborted: ' + qa.fatal : null);

const dirty = git('status', '--porcelain', '--', '.', ':!apps/web/public/test-results') ;
const report = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  source: { commit: git('rev-parse', 'HEAD'), dirty: dirty === null ? null : dirty.length > 0 },
  environment: {
    description: 'Local developer machine: production build, mocked API fixtures, headless Chromium. Not a live-service, CI or deployed-site verification.',
    node: process.version, browser: 'Chromium (headless)', viewports: widths,
  },
  suites: [
    { id: 'unit', title: 'Focused unit regressions', description: 'Fast tests of application logic with no browser or server: date-range selection, saved search defaults and approval indicators. Each case calls the real helper functions and asserts the result.', cases: unitCases, note: unitNote },
    { id: 'browser', title: 'Browser regressions against production build (mocked APIs)', description: 'Builds the production app, serves it next to a local fixture API and drives it in headless Chromium at phone and desktop widths. Every browser request is mocked; any unmocked request, external host or payment/booking mutation is blocked and counted as a failure.', cases: qaCases, note: qaNote },
  ],
};
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
fs.rmSync(tmp, { recursive: true, force: true });
const all = report.suites.flatMap(s => s.cases), n = s => all.filter(c => c.status === s).length;
console.log(`Recorded ${path.relative(root, out)}: ${n('passed')} passed, ${n('failed')} failed, ${n('not_run')} not run of ${all.length}.`);
process.exitCode = unitRun.status === 0 && qaRun.status === 0 && all.length && !n('failed') ? 0 : 1;
