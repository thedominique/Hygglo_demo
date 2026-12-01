// Local-only runner building bounded, fixture-only snapshots. No launch capability is exposed over HTTP.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const hash = text => createHash('sha256').update(text).digest('hex').slice(0, 12);
function checkForSource(file) {
  const n = path.basename(file || '').replace(/[-_]/g, '').toLowerCase();
  for (const [pattern, key] of [
    [/testrun|regressionreport/, 'reporting'], [/swish/, 'swish'], [/booking(?:qr)?payment|qrcheckout|paymentchallenge|paymentqrcache|phonepayment/, 'payment'],
    [/availability/, 'availability'], [/booking|rentalrequest|checkout|userregression/, 'booking'],
    [/provenance|disclaimer/, 'provenance'], [/listingai/, 'ai'], [/gallery|photo/, 'photos'],
    [/removal/, 'removal'], [/createlisting|listing/, 'listing'], [/profilelocation/, 'profile'],
    [/currency/, 'currency'], [/recommend/, 'recommendation'], [/localdemand|demand/, 'demand'],
    [/searchassistant|aisearch/, 'search'], [/catalogue/, 'catalogue'], [/wallet|pricing|fee/, 'wallet'],
    [/manualtest/, 'checklist'], [/tour|navigation|tooltip|infotip/, 'navigation'], [/proxy|client/, 'proxy'],
    [/account|auth|marketplace/, 'account'], [/^db\./, 'database'],
  ]) if (pattern.test(n)) return key;
  return 'other';
}
const stopped = 'Test process stopped before reporting a result.';
class Recorder {
  constructor(contracts, options) {
    this.contracts = contracts; this.options = options; this.cases = new Map(); this.ordinals = new Map(); this.seq = -1;
    this.publishFailed = false; this.queue = Promise.resolve(); this.closed = false; this.owners = new Map();
    this.run = { id: randomUUID(), seq: 0, status: 'running', gitCommit: options.gitCommit ?? null, dirty: options.dirty ?? null, environment: 'local', startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), finishedAt: null, cases: [] };
  }
  event(suite, event, override = {}) {
    if (event.type !== 'case') return;
    const check = override.check || checkForSource(event.file);
    const id = `${check}_${hash(`${suite.id}:${event.file}:${event.line}:${event.column}:${event.name}:${override.viewport || ''}`)}`;
    let c = this.cases.get(id);
    if (!c) {
      if (this.cases.size >= this.contracts.TEST_RUN_MAX_CASES) throw new Error('Too many test cases; refusing truncated report.');
      const ordinal = (this.ordinals.get(check) || 0) + 1; this.ordinals.set(check, ordinal);
      const feature = this.contracts.TEST_CHECKS[check].feature;
      c = { id, feature, featureLabel: this.contracts.TEST_FEATURES[feature], level: suite.level, name: this.contracts.publicTestCaseName(check, ordinal), status: 'queued', durationMs: null, error: null, ...(override.viewport ? { viewport: override.viewport } : {}) };
      this.cases.set(id, c); this.owners.set(id, suite.id);
    }
    if (['passed', 'failed', 'not_run'].includes(c.status)) return;
    c.status = event.state;
    if (Number.isFinite(event.durationMs)) c.durationMs = Math.min(86400000, Math.max(0, event.durationMs));
    c.error = c.status === 'failed' ? 'Test failed. Inspect the private local output.' : c.status === 'not_run' ? stopped : null;
  }
  snapshot() {
    this.run.seq = ++this.seq; this.run.updatedAt = new Date().toISOString();
    this.run.cases = [...this.cases.values()].map(c => ({ ...c }));
    if (this.closed) this.run.finishedAt = this.run.updatedAt;
    const snapshot = this.contracts.testRunSnapshotSchema.parse(this.run);
    const body = JSON.stringify(snapshot);
    if (Buffer.byteLength(body) > this.contracts.TEST_RUN_MAX_BYTES) throw new Error('Report byte limit exceeded.');
    // Atomic local writes happen even when publishing is unavailable. Keep the secret out of this JSON.
    fs.mkdirSync(path.dirname(this.options.out), { recursive: true });
    fs.writeFileSync(this.options.out + '.tmp', body + '\n', { mode: 0o600 }); fs.renameSync(this.options.out + '.tmp', this.options.out);
    if (this.options.publish && !this.publishFailed) {
      // One in flight + one coalesced latest snapshot: slow networking cannot grow a queue.
      this.pendingBody = body;
      if (!this.sending) {
        this.sending = true;
        this.queue = (async () => {
          while (this.pendingBody && !this.publishFailed) {
            const outgoing = this.pendingBody; this.pendingBody = null;
            // Public polling can briefly occupy the API's single reporting connection.
            // Retry the SAME body (including seq0) at most twice; never skip an unaccepted start.
            for (let attempt = 0; attempt < 3; attempt++) {
              let retryable = true, diagnostic = 'network error';
              try {
                const response = await (this.options.fetch || fetch)(this.options.publish.url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Test-Report-Key': this.options.publish.key }, body: outgoing, signal: AbortSignal.timeout(5000), redirect: 'error' });
                diagnostic = Number.isInteger(response.status) ? `HTTP ${response.status}` : 'HTTP rejection';
                retryable = [408, 429, 502, 503, 504].includes(response.status);
                await response.body?.cancel();
                if (!response.ok) throw new Error('Publish rejected');
                break;
              } catch {
                if (retryable && attempt < 2) {
                  await new Promise(resolve => setTimeout(resolve, this.options.retryDelayMs ?? (attempt + 1) * 1000));
                  continue;
                }
                this.publishFailed = true;
                (this.options.warn || console.error)(`Test report publishing failed (${diagnostic}; ${attempt + 1} attempt(s)). Local JSON is retained; no further automatic retry.`);
                break;
              }
            }
          }
          this.sending = false;
        })();
      }
    }
    return snapshot;
  }
  start() { this.snapshot(); this.timer = setInterval(() => this.snapshot(), this.options.intervalMs || 1000); }
  async finish() {
    if (this.finished) return this.finished;
    clearInterval(this.timer); this.closed = true;
    for (const c of this.cases.values()) if (['queued', 'running'].includes(c.status)) { c.status = 'not_run'; c.error = stopped; }
    const all = [...this.cases.values()];
    this.run.status = all.some(c => c.status === 'failed') ? 'failed' : !all.length || all.some(c => c.status === 'not_run') ? 'interrupted' : 'passed';
    const result = this.snapshot();
    this.finished = this.queue.then(() => ({ result, publishFailed: this.publishFailed }));
    return this.finished;
  }
}
function runNodeSuite(recorder, suite, env, { onChild = () => {} } = {}) {
  return new Promise(resolve => {
    let seen = 0, settled = false, invalid = false;
    const childEnv = { ...env }; delete childEnv.NODE_TEST_CONTEXT;
    const child = spawn(suite.command, suite.args, { cwd: suite.cwd, env: childEnv, stdio: ['ignore', 'pipe', 'inherit'] });
    onChild(child);
    const timeout = setTimeout(() => { invalid = true; child.kill('SIGTERM'); }, suite.timeoutMs || 600000);
    const lines = readline.createInterface({ input: child.stdout });
    lines.on('line', line => {
      let event; try { event = JSON.parse(line); } catch { return; }
      if (event.type !== 'case') return;
      try {
        if (recorder.cases.size >= recorder.contracts.TEST_RUN_MAX_CASES - 2) throw new Error('Report limit');
        seen++; recorder.event(suite, event);
      } catch { invalid = true; child.kill('SIGTERM'); }
    });
    const complete = code => {
      if (settled) return; settled = true; clearTimeout(timeout); lines.close(); onChild(null);
      const suiteCases = [...recorder.cases.values()].filter(c => recorder.owners.get(c.id) === suite.id);
      for (const c of suiteCases) if (['queued', 'running'].includes(c.status)) { c.status = 'not_run'; c.error = stopped; }
      if ((code !== 0 || invalid) && !suiteCases.some(c => c.status === 'failed'))
        recorder.event(suite, { type: 'case', state: 'failed', file: suite.id, name: 'process-failure' }, { check: 'reporting' });
      if (!seen) recorder.event(suite, { type: 'case', state: code === 0 ? 'not_run' : 'failed', file: suite.id, name: 'missing-results' }, { check: 'reporting' });
      resolve(code === 0 && !invalid);
    };
    child.once('error', () => complete(1)); child.once('close', code => complete(code));
  });
}
function publishingFromEnv(env) {
  if (!env.TEST_REPORT_URL && !env.TEST_REPORT_KEY) return null;
  if (!env.TEST_REPORT_URL || !env.TEST_REPORT_KEY || env.TEST_REPORT_KEY.length < 32) throw new Error('Set both TEST_REPORT_URL and a separate 32+ character TEST_REPORT_KEY.');
  const url = new URL(env.TEST_REPORT_URL);
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/v1/test-runs' || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))) throw new Error('TEST_REPORT_URL must be an HTTPS /v1/test-runs endpoint without credentials or query. HTTP is allowed only on loopback.');
  return { url: url.href, key: env.TEST_REPORT_KEY };
}
module.exports = { Recorder, runNodeSuite, publishingFromEnv, checkForSource };
