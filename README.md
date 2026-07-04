# Byte-Identity Overlay-Retirement Gate

**Public prior-art disclosure + clean-room reference implementation.**
Author: **Gustavo Assuncao, PhD** · Publisher: **Gus IT LLC (Florida, USA)** · Published **2026-07-03**.

> License: **AGPL-3.0-or-later OR commercial** (Gus IT LLC). Commercial licensing: **gus@gusit.de**.

## What this is

This repository establishes **dated public prior art** over a specific deploy-CD safety mechanism and ships an **enabling, offline-runnable reference implementation** of it. Its purpose is defensive: to bar others from patenting the disclosed mechanism by placing a clear, enabling description in the public domain as of the publication date.

The mechanism is the **Byte-Identity Overlay-Retirement Gate** — a gate that refuses to delete file-shadowing mount overlays (Kubernetes ConfigMap `subPath` mounts, and their equivalents) from a running workload until it has **proven** that the repository source-of-truth is byte-identical to the code the cluster is actually serving. It reasons across **three** artifacts — the live overlay, the baked image file, and the repository copy — applies **per-class safety semantics**, and unlocks the destructive cutover only on a fully clean gate. The retirement is thereby **provably lossless in both directions**.

## The problem it solves

Teams hot-patch running Kubernetes workloads by mounting single files over the image via `subPath`. Such a mount *shadows* the baked file: later image rebuilds change the baked copy while the pod keeps running the overlaid one. Repository, image, and cluster silently diverge. When you finally try to retire the overlays, "delete the ConfigMap and restart" swaps the running code for whatever the image baked — a silent regression if they differ, and *indistinguishable at delete-time* from a safe no-op. This gate makes that deletion safe by proving equality first.

## The mechanism in one paragraph

A **canonical four-tuple map** — `(configmap | key | repo-source-of-truth | class)` — drives a **two-class model**: **GROUP A** overlays that are already shadowed by loader precedence (the image copy is authoritative) and **GROUP B** overlays whose `subPath` directly shadows the baked file (the overlay *is* the running code). For each row the gate **dumps the live overlay bytes** from the cluster (handling both `data` and base64 `binaryData`), reads the repository source, and does a **trailing-newline-insensitive byte comparison**. Any drift **fails the gate**; `--write-live` drops a `.live` snapshot for a human merge. Only a **clean gate** unlocks **`--cutover`**, which deletes the ConfigMaps and restarts the workload so the mounts detach. The clean gate certifies a **round-trip identity** (`live == repo == baked`): the retirement changes *how* the code is delivered, not the code.

## Why it is novel (and why "diff before delete" misses it)

The claim elements that survive the "just diff before delete" reduction:

1. **Three-way reasoning** (live overlay / baked image / repository) proving a round-trip identity — a two-way diff cannot.
2. **A per-class classification table** encoding *why* an overlay shadows and thus *what proof suffices*.
3. **The bidirectional-loss argument** as an explicit safety property the fail-closed gate enforces.
4. **Deriving the destructive delete-set from the same table** that drives verification.
5. **Representation-agnostic live extraction + newline-insensitive equality** tuned to ConfigMap round-trip behavior.

See [`docs/PRIOR-ART.md`](docs/PRIOR-ART.md) for the delta table and citations.

## Repository layout

| Path | Contents |
|---|---|
| `DEFENSIVE-PUBLICATION.md` | The full ~5000-word disclosure: mechanism, data model, worked example, prior-art delta, and numbered claims. |
| `docs/FIGURES.md` | Mermaid figures with captions. |
| `docs/PRIOR-ART.md` | Real references, delta table, honest novelty nub. |
| `docs/OPEN-SOURCE-APP.md` | How the reference maps to a deployable app + an AKS deployment sketch. |
| `src/` | Clean-room, dependency-free, offline-runnable Node.js (ESM) reference implementation. |
| `src/README.md` | Illustrative-code notice + files table. |

## Running the reference implementation

The reference is **dependency-free** and **runs offline** against in-memory stubs — no cluster, no credentials, no proprietary code:

```bash
node src/example.js
```

It demonstrates the full lifecycle: a **drift** gate (fails, refuses cutover), `--write-live` capturing a `.live` snapshot, a **reconcile** step, a **clean** gate, a **cutover-unlock**, and a **cutover-refuse** on drift. The core (`src/core.js`) is pure and adapter-driven so the same logic runs against a real cluster by swapping the injected `dumpLive` / `readRepo` / `deleteConfigMap` / `restartDeployment` adapters.

## Scope and honesty notes

- The reference is **illustrative and clean-room**: it encodes the *mechanism*, not any production system, and contains **no proprietary code and no secrets**.
- **Empirically-tuned constants** (the exact newline/whitespace normalization profile, rollout wait budgets) are marked **[WITHHELD — trade secret]**; the reference ships conservative documented defaults.
- The gate proves `live-overlay == repository`. The complementary assertion `repository == baked` requires the **rolled-out image to be ≥ the reconciling commit** — an operator/pipeline precondition disclosed as a co-required claim element.

## License

Dual-licensed: **AGPL-3.0-or-later** (see the disclosure header) **OR** a **commercial license** from **Gus IT LLC (Florida, USA)**. For commercial terms, contact **gus@gusit.de**.

This publication is released to establish public prior art. You are free to read, run, and learn from it under the AGPL; you may not patent the disclosed mechanism.
