// node:test custom reporter: prints one JSON line per executed leaf test. Used by qa/record-regression.cjs.
module.exports = async function* (source) {
  for await (const e of source) {
    if (e.type === 'test:pass' || e.type === 'test:fail') {
      if (e.data.details?.type === 'suite') continue;
      yield JSON.stringify({ name: e.data.name, status: e.type === 'test:pass' ? 'passed' : 'failed', error: e.type === 'test:fail' ? String(e.data.details?.error?.message || 'failed') : null }) + '\n';
    }
  }
};
