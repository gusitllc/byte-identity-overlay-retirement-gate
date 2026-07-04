# Byte-Identity Overlay-Retirement Gate

### Proving a baked container image already carries live hot-patched code before deleting ConfigMap `subPath` overlays — a three-way, per-class, bidirectionally-lossless retirement gate

| Field | Value |
|---|---|
| Document type | Technical Defensive Publication (public prior art) |
| Title | Byte-Identity Overlay-Retirement Gate |
| Author | Gustavo Assuncao, PhD |
| Publisher | Gus IT LLC (Florida, USA) |
| Publication date | 2026-07-03 |
| Version | 1.0 |
| Classification | Public |
| License | AGPL-3.0-or-later + commercial (Gus IT LLC) |
| Deposit channel | Public Git repository (GitHub); archived to Software Heritage; mirrored to defensive-publication channels (TDCommons / IP.com) |
| Field | Deploy-CD / drift elimination |

## Abstract

Modern Kubernetes deployments frequently patch a running workload by mounting individual source files into the container filesystem as ConfigMap `subPath` overlays. Such an overlay *shadows* the file baked into the container image: subsequent image rebuilds change the baked copy but the pod keeps executing the overlaid copy. Over time the repository, the image, and the live cluster diverge. When an operator finally tries to retire the overlays and return to a clean baked-image deployment, deleting the overlay silently reverts the live behavior to whatever was baked — the mirror image of the drift that motivated the overlay in the first place.

This publication discloses a **Byte-Identity Overlay-Retirement Gate**: a mechanism that refuses to delete a shadowing overlay until it has *proven* that the repository source-of-truth is byte-identical to the code the cluster is actually serving. It performs **three-way reasoning** across the live overlay, the baked image file, and the repository copy, applies **per-class safety semantics** (a two-class model distinguishing loader-precedence-shadowed overlays from `subPath`-authoritative overlays), and only a fully clean gate unlocks the destructive cutover. The result is a retirement that is provably lossless *in both directions*: deleting the overlay cannot silently change behavior, because the code that survives deletion has been shown equal to the code that was running. This document, its figures, and its clean-room reference implementation are published to establish enabling, dated public prior art over the mechanism and its variants.

## 1. Executive Summary

### 1.1 Thesis

Retiring a file-shadowing mount overlay from a live production workload is a **destructive, bidirectionally-lossy** operation unless the retirement is gated on proof. The naive act — "delete the ConfigMap, restart the pod" — swaps the running code for whatever the image bakes, with no guarantee those two things are the same. If they differ, the deletion is a silent regression that is indistinguishable, at delete-time, from a safe no-op. The core insight disclosed here is that overlay retirement must be treated as a **verification problem over three artifacts** — the *live* overlay content, the *baked* image content, and the *repository* source-of-truth — and that the destructive step must be *unlocked* only by a clean byte-identity proof, with the proof method varying by a small, explicit classification of *why* each overlay shadows.

### 1.2 The named mechanism

The gate is built from five interlocking parts:

1. **A canonical four-tuple map** — every managed overlay is one row `(configmap, key, repo-source-of-truth, class)`. The map is the single source of truth for the overlay↔repository relationship and is kept in lock-step with the deployment manifest.
2. **A two-class model** — GROUP A (loader-precedence-shadowed: the image already carries an authoritative copy that wins over the overlay by an application-level loader rule) and GROUP B (`subPath`-authoritative: the overlay directly shadows the baked file, so the overlay *is* the running code).
3. **A live-dump step** — for each row the gate extracts the overlay's actual bytes from the cluster, handling both plaintext (`data`) and base64 (`binaryData`) representations transparently.
4. **A drift decision** — a trailing-newline-insensitive byte comparison between the live bytes and the repository source; any content difference is drift and fails the gate, with a `--write-live` mode that captures a `.live` snapshot next to the repository copy for a human merge.
5. **A gated cutover** — only a fully clean gate unlocks `--cutover`, which deletes the overlay ConfigMaps and restarts the workload so the `subPath` mounts detach and the baked code takes over.

### 1.3 Contributions

