# Figures

This document collects the figures for the Byte-Identity Overlay-Retirement Gate defensive publication with explanatory captions. All figures are Mermaid diagrams renderable in any Mermaid-aware viewer.

## Figure 1 — The shadow hazard: why image rebuilds become no-ops

```mermaid
flowchart LR
  R["Repository server.js"] -->|az acr build| I["Image /app/server.js (baked)"]
  CM["ConfigMap server-js-patch"] -->|subPath mount| M["/app/server.js (overlay)"]
  I -.->|shadowed by| M
  M --> P["Pod executes OVERLAY, not baked file"]
```

**Caption.** A `subPath` overlay hides the baked file. A repository fix flows into the image via a build, but the pod keeps running the overlay, so the rebuild is a silent no-op for that path. Repository, image, and cluster diverge. This is the drift the gate exists to retire safely.

## Figure 2 — The two-class model

```mermaid
flowchart TB
  subgraph A["GROUP A — loader-precedence-shadowed"]
    A1["Overlay (builtin path)"] -.->|loader gives domains copy precedence| A2["Image domains copy = authoritative"]
    A2 --> A3["Overlay already inert; gate proves it"]
  end
  subgraph B["GROUP B — subPath-authoritative"]
    B1["Overlay directly over baked file"] --> B2["Overlay IS running code"]
    B2 --> B3["Deletion reverts to baked; MUST prove equality"]
  end
```

**Caption.** The class label records *why* an overlay shadows and therefore *what must be proven*. Group A is verified for defense in depth; Group B carries the load-bearing proof. One gate handles both because the reasoning is selected per row.

## Figure 3 — The gate decision per row

```mermaid
flowchart TD
  S["Row (configmap|key|repo|class)"] --> R{"repo source present?"}
  R -->|no| MR["MISSING_REPO -> fail gate"]
  R -->|yes| L{"live overlay present?"}
  L -->|no| ML["MISSING_LIVE -> warn (already retired)"]
  L -->|yes| C{"byteIdentical<br/>(trailing-newline-insensitive)?"}
  C -->|yes| OK["OK"]
  C -->|no| D["DRIFT -> print diff; write-live => .live snapshot"]
```

**Caption.** Each row resolves to exactly one of four statuses. Missing repository is drift (cannot prove equality); missing live is benign (convergent retirement). Only `OK` contributes to a clean verdict.

## Figure 4 — Reconciliation and gated cutover state machine

```mermaid
stateDiagram-v2
  [*] --> Verify
  Verify --> Drift: any DRIFT / MISSING_REPO
  Verify --> Clean: all OK
  Drift --> WriteLive: --write-live
  WriteLive --> Merge: merge .live into repo
  Merge --> Rebuild: commit + image build
  Rebuild --> Deploy
  Deploy --> Verify
  Clean --> Cutover: --cutover UNLOCKED
  Cutover --> [*]
  Drift --> Locked: cutover LOCKED
  Locked --> [*]
```

**Caption.** Drift drives a loop: capture the live delta, merge it into the repository, rebuild, deploy, re-verify. Only a clean verdict unlocks the destructive cutover, making the loop converge toward a provably lossless retirement.

## Figure 5 — Round-trip identity proven at cutover

```mermaid
flowchart LR
  LO["Live overlay content"] -->|gate: byteIdentical| RP["Repository source"]
  RP -->|rolled-out image >= reconciling commit| BK["Baked image file"]
  LO -.->|by transitivity| BK
  BK --> AR["After cutover: pod runs baked file == what it ran before"]
```

**Caption.** The clean gate proves `live == repo`; the rolled-out-image precondition assures `repo == baked`. By transitivity `live == baked`, so the code surviving deletion equals the code that was running — the bidirectional-loss property, closed.
