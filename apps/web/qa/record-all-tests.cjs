/* LOCAL developer command: node apps/web/qa/record-all-tests.cjs [--no-browser]
 * Runs all API/web/mobile Node unit suites, isolated PostgreSQL suites (skip when
 * TEST_DATABASE_URL is absent), and the existing mocked Chromium regressions.
 * Other standalone qa/*.cjs scripts are NOT claimed as executed.
 * Optional publishing requires both TEST_REPORT_URL and a separate TEST_REPORT_KEY.
 */
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { execFileSync, spawn } = require('node:child_process');
const { Recorder, runNodeSuite, publishingFromEnv } = require('./test-run-core.cjs');
const root = path.resolve(__dirname, '../../..');
const web = path.join(root, 'apps/web');
const reporter = path.join(__dirname, 'test-run-reporter.cjs');
const git = (...args) => { try { return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };
// Children never receive reporting credentials or live provider/database configuration.
function childEnv(source) {
  const env = { ...source, LISTING_AI_API_KEY: '', SEARCH_AI_API_KEY: '', DATABASE_URL: '', DEMO_API_KEY: '', TEST_REPORT_KEY: '', TEST_REPORT_URL: '' };
  for (const key of Object.keys(env)) if (/^(?:OPENAI|ANTHROPIC|SWISH|STRIPE|AI_|BANKID_)/.test(key)) delete env[key];
  return env;
}
async function main() {
  if (process.argv.slice(2).some(a => a !== '--no-browser')) throw new Error('Only --no-browser is supported. No arbitrary commands or server paths.');
  const contracts = await import('@demo/contracts');
  const out = process.env.TEST_REPORT_OUT || path.join(os.tmpdir(), 'dominique-test-runs', 'latest.json');
  const dirty = git('status', '--porcelain');
  const recorder = new Recorder(contracts, { out, gitCommit: git('rev-parse', 'HEAD'), dirty: dirty === null ? null : Boolean(dirty), publish: publishingFromEnv(process.env) });
  const env = childEnv(process.env);
  let child = null, interrupted = false;
  const onChild = c => { child = c; };
  const stop = () => { interrupted = true; child?.kill('SIGTERM'); };
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  const files = dir => fs.readdirSync(path.join(root, dir)).filter(n => n.endsWith('.test.ts')).sort().map(n => path.join(root, dir, n));
  recorder.start();
  try {
    const suites = [
      { id: 'api-unit', level: 'unit', dir: 'apps/api/test/unit', tsx: false },
      { id: 'web-unit', level: 'unit', dir: 'apps/web/test', tsx: true },
      { id: 'mobile-unit', level: 'unit', dir: 'apps/mobile/test', tsx: true },
      { id: 'isolated-postgres', level: 'integration', dir: 'apps/api/test/integration', tsx: false },
    ];
    for (const s of suites) {
      if (interrupted) break;
      await runNodeSuite(recorder, { ...s, cwd: path.join(root, s.dir.split('/').slice(0, 2).join('/')), command: process.execPath, args: [...(s.tsx ? ['--import', 'tsx'] : []), '--test', '--test-concurrency=1', `--test-reporter=${reporter}`, ...files(s.dir)] }, env, { onChild });
    }
    const browserSuite = { id: 'mocked-browser', level: 'browser' };
    if (interrupted || process.argv.includes('--no-browser')) {
      recorder.event(browserSuite, { type: 'case', state: 'not_run', name: 'browser-disabled', file: 'browser' }, { check: 'browser' });
    } else {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'test-run-browser-'));
      const qaFile = path.join(tmp, 'result.json');
      const buildSuite = { id: 'browser-build', level: 'build' };
      const buildEvent = { type: 'case', file: 'build', name: 'production-build' };
      recorder.event(buildSuite, { ...buildEvent, state: 'running' }, { check: 'build' }); recorder.snapshot();
      const execute = (command, args, extra = {}) => new Promise(resolve => {
        const p = spawn(command, args, { cwd: web, env: { ...env, ...extra }, stdio: 'inherit' }); onChild(p);
        p.once('error', () => resolve(false)); p.once('close', code => { onChild(null); resolve(code === 0); });
      });
      try {
        const built = await execute('npm', ['run', 'build']);
        recorder.event(buildSuite, { ...buildEvent, state: built ? 'passed' : 'failed' }, { check: 'build' });
        // A distinct running browser marker makes long browser setup visible without pretending cases passed.
        const marker = { type: 'case', file: 'browser', name: 'browser-process' };
        recorder.event(browserSuite, { ...marker, state: 'running' }, { check: 'browser' }); recorder.snapshot();
        const ok = built && !interrupted && await execute(process.execPath, [path.join(__dirname, 'user-regressions.cjs')], { QA_REPORT_OUT: qaFile, QA_PORT: process.env.QA_PORT || '4540', QA_API_PORT: process.env.QA_API_PORT || '4541' });
        let qa; try { qa = JSON.parse(fs.readFileSync(qaFile, 'utf8')); } catch {}
        for (const c of qa?.cases || []) recorder.event(browserSuite, { type: 'case', state: c.status, file: 'browser', name: c.name }, { check: /date|booking|approval|calendar/.test(c.name) ? 'booking' : /search|category/.test(c.name) ? 'catalogue' : 'browser', viewport: c.viewport });
        recorder.event(browserSuite, { ...marker, state: ok && qa && !qa.fatal ? 'passed' : built ? 'failed' : 'not_run' }, { check: 'browser' });
      } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    }
    if (interrupted) recorder.event({ id: 'runner', level: 'unit' }, { type: 'case', state: 'not_run', name: 'interrupted', file: 'reporting' }, { check: 'reporting' });
  } catch {
    recorder.event({ id: 'runner', level: 'unit' }, { type: 'case', state: 'failed', name: 'runner-failure', file: 'reporting' }, { check: 'reporting' });
    console.error('Test runner failed. Inspect private local output.');
  } finally {
    const { result, publishFailed } = await recorder.finish();
    process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop);
    console.log(`Local report: ${out}\n${result.cases.length} actual reported checks; outcome ${result.status}.`);
    process.exitCode = result.status === 'passed' && !publishFailed ? 0 : 1;
  }
}
if (require.main === module) main().catch(() => { console.error('Test runner setup failed. Verify local dependencies and report configuration.'); process.exitCode = 1; });
module.exports = { main, childEnv };
