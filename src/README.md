# Reference Implementation — Illustrative, Clean-Room Code

This directory contains a **clean-room**, **dependency-free**, **offline-runnable** Node.js (ESM) reference implementation of the **Byte-Identity Overlay-Retirement Gate**. It exists to make the defensive publication *enabling* — to show that the disclosed mechanism works — not to ship a production tool.

## Notices

- **Clean-room and illustrative.** This code encodes the *mechanism* described in `../DEFENSIVE-PUBLICATION.md`. It contains **no proprietary source**, **no real cluster identifiers**, and **no credentials, keys, or tokens**. Any names are illustrative.
- **Dependency-free and offline.** No npm install. No network. No Kubernetes client. The demo runs entirely against **in-memory stubs**. Run it with `node src/example.js`.
- **Adapter-driven / injectable.** The core (`core.js`) never touches `fs`, `child_process`, or a cluster. It calls injected adapters — `readRepo`, `dumpLive`, `writeSnapshot`, `deleteConfigMap`, `restartDeployment` — so the exact same logic runs against a real cluster by swapping stubs for `kubectl`-backed adapters. This also makes the mechanism fully unit-testable without infrastructure (see Claim 16).
- **Withheld constants.** Empirically-tuned constants (the precise newline/whitespace normalization profile, rollout wait budgets) are marked **[WITHHELD — trade secret]** in comments; the reference ships conservative, documented defaults (strip trailing `\r`/`\n` only).
- **License.** AGPL-3.0-or-later OR commercial (Gus IT LLC, gus@gusit.de).

## Files

| File | Purpose |
|---|---|
| `core.js` | Pure gate engine: four-tuple map parsing, two-class model, representation-agnostic live-content resolution, trailing-newline-insensitive byte equality, per-row status, gate verdict, and the fail-closed cutover unlock. No I/O — all effects injected. |
| `example.js` | Offline, runnable demonstration wiring in-memory repo + cluster stubs. Walks the full lifecycle: drift → refuse cutover → `--write-live` snapshot → reconcile → clean gate → cutover unlock, plus a cutover-refuse-on-drift check. Prints a readable narrative. |
| `schema.sql` | Optional audit-ledger schema: a `gate_run` header and `gate_row` detail storing per-row **content hashes** (not bodies), so the ledger proves which artifacts were equal at cutover time without carrying source or secrets. |

## Quick start

```bash
node src/example.js
```

Expected: the drift run reports `DRIFT` and locks cutover; `--write-live` records the live snapshot; after reconciliation the gate reports `CLEAN` and unlocks cutover; the destructive cutover deletes the (stubbed) ConfigMaps and restarts the (stubbed) deployment; a final check shows cutover **refused** while drift is present.
