/** Usage after test compilation: node --expose-gc tests/historicalReconciliation.bench.cjs stages.json */
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { verifyHistoricalStage, createVerificationOwner } = require('../build/engine-tests/src/database/historicalReconciliation/verify.js');
const { digestRows } = require('../build/engine-tests/src/database/historicalReconciliation/snapshot.js');

async function measure(entry, directory) {
  const file = path.resolve(directory, entry.file);
  const report = JSON.parse(fs.readFileSync(path.resolve(directory, entry.report), 'utf8'));
  const owner = createVerificationOwner(file, entry.ownerEpoch);
  const events = [];
  global.gc?.();
  const initialRss = process.memoryUsage().rss;
  const start = performance.now();
  const result = await verifyHistoricalStage({ owner, report, expected: entry.expected, checkpoint(phase) {
    events.push({ phase, elapsed: performance.now() - start, rss: process.memoryUsage().rss });
  } });
  const total = performance.now() - start;
  if (result.outcome === 'refused') throw Error(entry.dataset + ' refused at ' + result.reason);
  const segment = (from, to) => {
    const starts = events.filter(e => from.includes(e.phase));
    return events.filter(e => e.phase === to).reduce((ms, e, i) => ms + e.elapsed - starts[i].elapsed, 0);
  };

  // Separate timed digest-only scan and open probes are outside the two-pass verification time.
  const db = new DatabaseSync(file, { readOnly: true });
  let digestOnly, pages, pageSize, largest;
  try {
    db.exec('PRAGMA query_only=ON; BEGIN');
    const began = performance.now();
    const { digest } = digestRows(db, () => {});
    digestOnly = performance.now() - began;
    if (digest !== result.stageDigest) throw Error('Benchmark snapshot changed');
    pages = db.prepare('PRAGMA page_count').get().page_count;
    pageSize = db.prepare('PRAGMA page_size').get().page_size;
    largest = db.prepare('SELECT name, sum(pgsize) bytes FROM dbstat GROUP BY name ORDER BY bytes DESC LIMIT 3').all();
  } finally { db.close(); }
  const openStart = performance.now();
  for (let i = 0; i < 8; i++) {
    const probe = new DatabaseSync(file, { readOnly: true });
    try { probe.prepare('SELECT revision FROM game_revision').get(); } finally { probe.close(); }
  }
  return { dataset: entry.dataset, node: process.version, outcome: result.outcome, stageDigest: result.stageDigest,
    sourceBytes: result.manifestMaterial[5] * 2, counts: result.counts, bootstrap: result.bootstrap, eligibility: result.eligibility,
    total, archiveAndParse: segment(['snapshot', 'reopen'], 'parsed'), semanticModel: segment(['parsed'], 'reconciled'),
    sqlComparisonAndDigest: segment(['reconciled'], 'digested'), digestOnly, openReadClose: (performance.now() - openStart) / 8,
    initialRss, sampledRss: Math.max(initialRss, ...events.map(e => e.rss)), bytes: fs.statSync(file).size,
    wal: fs.existsSync(file + '-wal') ? fs.statSync(file + '-wal').size : 0, pages, pageSize, largest };
}
(async () => {
  const manifest = path.resolve(process.argv[2]);
  for (const entry of JSON.parse(fs.readFileSync(manifest, 'utf8'))) {
    console.log(JSON.stringify(await measure(entry, path.dirname(manifest))));
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