- **C1 — Three-way retirement reasoning.** The retirement decision is computed across *three* artifacts (live overlay, baked image, repository), not the usual two, so it can prove that both the artifact being deleted and the artifact that survives are equal to the running code.
- **C2 — Per-class safety semantics.** A minimal, explicit classification (`A`/`B`) captures *why* an overlay shadows and therefore *what must be proven* for its retirement to be safe, so a single gate handles heterogeneous overlays correctly.
- **C3 — The bidirectional-loss argument.** A framing of overlay deletion as a bidirectionally-lossy operation, and the demonstration that a clean byte-identity gate closes both loss directions simultaneously.
- **C4 — Newline-insensitive round-trip equality.** A comparison rule tuned to the reality that ConfigMap round-trips routinely add or strip a trailing newline, so cosmetic re-serialization is not mistaken for drift while real content drift is still caught.
- **C5 — A fail-closed unlock.** The destructive step is *unreachable* except through a clean gate; drift, a missing repository source, or an unreadable overlay all deny the unlock.

### 1.4 What this is not

This is not a generic "diff two files" utility, not a GitOps reconciler that pushes a desired state, and not a config-drift dashboard. Those tools compare two artifacts and/or converge a live state toward a declared one. The mechanism here reasons about *three* artifacts specifically to make a *destructive deletion of a shadowing mount* provably safe, and it encodes the *reason for shadowing* into per-class proof semantics. Section 6 develops the delta in detail.

## 2. Problem and the Inadequacy of Prior Art

### 2.1 How the drift is created

A common operational pattern for hot-patching a running Kubernetes workload without a full image rebuild is to mount a single file over the container's filesystem via a ConfigMap `subPath`:

```yaml
volumeMounts:
- name: server-js-patch
  mountPath: /app/server.js
  subPath: server.js
```

Because the mount targets an individual file path, it **shadows** the `server.js` that the image baked at build time. The pod executes the overlay. This is convenient — a code change ships in seconds without waiting for a registry build — but it introduces a durable hazard: the next `image build` changes the *baked* `/app/server.js`, yet the pod keeps running the *overlaid* one. A fix that is present in the repository and present in the image appears deployed, while the old overlaid code keeps running. The repository, the image, and the cluster silently trifurcate.

### 2.2 Why deletion is not obviously safe

Eventually the overlays must be retired — to reduce blast radius, to make image builds meaningful again, to remove the standing footgun. The naive retirement is "delete the ConfigMap and restart the pod." On restart, the `subPath` mount is gone and the container executes the baked file. **If the baked file differs from what the overlay was serving, the restart is a silent regression.** Crucially, at the moment of deletion the operator has no local signal distinguishing the safe case (baked == overlay) from the unsafe case (baked ≠ overlay): both look like "delete a ConfigMap." The loss is invisible until the regression surfaces in production behavior.

