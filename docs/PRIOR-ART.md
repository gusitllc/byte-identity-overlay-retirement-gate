# Prior Art and Novelty Delta

This note situates the Byte-Identity Overlay-Retirement Gate against real, citable prior art and states the honest novelty nub. It is written to pre-empt the most likely reduction — "this is just diff before delete" — by identifying the specific claim elements that survive that reduction.

## Real references

- **Kubernetes ConfigMap `subPath` mount semantics.** Kubernetes documentation, *Configure a Pod to Use a ConfigMap* and *Volumes → subPath*. Establishes that a `subPath` mount targets a single path and that ConfigMap updates are *not* propagated to `subPath` mounts (they are effectively frozen at mount time) — the exact property that makes overlays shadow baked files and image rebuilds no-ops.
- **Argo CD.** Argo Project. Declarative GitOps continuous delivery; its "drift detection" compares live *resource manifests* against Git-declared manifests and can auto-sync/prune. Cited as the closest "drift" tool and as an example of a system that would *cause* the regression this gate prevents (a prune/sync that deletes the ConfigMap).
- **Flux CD.** CNCF. GitOps reconciler with the same manifest-level drift model.
- **`kubectl diff` and Server-Side Apply.** Kubernetes. Compares an about-to-apply configuration against the live object; resource-level, not overlay-value-vs-repo-file.
- **Open Policy Agent / Gatekeeper and Kyverno.** CNCF. Admission-time policy on resources; no model of proving equality before removing a shadowing mount.
- **GNU `diffutils` and `git diff`.** Two-way textual comparison; the primitive the gate's byte comparison generalizes, but blind to the cluster, to the `data`/`binaryData` duality, and to per-class destructive-step gating.
- **Syft/Grype, Trivy, SBOM tooling.** Reason about image contents; blind to what a live mount overlays on top of the image.
- **The Strangler Fig pattern (Fowler).** Incremental migration by shadowing old paths with new ones; relevant background for the loader-precedence (Group A) situation, but says nothing about proving a shadowing mount safe to delete.

## Delta table

| Reference | Compares | Cluster-aware live dump | Baked-image reasoning (3-way) | Per-class semantics | Gates a destructive mount removal | Bidirectional-loss proof |
|---|---|---|---|---|---|---|
| `git diff` / `diffutils` | file vs file | no | no | no | no | no |
| `kubectl diff` / SSA | manifest vs live object | resource only | no | no | no | no |
| Argo CD / Flux | live manifest vs Git | resource only | no | no | no (can cause it) | no |
| OPA/Kyverno | resource vs policy | no | no | no | no | no |
| SBOM/image scanners | image contents | no | image only | no | no | no |
| **This disclosure** | **live-overlay vs repo, with baked-image** | **yes (data+binaryData)** | **yes** | **yes (A/B)** | **yes (fail-closed)** | **yes** |

## The honest novelty nub

It is not novel to compare a file against a repository copy, and it is not novel to delete a Kubernetes ConfigMap and restart a pod. Reduced far enough, any drift check "diffs before acting."

What is novel — and what the claims are built on — is the *combination* that survives that reduction:

1. **Three-way reasoning** (live overlay, baked image, repository) that certifies a *round-trip identity* (`live == repo == baked`), so the artifact surviving deletion is proven equal to the running one. A two-way diff structurally cannot do this.
2. **A per-class classification table** (`A` loader-precedence-shadowed vs. `B` subPath-authoritative) that encodes *why* an overlay shadows and thereby *what proof suffices*, letting one gate correctly retire a heterogeneous overlay population.
3. **The bidirectional-loss argument** as an explicit safety property, with the gate as its fail-closed enforcement: overlay creation was lossy forward (rebuilds became no-ops), deletion is lossy backward (baked code replaces live), and a clean byte-identity gate closes both at once.
4. **Deriving the destructive delete-set from the same canonical table** that drives verification, eliminating verified-but-not-deleted and deleted-but-not-verified mismatches.
5. **Representation-agnostic live extraction and newline-insensitive equality** tuned to ConfigMap round-trip behavior, so cosmetic re-serialization is not mistaken for drift.

No cited reference performs a three-way, per-class, bidirectionally-lossless byte-identity proof that gates the destructive retirement of a file-shadowing mount. That specific composition is the disclosed invention, and it is hereby placed in the public domain as prior art.
