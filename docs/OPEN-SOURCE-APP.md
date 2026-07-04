# From Reference Mechanism to an Open-Source App

The reference implementation in `src/` is deliberately a *library plus a demo* rather than a product, so the mechanism is legible and testable offline. This note sketches how the same core becomes a small, deployable open-source app — an "overlay-retirement gate" CLI/service — and how it runs against a real Kubernetes cluster.

## Shape of the app

The core (`core.js`) is pure and adapter-driven: it never imports `child_process`, `fs`, or a Kubernetes client. It depends only on injected functions — `readRepo`, `dumpLive`, `writeSnapshot`, `deleteConfigMap`, `restartDeployment`. An open-source app is thin wiring around that core:

- **`adapters/kubectl.js`** — implements `dumpLive(configmap, key)` by shelling out to `kubectl get configmap <cm> -n <ns> -o json` and resolving the key from `data` (plaintext) or `binaryData` (base64-decoded), exactly as the reference stub models. Implements `deleteConfigMap` and `restartDeployment` via `kubectl delete configmap` and `kubectl rollout restart deployment/<name>` + `rollout status`.
- **`adapters/fs.js`** — implements `readRepo(path)` and `writeSnapshot(path, content)` over the local repository checkout.
- **`cli.js`** — parses `verify | --write-live | --cutover`, loads the canonical map from a versioned file (`overlay-map.tsv` or YAML), calls `reconcile`, prints the per-row report, and on `--cutover` enforces the clean-gate unlock before calling `cutover`.
- **`map/overlay-map.tsv`** — the four-tuple map, reviewed like code and kept in lock-step with the deployment manifest via a CI check (Claim 17).

The map is the only environment-specific artifact; everything else is generic. Because the core is adapter-driven, the same binary is unit-tested against in-memory stubs (the reference `example.js`) and run for real against a cluster by swapping adapters.

## CI integration

Two CI jobs make the gate load-bearing:

1. **Map/manifest lock-step check** — parses the deployment manifest, enumerates its `subPath` code overlays, and fails if any overlay lacks a map row or any map row lacks a manifest mount. This keeps the canonical table honest.
2. **Gate-on-PR (read-only)** — runs `verify` against the target cluster with cluster-read credentials, posting the per-row report as a PR comment. It never mutates; `--cutover` is a separate, explicitly-triggered, human-or-pipeline-gated job.

## AKS / deployment sketch

For a live Azure Kubernetes Service (AKS) rollout, the gate slots into the existing deploy runbook as a *precondition* to overlay retirement:

```mermaid
flowchart TD
  PR["PR merges reconciling commit"] --> B["az acr build image:X.Y.Z"]
  B --> D["kubectl set image / rollout to X.Y.Z"]
  D --> G["Run gate: verify (in-cluster read)"]
  G -->|DRIFT| L["Loop: --write-live -> merge -> rebuild -> redeploy"]
  L --> G
  G -->|CLEAN and image>=reconciling commit| C["--cutover: delete CMs + rollout restart"]
  C --> V["Verify pod runs baked files; record deploy"]
```

Operationally: the gate runs *after* the reconciling image is rolled out (so the baked file is current), from a station or in-cluster job with `kubectl` access. A clean verdict plus the rolled-out-image-≥-reconciling-commit assertion unlocks the cutover, which deletes the overlay ConfigMaps and issues a rolling restart so the `subPath` mounts detach. A post-cutover verification confirms the pod is serving the baked files and records the deploy in the release tracker.

## Packaging

- **Distribution:** a single-file Node.js (ESM) CLI, no runtime dependencies, plus the injectable adapters. Container image optional (a `kubectl`-bearing base) for in-cluster Job execution.
- **Config:** namespace, deployment name, and `kubectl` binary path via environment; the map via a versioned file. Zero hardcoded cluster identifiers.
- **License:** AGPL-3.0-or-later or commercial (Gus IT LLC). The AGPL terms make the network-service case explicit for teams that expose the gate as a shared internal endpoint.
- **Safety defaults:** `verify` is the default mode; `--cutover` requires an explicit flag *and* a clean gate; the newline-normalization profile ships as a conservative documented default with any empirically-tuned profile withheld.

The through-line: keep the proof engine pure and adapter-driven, put the environment in a reviewed map and a thin adapter layer, and make the destructive step reachable only through a clean, fail-closed gate.
