// core.js — Byte-Identity Overlay-Retirement Gate (reference implementation)
//
// Clean-room, dependency-free ESM. No proprietary code, no cluster ids, no
// credentials. All I/O is injected via adapters so this module is pure and
// runnable offline against in-memory stubs (see example.js).
//
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Gus-IT-Commercial
// (c) 2026 Gus IT LLC (Florida, USA). Author: Gustavo Assuncao, PhD.
//
// Mechanism disclosed in ../DEFENSIVE-PUBLICATION.md. This file demonstrates:
//   * a canonical four-tuple map (configmap | key | repo-source | class)
//   * a two-class model (A = loader-precedence-shadowed, B = subPath-authoritative)
//   * representation-agnostic live-content resolution (data | binaryData)
//   * trailing-newline-insensitive byte equality
//   * a fail-closed gate verdict and a clean-gate-only cutover unlock

/** Overlay classes: WHY an overlay shadows, hence WHAT proof suffices. */
export const OVERLAY_CLASS = Object.freeze({
  // GROUP A: the application loader gives an image-baked copy precedence over
  // the overlay by id, so the image copy is ALREADY the running code. The gate
  // still proves equality (defense in depth) so retirement is provably lossless.
  LOADER_SHADOWED: 'A',
  // GROUP B: the subPath mount directly shadows the baked file, so the overlay
  // IS the running code. Deletion reverts to the baked file — MUST prove equal.
  SUBPATH_AUTHORITATIVE: 'B',
});

/** Per-row status domain. */
export const ROW_STATUS = Object.freeze({
  OK: 'OK',                     // live overlay byte-identical to repo
  DRIFT: 'DRIFT',               // live overlay differs from repo -> fails gate
  MISSING_REPO: 'MISSING_REPO', // repo source-of-truth absent -> fails gate
  MISSING_LIVE: 'MISSING_LIVE', // configmap/key absent -> already retired (warn)
});

/**
 * Parse a map entry into a normalized row. Accepts either an object
 * { configmap, key, repoSource, cls } or a pipe string
 * "configmap|key|repo-source|class".
 */
export function parseMapRow(row) {
  if (row && typeof row === 'object') {
    const { configmap, key, repoSource, cls } = row;
    assertRow(configmap, key, repoSource, cls, JSON.stringify(row));
    return { configmap, key, repoSource, cls };
  }
  const parts = String(row).split('|');
  if (parts.length !== 4) {
    throw new Error(`map row must have 4 pipe-separated fields: ${row}`);
  }
  const [configmap, key, repoSource, cls] = parts.map((s) => s.trim());
  assertRow(configmap, key, repoSource, cls, String(row));
  return { configmap, key, repoSource, cls };
}

function assertRow(configmap, key, repoSource, cls, ctx) {
  if (!configmap || !key || !repoSource) {
    throw new Error(`map row has empty field(s): ${ctx}`);
  }
  if (cls !== OVERLAY_CLASS.LOADER_SHADOWED && cls !== OVERLAY_CLASS.SUBPATH_AUTHORITATIVE) {
    throw new Error(`map row class must be 'A' or 'B': ${ctx}`);
  }
}

/**
 * Strip ALL trailing newline characters (\r, \n) from a string. ConfigMap
 * round-trips routinely add or strip a final newline; folding trailing newlines
 * keeps a newline-only delta clean while every interior byte stays significant.
 *
 * NOTE: the full empirically-tuned normalization profile (which whitespace
 * classes are folded, environment-specific tuning) is [WITHHELD — trade secret].
 * This is the conservative documented default.
 */
export function stripTrailingNewlines(s) {
  return String(s).replace(/[\r\n]+$/g, '');
}

/** Trailing-newline-insensitive byte equality. */
export function byteIdentical(a, b) {
  return stripTrailingNewlines(a) === stripTrailingNewlines(b);
}

/** Minimal unified-style diff (repo = expected, live = actual) for operator review. */
export function miniDiff(expected, actual) {
  const e = String(expected).split('\n');
  const a = String(actual).split('\n');
  const out = [];
  const max = Math.max(e.length, a.length);
  for (let i = 0; i < max; i++) {
    if (e[i] !== a[i]) {
      if (e[i] !== undefined) out.push(`  - ${e[i]}`);
      if (a[i] !== undefined) out.push(`  + ${a[i]}`);
    }
  }
  return out.join('\n');
}

/**
 * Resolve a ConfigMap key's value from an object shaped like a k8s ConfigMap
 * ({ data?, binaryData? }), representation-agnostically:
 *   data[key]                         -> plaintext
 *   binaryData[key] (base64)          -> decoded
 *   else                              -> null (key absent)
 * This mirrors how a live dump must handle both storage representations.
 */
