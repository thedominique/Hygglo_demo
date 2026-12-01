// Actual node:test events for the LOCAL developer runner. Never loaded by the web server.
const fs = require('node:fs');
const sourceLines = new Map();
function suiteContainer(data) {
  if (!data.file || !data.line) return false;
  try {
    if (!sourceLines.has(data.file)) sourceLines.set(data.file, fs.readFileSync(data.file, 'utf8').split('\n'));
    return /\b(?:describe|suite)\s*\(/.test(sourceLines.get(data.file)[data.line - 1] || '');
  } catch { return false; }
}
module.exports = async function* (source) {
  for await (const e of source) {
    const d = e.data;
    if (!['test:enqueue', 'test:dequeue', 'test:start', 'test:pass', 'test:fail'].includes(e.type)) continue;
    // Private developer diagnostics only; the recorder never includes stderr in snapshots.
    if (e.type === 'test:fail') process.stderr.write(`Failed local test: ${d.name}\n${d.details?.error?.stack || 'Inspect the source assertion.'}\n`);
    // File harness enqueue/dequeue has no matching pass event on success.
    if ((d.name?.endsWith('.test.ts') || d.name?.endsWith('.test.cjs')) && e.type !== 'test:fail') continue;
    if (d.details?.type === 'suite' || suiteContainer(d)) {
      // A skipped outer suite may not enqueue its children. Record its real non-execution.
      if ((e.type === 'test:pass' && d.skip) || (e.type === 'test:fail' && d.details?.error?.failureType === 'hookFailed'))
        yield JSON.stringify({ type: 'case', state: d.skip ? 'not_run' : 'failed', file: d.file, name: d.name, line: d.line, column: d.column, durationMs: d.details?.duration_ms ?? null }) + '\n';
      continue;
    }
    yield JSON.stringify({ type: 'case', state: e.type === 'test:enqueue' ? 'queued' : ['test:dequeue', 'test:start'].includes(e.type) ? 'running' : d.skip || d.todo ? 'not_run' : e.type === 'test:pass' ? 'passed' : 'failed', file: d.file, name: d.name, line: d.line, column: d.column, durationMs: d.details?.duration_ms ?? null }) + '\n';
  }
};
