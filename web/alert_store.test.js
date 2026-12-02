import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { classifySoilAlert, createAlertStore } from "./alert_store.js";
import { ensureTelemetryDateSchema, formatLocalDate, pruneExpiredTelemetry } from "./retention.js";

test("classifies dry soil and overwatered soil alerts accurately", () => {
  const dry = classifySoilAlert({ soil: 22, soil_ok: 1, low_threshold: 30, high_threshold: 60, pump_on: 0 });
  assert.equal(dry?.alertType, "dry_soil");
  assert.equal(dry?.severity, "warning");

  const veryDry = classifySoilAlert({ soil: 10, soil_ok: 1, low_threshold: 30, high_threshold: 60, pump_on: 0 });
  assert.equal(veryDry?.alertType, "dry_soil");
  assert.equal(veryDry?.severity, "critical");

  // Normal range (30..60 inclusive) produces no alert
  assert.equal(classifySoilAlert({ soil: 30, soil_ok: 1, low_threshold: 30, high_threshold: 60, pump_on: 0 }), null);
  assert.equal(classifySoilAlert({ soil: 45, soil_ok: 1, low_threshold: 30, high_threshold: 60, pump_on: 0 }), null);
  assert.equal(classifySoilAlert({ soil: 60, soil_ok: 1, low_threshold: 30, high_threshold: 60, pump_on: 0 }), null);

  // Exceeding high_threshold triggers overwatered alert
  const overwatered = classifySoilAlert({ soil: 68, soil_ok: 1, low_threshold: 30, high_threshold: 60, pump_on: 0 });
  assert.equal(overwatered?.alertType, "overwatered");
  assert.equal(overwatered?.severity, "warning");

  const overwateredPumpOn = classifySoilAlert({ soil: 65, soil_ok: 1, low_threshold: 30, high_threshold: 60, pump_on: 1 });
  assert.equal(overwateredPumpOn?.alertType, "overwatered");
  assert.equal(overwateredPumpOn?.severity, "critical");
  assert.match(overwateredPumpOn?.message ?? "", /vượt ngưỡng gây úng/);

  // Sensor error does not produce dry/overwatered alert
  assert.equal(classifySoilAlert({ soil: 5, soil_ok: 0, low_threshold: 30, high_threshold: 60 }), null);
});

test("stores telemetry by date and automatically deletes records older than 30 days", () => {
  const dir = mkdtempSync(join(tmpdir(), "awp-retention-test-"));
  const dbPath = join(dir, "plant-data.sqlite");

  try {
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE telemetry (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        plant_id TEXT NOT NULL,
        received_at TEXT NOT NULL,
        soil REAL
      );
      CREATE TABLE control_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        plant_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        source TEXT NOT NULL,
        command TEXT NOT NULL,
        payload TEXT NOT NULL
      );
    `);

    const nowMs = Date.parse("2026-12-02T08:00:00.000Z");
    const old35Days = new Date(nowMs - 35 * 86400_000).toISOString();
    const recent5Days = new Date(nowMs - 5 * 86400_000).toISOString();

    db.prepare("INSERT INTO telemetry (plant_id, received_at, soil) VALUES (?, ?, ?)").run("1", old35Days, 25);
    db.prepare("INSERT INTO telemetry (plant_id, received_at, soil) VALUES (?, ?, ?)").run("1", recent5Days, 48);
    db.prepare("INSERT INTO control_events (plant_id, created_at, source, command, payload) VALUES (?, ?, 'web-auto', 'pump', 'on')").run("1", old35Days);
    db.prepare("INSERT INTO control_events (plant_id, created_at, source, command, payload) VALUES (?, ?, 'web-auto', 'pump', 'off')").run("1", recent5Days);

    ensureTelemetryDateSchema(db);
    const backfilled = db.prepare("SELECT recorded_date FROM telemetry ORDER BY id ASC").all();
    assert.equal(backfilled[0].recorded_date, formatLocalDate(old35Days));
    assert.equal(backfilled[1].recorded_date, formatLocalDate(recent5Days));

    const pruned = pruneExpiredTelemetry(db, { retentionDays: 30, nowMs });
    assert.equal(pruned.deletedTelemetry, 1);
    assert.equal(pruned.deletedControlEvents, 1);

    const remaining = db.prepare("SELECT soil FROM telemetry").all();
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].soil, 48);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("records dry/overwatered alerts in separate SQLite DB with cooldown and 30-day pruning", () => {
  const dir = mkdtempSync(join(tmpdir(), "awp-alerts-test-"));
  const alertsDbPath = join(dir, "soil-alerts.sqlite");
  let currentTime = Date.parse("2026-12-02T08:00:00.000Z");

  try {
    const store = createAlertStore({
      filePath: alertsDbPath,
      retentionDays: 30,
      cooldownMs: 60_000,
      now: () => currentTime,
    });

    // Old alert (40 days ago)
    const oldIso = new Date(currentTime - 40 * 86400_000).toISOString();
    assert.equal(
      store.maybeRecordFromTelemetry({
        plant_id: "1",
        received_at: oldIso,
        soil: 18,
        soil_ok: 1,
        low_threshold: 30,
        high_threshold: 60,
        pump_on: 0,
      }).recorded,
      true
    );

    // Recent dry alert
    const t1 = new Date(currentTime - 120_000).toISOString();
    assert.equal(
      store.maybeRecordFromTelemetry({
        plant_id: "1",
        received_at: t1,
        soil: 21,
        soil_ok: 1,
        low_threshold: 30,
        high_threshold: 60,
        pump_on: 0,
      }).recorded,
      true
    );

    // Duplicate dry alert 10s later is suppressed by cooldown
    const t2 = new Date(currentTime - 110_000).toISOString();
    assert.equal(
      store.maybeRecordFromTelemetry({
        plant_id: "1",
        received_at: t2,
        soil: 20,
        soil_ok: 1,
        low_threshold: 30,
        high_threshold: 60,
        pump_on: 0,
      }).reason,
      "cooldown_active"
    );

    // Transition to overwatered records immediately even within 60s
    const t3 = new Date(currentTime - 100_000).toISOString();
    assert.equal(
      store.maybeRecordFromTelemetry({
        plant_id: "1",
        received_at: t3,
        soil: 78,
        soil_ok: 1,
        low_threshold: 30,
        high_threshold: 60,
        pump_on: 1,
      }).recorded,
      true
    );

    // Prune deletes the 40-day-old alert, keeps recent dry + overwatered
    const pruned = store.pruneExpired(currentTime);
    assert.equal(pruned.deletedAlerts, 1);

    const summary = store.getSummary({ plantId: "1" });
    assert.equal(summary.totalAlerts, 2);
    assert.equal(summary.dryCount, 1);
    assert.equal(summary.overwateredCount, 1);

    const overwateredOnly = store.listAlerts({ plantId: "1", alertType: "overwatered" });
    assert.equal(overwateredOnly.length, 1);
    assert.equal(overwateredOnly[0].soil, 78);

    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
