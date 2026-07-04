-- schema.sql — optional audit ledger for the Byte-Identity Overlay-Retirement Gate.
--
-- Stores per-row CONTENT HASHES, never bodies, so the ledger proves which
-- artifacts were equal at cutover time without carrying source or secrets.
--
-- SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Gus-IT-Commercial
-- (c) 2026 Gus IT LLC (Florida, USA).

-- One row per gate invocation.
CREATE TABLE IF NOT EXISTS gate_run (
  id                BIGSERIAL PRIMARY KEY,
  ran_at            TIMESTAMPTZ  NOT NULL DEFAULT now(),
  mode              TEXT         NOT NULL CHECK (mode IN ('verify','write-live','cutover')),
  namespace         TEXT         NOT NULL,
  deployment        TEXT         NOT NULL,
  -- reference to the image currently rolled out, to assert baked >= reconciling commit
  rolled_out_image  TEXT,
  verdict           TEXT         NOT NULL CHECK (verdict IN ('CLEAN','DRIFT')),
  cutover_unlocked  BOOLEAN      NOT NULL,
  clean_count       INTEGER      NOT NULL DEFAULT 0,
  drift_count       INTEGER      NOT NULL DEFAULT 0,
  missing_live_count INTEGER     NOT NULL DEFAULT 0,
  missing_repo_count INTEGER     NOT NULL DEFAULT 0,
  total_count       INTEGER      NOT NULL DEFAULT 0
);

-- One row per map tuple evaluated in a run.
CREATE TABLE IF NOT EXISTS gate_row (
  id            BIGSERIAL PRIMARY KEY,
  run_id        BIGINT      NOT NULL REFERENCES gate_run(id) ON DELETE CASCADE,
  configmap     TEXT        NOT NULL,
  cm_key        TEXT        NOT NULL,
  repo_source   TEXT        NOT NULL,
  overlay_class CHAR(1)     NOT NULL CHECK (overlay_class IN ('A','B')),
  status        TEXT        NOT NULL CHECK (status IN ('OK','DRIFT','MISSING_REPO','MISSING_LIVE')),
  -- hex sha-256 of the trailing-newline-normalized content; bodies are NEVER stored
  live_hash     TEXT,
  repo_hash     TEXT,
  UNIQUE (run_id, configmap, cm_key)
);

CREATE INDEX IF NOT EXISTS gate_run_ran_at_idx ON gate_run (ran_at DESC);
CREATE INDEX IF NOT EXISTS gate_row_run_idx    ON gate_row (run_id);
CREATE INDEX IF NOT EXISTS gate_row_status_idx ON gate_row (status);

-- A clean cutover is auditable as: exactly one gate_run with verdict='CLEAN'
-- and cutover_unlocked=true whose gate_rows all have status='OK' (or
-- 'MISSING_LIVE') and, for every OK row, live_hash = repo_hash.