This is the *bidirectional* nature of the hazard. Adding the overlay was lossy in one direction (image rebuilds became no-ops for that path). Removing the overlay is lossy in the opposite direction (the live overlay's code is discarded in favor of the baked file). The same shadow relationship causes both.

### 2.3 Why existing tools do not close the gap

- **GitOps controllers (Argo CD, Flux).** These converge a live cluster toward a declared desired state and report "drift" as *manifest*-level divergence (a resource's spec differs from Git). They do not read the *content served through a `subPath` mount* and compare it byte-for-byte against a repository *source file*, and they have no notion that deleting a mount is a code substitution that must be proven lossless. A GitOps sync that removes the ConfigMap would, in fact, *cause* the silent regression this gate prevents.
- **`kubectl diff` / server-side apply.** Compares an about-to-apply manifest against the live object. It sees the ConfigMap resource, not the relationship between the ConfigMap's *value* and a repository *file*, and it never reasons about the baked image content behind the mount.
- **Config-drift scanners / policy engines (OPA/Gatekeeper, Kyverno).** Enforce declarative constraints on resources. None model "this mount shadows a baked file; prove equality before removing it."
- **Container image scanners / SBOM tools.** Reason about the image contents, not about what a live mount is overlaying on top of them.
- **Plain `diff`/`git diff`.** Two-way, and blind to the cluster: they cannot dump the live overlay, cannot handle the `data`/`binaryData` duality, and carry no per-class semantics or destructive-step gating.

The gap is precise: no prior tool performs a **three-way** (live-overlay / baked-image / repository) proof, classified by *why* the overlay shadows, that **gates a destructive mount removal** on byte identity so the removal is lossless in both directions. That gap is what this publication fills and discloses to the public.

## 3. The Mechanism in Detail

### 3.1 Overview of the flow

```mermaid
flowchart TD
  A["Canonical four-tuple map<br/>(configmap | key | repo-source | class)"] --> B{"For each row"}
  B --> C["Read repository source-of-truth file"]
  C -->|missing| F1["FAIL: repo source missing"]
  C -->|present| D["Dump LIVE overlay bytes<br/>from cluster (data | binaryData)"]
  D -->|absent| W["WARN: already removed<br/>(not drift)"]
  D -->|present| E["Byte-compare<br/>(trailing-newline-insensitive)"]
  E -->|equal| OK["OK: image already carries live code"]
  E -->|differ| DR["DRIFT: fail gate<br/>write-live => drop .live snapshot"]
  OK --> G{"All rows OK<br/>and no repo-missing?"}
  F1 --> G
  DR --> G
  G -->|yes| CLEAN["CLEAN: cutover UNLOCKED"]
  G -->|no| DIRTY["DRIFT: cutover LOCKED"]
  CLEAN -->|"--cutover"| CUT["Delete overlay ConfigMaps<br/>+ rollout restart"]
```

### 3.2 The canonical four-tuple map

Every managed overlay is expressed as a single row with four fields:

```
<configmap> | <key> | <repo-source-of-truth> | <class>
```

- **configmap** — the Kubernetes ConfigMap that backs the overlay volume.
- **key** — the ConfigMap key whose value is mounted (one key per shadowed file).
- **repo-source-of-truth** — the exact repository path whose content *should* equal the live overlay after reconciliation. This binds the ephemeral cluster artifact to a durable, reviewable file.
- **class** — `A` or `B` (Section 3.3), which selects the safety semantics.

This map is the single source of truth for the overlay↔repository relationship. It is authored to remain in lock-step with the deployment manifest: every `subPath` overlay in the manifest has exactly one row, and the set of ConfigMaps deleted at cutover is *derived from the map* (de-duplicated), never maintained separately. Deriving the delete-set from the same table that drives verification eliminates the class of bug where a verified overlay is left mounted, or an unverified overlay is deleted.

### 3.3 The two-class model

```mermaid
flowchart LR
  subgraph GA["GROUP A — loader-precedence-shadowed"]
    A1["subPath overlay<br/>(builtin path)"] -.->|shadowed by| A2["Image domain copy<br/>wins by loader rule"]
    A2 --> A3["Image copy is<br/>ALREADY the running code"]
  end
  subgraph GB["GROUP B — subPath-authoritative"]
    B1["subPath overlay<br/>directly over baked file"] --> B2["Overlay IS<br/>the running code"]
    B2 --> B3["Deletion reverts to baked file<br/>=> MUST prove equality"]
  end
```

The gate distinguishes *why* an overlay shadows, because the reason changes what must be proven:

- **GROUP A — loader-precedence-shadowed.** The application's own module loader scans a directory tree and applies a precedence rule such that a copy baked into the image *wins over* the overlaid copy by identifier. In this class the image copy is *already* the authoritative running code and the overlay is effectively dead weight. Retirement is intrinsically safer — but the gate still diffs the image's authoritative copy against the live overlay content, so the cutover is *provably* lossless rather than merely *presumed* lossless. Group A converts an argument ("precedence means it's fine") into evidence.
- **GROUP B — `subPath`-authoritative.** No loader precedence applies: the `subPath` directly shadows the baked file, so the overlay *is* the running code. Deleting it reverts the pod to the baked file. These rows *must* pass the byte-identity gate, or the cutover is a regression. Group B is where the proof is load-bearing.

Encoding the class in the map lets one gate handle a heterogeneous overlay population correctly: it applies the appropriate reasoning per row while producing a single, uniform verdict.

### 3.4 Dumping the live overlay content

For each row the gate extracts the overlay's *actual* served bytes from the cluster. A ConfigMap value can live in one of two representations:

- **`data`** — UTF-8 / plaintext values.
- **`binaryData`** — base64-encoded values for content that is not valid UTF-8.

The dump step is representation-agnostic: it resolves the key from `data` if present, else from `binaryData` (base64-decoded), else signals "key absent." A key that is absent from the cluster is treated as *already removed* — a warning, not drift — because a partially-completed retirement should converge, not fail. This transparency matters: the same source file may be stored either way across environments, and a gate that only understood `data` would spuriously fail on `binaryData`-stored overlays.

```mermaid
sequenceDiagram
  participant G as Gate
  participant K as Cluster API
  participant R as Repository
  G->>R: read repo-source-of-truth(row)
  R-->>G: repo bytes (or missing)
  G->>K: get configmap(row.configmap) -o json
  K-->>G: {data, binaryData}
  G->>G: resolve key: data[key] else b64decode(binaryData[key]) else absent
  G->>G: byteIdentical(live, repo)  (trailing-newline-insensitive)
  G-->>G: row status: OK | DRIFT | MISSING_LIVE | MISSING_REPO
```

### 3.5 The drift decision and newline-insensitive equality

The comparison is a byte equality with exactly one deliberate relaxation: **trailing newlines are ignored on both sides.** ConfigMap round-trips (server serialization, editor save, `kubectl` apply) routinely add or strip a single trailing newline. Treating that cosmetic delta as drift would produce chronic false failures and train operators to ignore the gate — the worst outcome for a safety control. Stripping *all* trailing newline characters from both the live content and the repository content before comparison makes a newline-only delta clean while leaving every interior byte significant, so genuine content drift is still caught and shown. The precise normalization profile (which whitespace classes are folded, and any environment-specific tuning) is an empirically-tuned constant: **[WITHHELD — trade secret]**. The reference implementation ships a conservative, documented default (strip trailing `\r`/`\n` only).

On drift the gate prints a unified-style diff of repository-vs-live so the operator sees exactly what diverged. In `--write-live` mode it additionally writes a `<repo-source>.live` snapshot next to the repository copy, giving the engineer the live delta as a file to merge into the repository. The reconciliation loop is therefore: run gate → drift → `--write-live` → merge the `.live` into the repository → commit → rebuild image → deploy → re-run gate → repeat until clean.

### 3.6 The gated, fail-closed cutover

The destructive operation — deleting the overlay ConfigMaps and restarting the workload so the mounts detach — is **unreachable except through a clean gate.** The unlock predicate is strict: zero drift rows *and* zero missing-repository rows. A missing repository source is treated as drift, not as an absence to shrug off, because you cannot prove equality against a file that is not there. If the gate is not clean, `--cutover` refuses.

```mermaid
stateDiagram-v2
  [*] --> Verify
  Verify --> Drift: any row differs / repo missing
  Verify --> Clean: all rows OK
  Drift --> WriteLive: --write-live
  WriteLive --> Reconcile: merge .live into repo
  Reconcile --> Rebuild: commit + image build
  Rebuild --> Deploy
  Deploy --> Verify: re-run gate
  Clean --> Cutover: --cutover (UNLOCKED)
  Cutover --> DeleteCMs: delete overlay ConfigMaps
  DeleteCMs --> Restart: rollout restart (mounts detach)
  Restart --> [*]
  Drift --> [*]: cutover LOCKED
```

There is an additional temporal precondition the gate documents but a byte-comparison alone cannot enforce: the image *currently rolled out* must have been built *after* the last reconciling commit. If an older image is running, its baked file may predate the reconciliation, so deleting the overlay would revert to stale baked code even though the repository is clean. The gate proves *repository == live-overlay*; the operator (or an enclosing pipeline) must additionally assert *rolled-out-image ⊇ reconciling-commit*. This publication discloses both the byte-identity proof and the rolled-out-image precondition as co-required claim elements.

### 3.7 The bidirectional-loss argument

The safety property the gate establishes is symmetric:

- **Forward loss (adding the overlay):** once the overlay exists, image rebuilds no longer affect the shadowed path. The gate does not undo this; it *ends* it.
- **Reverse loss (removing the overlay):** deleting the overlay discards the live code in favor of the baked file. The gate closes this by proving `live-overlay == repository` and (via the rolled-out-image precondition) `repository == baked`. By transitivity, `live-overlay == baked`, so the code that survives deletion equals the code that was running. **No behavior is lost across the deletion.**

The clean gate therefore certifies a *round-trip identity*: the retirement changes the *mechanism* by which the code is delivered (mount → baked image) without changing the *code*. That round-trip identity — proven, not presumed — is the heart of the disclosure.

## 4. Data Model

### 4.1 The map row

| Field | Type | Meaning | Constraint |
|---|---|---|---|
| `configmap` | string | ConfigMap backing the overlay volume | non-empty |
| `key` | string | ConfigMap key mounted via `subPath` | non-empty; unique within `configmap` for a given target path |
| `repo_source` | string | Repository path of the source-of-truth file | must resolve to a readable file at gate time |
| `class` | enum{`A`,`B`} | Shadow reason / safety semantics | `A`=loader-precedence-shadowed, `B`=subPath-authoritative |

### 4.2 Row status domain

| Status | Meaning | Effect on gate |
|---|---|---|
| `OK` | live overlay byte-identical to repository | contributes to CLEAN |
| `DRIFT` | live overlay differs from repository | fails gate; optional `.live` snapshot |
| `MISSING_REPO` | repository source-of-truth absent | fails gate (cannot prove equality) |
| `MISSING_LIVE` | ConfigMap/key absent in cluster | warn only (already retired); not drift |

### 4.3 Derived artifacts

- **Cutover delete-set** = de-duplicated set of `configmap` values across all rows. Derived, never hand-maintained.
- **`.live` snapshot** = a `<repo_source>.live` file written on drift in `--write-live` mode, containing the exact live overlay bytes for a human merge.
- **Gate report** = `{ verdict: CLEAN|DRIFT, counts, per-row results, cutoverUnlocked }`.

### 4.4 Optional audit ledger

An implementation may persist each gate run for tamper-evident audit (schema shipped in the reference `schema.sql`): a `gate_run` header (timestamp, mode, verdict, counts, rolled-out image reference) and a `gate_row` detail (row identity, class, status, and a content hash rather than the content itself). Storing hashes, not bodies, keeps the ledger free of source and secrets while still proving *which* artifacts were equal at cutover time.

## 5. Worked Example

Consider a workload with two managed overlays.

**Row 1 (Group A).** A `router.js` for an application that was migrated from a `builtin` path to a `domains` path; the application loader gives the domains copy precedence by identifier. The image already runs the domains copy. The overlay under the builtin path is dead. The gate dumps the live overlay content, reads the domains-path repository file, and compares. They match → `OK`. Retirement is proven lossless (the overlay was already inert, and now that is *evidence*, not assumption).

**Row 2 (Group B).** A `server.js` mounted by `subPath` directly over the baked `/app/server.js`. This overlay *is* the running code. Suppose a guarded-path fix was applied to the overlay weeks ago but never merged to the repository. The gate dumps the live `server.js`, reads the repository `server.js`, and compares → they differ. **DRIFT.** The gate fails, prints the diff, and (with `--write-live`) writes `server.js.live`. The engineer merges the live fix into the repository, commits, rebuilds the image, deploys the new image, and re-runs the gate. Now the repository equals the live overlay → `OK`.

With both rows `OK`, the gate verdict is **CLEAN** and `--cutover` is unlocked. Cutover deletes both ConfigMaps and restarts the deployment; the `subPath` mounts detach; the pod runs the baked `server.js` and the baked domains `router.js` — byte-identical to what it ran before. The retirement changed the delivery mechanism, not the behavior. Had the engineer skipped the gate and deleted the ConfigMap for Row 2 directly, the fix in the live overlay would have vanished on restart — a silent production regression.

## 6. Prior-Art Delta

The single most important defensive point is that this mechanism must **not** be reduced to "diff before delete." The claim elements that distinguish it are:

1. **Three-artifact reasoning.** The decision spans live-overlay, baked-image, and repository, enabling a *round-trip identity* proof (`live == repo` and `repo == baked` ⇒ `live == baked`). A two-way diff cannot certify that the artifact surviving deletion equals the running one.
2. **The classification table as a claim element.** The `A`/`B` two-class model encodes *why* each overlay shadows and therefore *what proof suffices*, so one gate correctly handles loader-precedence-shadowed and `subPath`-authoritative overlays with per-class semantics. This is structural, not incidental.
3. **The bidirectional-loss argument as a claim element.** Framing overlay deletion as bidirectionally lossy and gating it so both loss directions close simultaneously is the safety property; the gate is the enforcement of that property, not a convenience.
4. **Fail-closed unlock of a destructive step.** The destructive cutover is unreachable except through a clean gate, with missing-repo treated as drift and missing-live treated as already-retired.
5. **Representation-agnostic live dump + newline-insensitive equality** tuned to ConfigMap round-trip realities.

| Prior art | What it does | What it lacks vs. this disclosure |
|---|---|---|
| Plain `diff`/`git diff` | Two-way file comparison | No cluster dump; no `data`/`binaryData` duality; no class semantics; no destructive-step gate; two-way not three-way |
| `kubectl diff` / SSA | Manifest vs. live object | Compares resources, not overlay-value vs. repo-file; no baked-image reasoning; no retirement gate |
| GitOps (Argo/Flux) | Converge live → declared | Manifest-level drift only; a sync would *cause* the regression; no proof-before-delete of a shadowing mount |
| OPA/Kyverno | Policy on resources | No model of "prove equality before removing a shadowing mount" |
| Image/SBOM scanners | Reason about image contents | Blind to what a live mount overlays on top of the image |

The honest novelty nub: it is *not* novel to compare a file to a repository, nor to delete a ConfigMap. It *is* novel to gate the *destructive retirement of a file-shadowing mount* on a *three-way, per-class, bidirectionally-lossless* byte-identity proof, deriving the delete-set from the same canonical table that drives verification.

## 7. Claims

The following claims are written in patent style to delineate the disclosed subject matter and place it in the public domain as prior art.

**Independent Claim 1.** A computer-implemented method for provably-lossless retirement of one or more file-shadowing mount overlays from a running containerized workload, the method comprising: (a) maintaining a canonical map in which each managed overlay is represented as a tuple of a configuration-source identifier, a key within that source, a repository source-of-truth path, and a class label selected from a set comprising a first class in which the overlay is shadowed by a loader-precedence rule such that a copy baked into a container image is authoritative, and a second class in which the overlay directly shadows a baked file such that the overlay is the running code; (b) for each tuple, extracting live content served through the overlay from the running environment and reading content of the repository source-of-truth path; (c) computing a drift decision by comparing the live content and the repository content under a byte-equality relation that ignores trailing-newline differences; (d) producing a gate verdict that is clean only if, for every tuple, the live content and repository content are equal under said relation and the repository source-of-truth is present; and (e) permitting a destructive retirement operation that removes the overlays and restarts the workload only when the gate verdict is clean, whereby the code surviving removal is proven equal to the code that was running.

**Claim 2.** The method of claim 1, wherein the comparison of step (c) is performed for both the first and second classes so that retirement of first-class overlays is proven lossless rather than presumed lossless from the loader-precedence rule alone.

**Claim 3.** The method of claim 1, wherein extracting live content resolves the key from a plaintext representation if present, and otherwise from a base64-encoded binary representation, so that the method is agnostic to the storage representation of the overlay value.

**Claim 4.** The method of claim 1, wherein a tuple whose configuration source or key is absent from the running environment is classified as already-retired and does not fail the gate, while a tuple whose repository source-of-truth path is absent fails the gate.

**Claim 5.** The method of claim 1, further comprising, upon detecting drift for a tuple in a snapshot mode, writing a snapshot file containing the live content adjacent to the repository source-of-truth path to enable a human merge of the live delta into the repository.

**Claim 6.** The method of claim 1, wherein the set of configuration sources removed by the destructive retirement operation is derived by de-duplication from the same canonical map used to compute the gate verdict.

**Claim 7.** The method of claim 1, wherein the gate verdict certifies a round-trip identity in which the live overlay content equals the repository content and the repository content equals the baked image content, such that the retirement changes a delivery mechanism of the code without changing the code.

**Claim 8.** The method of claim 1, further comprising asserting, as a precondition to the destructive retirement operation, that the container image currently rolled out was built from a commit that is at or after a reconciling commit, so that the baked file is not stale relative to the repository.

**Claim 9.** The method of claim 1, wherein the byte-equality relation strips all trailing newline characters from both operands prior to comparison while treating every interior byte as significant.

**Claim 10.** The method of claim 1, wherein the destructive retirement operation deletes one or more configuration sources and issues a rolling restart of the workload so that per-file mounts detach and the workload executes files baked into the container image.

**Claim 11.** The method of claim 1, wherein the class label determines per-class safety semantics such that the second class is treated as load-bearing for the byte-identity proof and the first class is additionally verified for defense in depth.

**Claim 12.** The method of claim 1, wherein a drift decision for any tuple produces a unified-difference rendering of the repository content versus the live content for operator review.

**Claim 13.** The method of claim 1, further comprising recording, for each gate run, an audit record comprising a timestamp, the mode, the verdict, per-tuple statuses, and a content hash of the compared artifacts rather than the artifact bodies, so that the audit ledger is free of source and secret material.

**Claim 14.** The method of claim 1, wherein the file-shadowing mount overlays are Kubernetes ConfigMap `subPath` mounts and the running environment is a Kubernetes cluster.

**Claim 15.** The method of claim 1, wherein the gate is fail-closed such that the destructive retirement operation is unreachable when any tuple is in drift, when any repository source-of-truth is missing, or when the gate has not been run to a clean verdict.

**Claim 16.** A non-transitory computer-readable medium storing instructions that, when executed, cause a system to perform the method of any of claims 1–15, wherein the extraction of live content and the destructive retirement operation are performed through injectable environment adapters so that the method is testable against in-memory stubs without a live cluster.

**Claim 17.** The method of claim 1, wherein the canonical map is maintained in lock-step with a deployment manifest such that each per-file mount in the manifest corresponds to exactly one tuple, and a continuous-integration check fails when the correspondence is broken.

## Appendix A — Terminology

- **Overlay / shadow.** A file-scoped mount (`subPath`) placed over a path already present in a container image; the mounted file hides ("shadows") the baked file.
- **Baked file.** The file present in the container image at build time.
- **Live overlay content.** The bytes actually served through the overlay in the running environment.
- **Source-of-truth.** The durable, reviewable repository file that should equal the live overlay after reconciliation.
- **Cutover.** The destructive retirement: delete overlays, restart workload, run baked files.
- **Group A / Group B.** Loader-precedence-shadowed vs. `subPath`-authoritative overlay classes.

## Appendix B — Reference Implementation Notes

The accompanying `src/` directory contains a clean-room, dependency-free, offline-runnable Node.js (ESM) reference implementation. It models the gate over injectable adapters (`readRepo`, `dumpLive`, `writeSnapshot`, `deleteConfigMap`, `restartDeployment`) so the full flow — verify, write-live, reconcile, clean, cutover-unlock, cutover-refuse — is demonstrable against in-memory stubs with no cluster, no credentials, and no proprietary code. Empirically-tuned constants (the exact newline/whitespace normalization profile, rollout wait budgets) are **[WITHHELD — trade secret]**; the reference ships conservative documented defaults.

## Appendix C — Publication and Licensing

Published 2026-07-03 by Gus IT LLC (Florida, USA), author Gustavo Assuncao, PhD. Dual-licensed AGPL-3.0-or-later or a commercial license from Gus IT LLC (contact gus@gusit.de). This document is released as public prior art to bar patenting of the disclosed mechanism and its evident variants.