export function resolveConfigMapKey(cm, key) {
  if (!cm || typeof cm !== 'object') return null;
  const data = cm.data || {};
  const binaryData = cm.binaryData || {};
  if (Object.prototype.hasOwnProperty.call(data, key)) return data[key];
  if (Object.prototype.hasOwnProperty.call(binaryData, key)) {
    return Buffer.from(binaryData[key], 'base64').toString('utf8');
  }
  return null;
}

/** De-duplicated set of ConfigMaps referenced by the map (the cutover delete-set). */
export function configmapsFromMap(map) {
  const seen = new Set();
  for (const raw of map) seen.add(parseMapRow(raw).configmap);
  return [...seen];
}

/**
 * Run the reconciliation gate.
 *
 * @param {object} opts
 * @param {Array}  opts.map        four-tuple rows (objects or pipe strings)
 * @param {(repoSource:string)=>Promise<string|null>} opts.readRepo
 * @param {(configmap:string,key:string)=>Promise<string|null>} opts.dumpLive
 * @param {'verify'|'write-live'} [opts.mode]
 * @param {(path:string,content:string)=>Promise<void>} [opts.writeSnapshot]
 * @param {()=>string} [opts.clock]
 * @returns {Promise<object>} report { verdict, at, counts, results, cutoverUnlocked }
 */
export async function reconcile(opts) {
  const {
    map,
    readRepo,
    dumpLive,
    mode = 'verify',
    writeSnapshot,
    clock = () => new Date().toISOString(),
  } = opts;
  if (!Array.isArray(map)) throw new Error('opts.map must be an array');
  if (typeof readRepo !== 'function') throw new Error('opts.readRepo required');
  if (typeof dumpLive !== 'function') throw new Error('opts.dumpLive required');

  const rows = map.map(parseMapRow);
  const results = [];
  let clean = 0, drift = 0, missingLive = 0, missingRepo = 0;

  for (const row of rows) {
    const label = `[${row.cls}] ${row.configmap}/${row.key} -> ${row.repoSource}`;

    const repo = await readRepo(row.repoSource);
    if (repo === null || repo === undefined) {
      results.push({ ...row, label, status: ROW_STATUS.MISSING_REPO });
      missingRepo++; drift++;
      continue;
    }

    const live = await dumpLive(row.configmap, row.key);
    if (live === null || live === undefined) {
      // key absent in cluster: already retired -> convergent, not a failure.
      results.push({ ...row, label, status: ROW_STATUS.MISSING_LIVE });
      missingLive++;
      continue;
    }

    if (byteIdentical(live, repo)) {
      results.push({ ...row, label, status: ROW_STATUS.OK });
      clean++;
    } else {
      const diff = miniDiff(repo, live);
      results.push({ ...row, label, status: ROW_STATUS.DRIFT, diff });
      drift++;
      if (mode === 'write-live' && typeof writeSnapshot === 'function') {
        await writeSnapshot(`${row.repoSource}.live`, live);
      }
    }
  }

  // Fail-closed: drift OR any missing-repo denies the clean verdict.
  const verdict = drift === 0 ? 'CLEAN' : 'DRIFT';
  return {
    verdict,
    at: clock(),
    counts: { clean, drift, missingLive, missingRepo, total: rows.length },
    results,
    cutoverUnlocked: verdict === 'CLEAN',
  };
}

/**
 * Perform the destructive cutover — ONLY when the report is clean.
 * Deletes the overlay ConfigMaps (delete-set derived from the same map) and
 * restarts the workload so subPath mounts detach and baked files take over.
 *
 * @param {object} report   result of reconcile()
 * @param {object} opts
 * @param {Array}  opts.map                same four-tuple map used for the gate
 * @param {string} opts.deployment
 * @param {(cm:string)=>Promise<void>} opts.deleteConfigMap
 * @param {(deployment:string)=>Promise<void>} opts.restartDeployment
 * @param {boolean} [opts.imageAtOrAfterReconcilingCommit] rolled-out-image precondition
 */
export async function cutover(report, opts) {
  const {
    map,
    deployment,
    deleteConfigMap,
    restartDeployment,
    imageAtOrAfterReconcilingCommit = true,
  } = opts;

  if (!report || report.cutoverUnlocked !== true) {
    throw new Error('refusing cutover: gate is not clean (drift or missing-repo present)');
  }
  if (imageAtOrAfterReconcilingCommit !== true) {
    throw new Error('refusing cutover: rolled-out image predates the reconciling commit (baked file may be stale)');
  }

  const configmaps = configmapsFromMap(map);
  const deleted = [];
  for (const cm of configmaps) {
    await deleteConfigMap(cm);
    deleted.push(cm);
  }
  await restartDeployment(deployment);
  return { deleted, restarted: deployment };
}
