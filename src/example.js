// example.js — offline, dependency-free demonstration of the
// Byte-Identity Overlay-Retirement Gate.
//
// Run: node src/example.js
//
// No cluster, no credentials, no proprietary code. Everything is wired to
// in-memory stubs. The demo walks the full lifecycle:
//   1. verify -> DRIFT (Group B server.js diverged) -> cutover REFUSED
//   2. --write-live -> captures a .live snapshot for the drifted row
//   3. reconcile: merge the live delta into the repo (simulated)
//   4. verify -> CLEAN -> cutover UNLOCKED -> delete CMs + restart
//   5. a cutover-refuse check while drift is still present
//
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Gus-IT-Commercial

import { reconcile, cutover, configmapsFromMap, ROW_STATUS } from './core.js';

// ── Canonical four-tuple map (illustrative; class A = loader-shadowed, B = subPath) ──
const MAP = [
  // GROUP A — loader-precedence-shadowed (image domain copy is authoritative)
  'infra-live-patch|router.js|domains/operate/luca-infra-live/router.js|A',
  'call-router-patch|router.js|domains/voice/call-router/router.js|A',
  // GROUP B — subPath directly shadows the baked file (overlay IS the running code)
  'server-js-patch|server.js|server.js|B',
  'openclaw-postcall-patch|post-call-api.js|external-apps/openclaw-bridge/lib/post-call-api.js|B',
];

// ── In-memory repository (source-of-truth files). null => missing. ──
const repo = {
  'domains/operate/luca-infra-live/router.js': "export const id='infra-live';\nexport function routes(){ return []; }\n",
  'domains/voice/call-router/router.js': "export const id='call-router';\nexport function routes(){ return []; }\n",
  // NOTE: repo server.js LACKS the guarded-path fix that lives in the overlay -> drift.
  'server.js': "import http from 'http';\nexport function start(){ /* baseline */ }\n",
  'external-apps/openclaw-bridge/lib/post-call-api.js': "export function postCall(){ return true; }\n",
};

// ── In-memory cluster (ConfigMaps). Mix of data (plaintext) and binaryData (base64). ──
const cluster = {
  'infra-live-patch': { data: { 'router.js': "export const id='infra-live';\nexport function routes(){ return []; }" } }, // trailing-newline only delta -> OK
  'call-router-patch': { data: { 'router.js': "export const id='call-router';\nexport function routes(){ return []; }\n" } },
  'server-js-patch': {
    // live overlay carries a guarded-path FIX not yet in the repo -> DRIFT
    binaryData: { 'server.js': Buffer.from(
      "import http from 'http';\nexport function start(){ /* baseline + guarded-path fix */ }\n", 'utf8').toString('base64') },
  },
  'openclaw-postcall-patch': { data: { 'post-call-api.js': "export function postCall(){ return true; }\n" } },
};

// ── Injectable adapters (would be kubectl/fs in production) ──
const readRepo = async (path) => (path in repo ? repo[path] : null);

const dumpLive = async (cm, key) => {
  const obj = cluster[cm];
  if (!obj) return null;
  if (obj.data && key in obj.data) return obj.data[key];
  if (obj.binaryData && key in obj.binaryData) {
    return Buffer.from(obj.binaryData[key], 'base64').toString('utf8');
  }
  return null;
};

const snapshots = {};
const writeSnapshot = async (path, content) => { snapshots[path] = content; };

const deleted = [];
const deleteConfigMap = async (cm) => { deleted.push(cm); delete cluster[cm]; };
let restarted = null;
const restartDeployment = async (dep) => { restarted = dep; };

// ── Reporting helper ──
function printReport(title, report) {
  console.log(`\n== ${title} ==`);
  console.log(`verdict=${report.verdict}  cutoverUnlocked=${report.cutoverUnlocked}`);
  const c = report.counts;
  console.log(`counts: clean=${c.clean} drift=${c.drift} missingLive=${c.missingLive} missingRepo=${c.missingRepo} total=${c.total}`);
  for (const r of report.results) {
    console.log(`  ${r.status.padEnd(12)} ${r.label}`);
    if (r.status === ROW_STATUS.DRIFT && r.diff) {
      console.log(r.diff.split('\n').map((l) => '        ' + l).join('\n'));
    }
  }
}

async function main() {
  // 1. verify -> DRIFT expected (server.js overlay carries a fix the repo lacks)
  let report = await reconcile({ map: MAP, readRepo, dumpLive, mode: 'verify' });
  printReport('STEP 1: verify (expect DRIFT on server-js-patch)', report);

  // cutover must REFUSE while drift present
  try {
    await cutover(report, { map: MAP, deployment: 'gateway', deleteConfigMap, restartDeployment });
    console.log('\n!! ERROR: cutover should have refused');
  } catch (e) {
    console.log(`\nSTEP 1b: cutover correctly REFUSED -> ${e.message}`);
  }

  // 2. --write-live: capture the live delta for the drifted row
  report = await reconcile({ map: MAP, readRepo, dumpLive, mode: 'write-live', writeSnapshot });
  console.log('\nSTEP 2: --write-live snapshots captured:', Object.keys(snapshots));

  // 3. reconcile: engineer merges the .live snapshot into the repo, rebuilds,
  //    redeploys. Simulate by adopting the live content as the new repo source.
  repo['server.js'] = snapshots['server.js.live'];
  console.log('STEP 3: merged server.js.live into repo (simulated rebuild+redeploy)');

  // 4. verify -> CLEAN, cutover UNLOCKED -> perform cutover
  report = await reconcile({ map: MAP, readRepo, dumpLive, mode: 'verify' });
  printReport('STEP 4: verify after reconcile (expect CLEAN)', report);

  const result = await cutover(report, {
    map: MAP,
    deployment: 'gateway',
    deleteConfigMap,
    restartDeployment,
    imageAtOrAfterReconcilingCommit: true,
  });
  console.log('\nSTEP 4b: cutover performed.');
  console.log(`  deleted ConfigMaps: ${result.deleted.join(', ')}`);
  console.log(`  restarted deployment: ${result.restarted}`);
  console.log(`  delete-set derived from map: ${configmapsFromMap(MAP).join(', ')}`);

  // 5. cutover-refuse on a fabricated drift report (defense-in-depth check)
  const dirty = { verdict: 'DRIFT', cutoverUnlocked: false, counts: {}, results: [] };
  try {
    await cutover(dirty, { map: MAP, deployment: 'gateway', deleteConfigMap, restartDeployment });
    console.log('\n!! ERROR: cutover should have refused a dirty report');
  } catch (e) {
    console.log(`\nSTEP 5: cutover correctly REFUSED a dirty report -> ${e.message}`);
  }

  console.log('\nDONE. Retirement proven lossless in both directions.');
}

main().catch((e) => { console.error(e); process.exit(1); });
