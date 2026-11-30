import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CSV_COLUMNS,
  createCsvLogger,
  escapeCsvCell,
  formatCsvDocument,
  isWithinScheduleWindow,
  normalizeCsvConfig,
} from "./csv_logger.js";

function makeTelemetryRow(overrides = {}) {
  return {
    received_at: "2026-11-30T10:00:00.000Z",
    plant_id: "1",
    soil: 42.5,
    soil_raw: 2435,
    soil_status: "moist",
    soil_ok: 1,
    soil_real: 1,
    temp: null,
    humidity: 55,
    dht_ok: 1,
    water_ok: 1,
    pump_on: 0,
    pump_gpio_ok: 1,
    oled_ok: 1,
    mode: "auto",
    low_threshold: 30,
    high_threshold: 60,
    alerts: 0,
    ...overrides,
  };
}

test("escapes CSV cells and formats CSV document with header", () => {
  assert.equal(escapeCsvCell(null), "");
  assert.equal(escapeCsvCell("plain"), "plain");
  assert.equal(escapeCsvCell('a, "b"\nc'), '"a, ""b""\nc"');

  const doc = formatCsvDocument([makeTelemetryRow()]);
  const lines = doc.trim().split("\n");
  assert.equal(lines.length, 2);
  assert.equal(lines[0], CSV_COLUMNS.join(","));
  assert.match(lines[1], /^2026-11-30T10:00:00\.000Z,1,42\.5,2435,moist,/);
});

test("evaluates normal and overnight schedule windows", () => {
  const morning = new Date(2026, 10, 30, 8, 30, 0);
  const night = new Date(2026, 10, 30, 23, 15, 0);

  assert.equal(isWithinScheduleWindow(morning, "", ""), true);
  assert.equal(isWithinScheduleWindow(morning, "08:00", "18:00"), true);
  assert.equal(isWithinScheduleWindow(night, "08:00", "18:00"), false);
  assert.equal(isWithinScheduleWindow(night, "22:00", "06:00"), true);
  assert.equal(isWithinScheduleWindow(morning, "22:00", "06:00"), false);
});

test("validates CSV config bounds and formats", () => {
  assert.deepEqual(
    normalizeCsvConfig({ enabled: true, intervalSeconds: 30, plantId: "1", startTime: "07:00", endTime: "21:30" }),
    { enabled: true, intervalSeconds: 30, plantId: "1", startTime: "07:00", endTime: "21:30" }
  );
  assert.throws(() => normalizeCsvConfig({ intervalSeconds: -1 }), /Chu kỳ lưu/);
  assert.throws(() => normalizeCsvConfig({ intervalSeconds: 1.5 }), /Chu kỳ lưu/);
  assert.throws(() => normalizeCsvConfig({ startTime: "25:00" }), /HH:MM/);
  assert.throws(() => normalizeCsvConfig({ plantId: "../bad" }), /plantId/);
});

test("records telemetry according to enabled state, interval, plant filter, and schedule", () => {
  const dir = mkdtempSync(join(tmpdir(), "plant-csv-test-"));
  const filePath = join(dir, "plant-data.csv");

  try {
    const logger = createCsvLogger({ filePath });
    const t0 = new Date(2026, 10, 30, 10, 0, 0);

    // Disabled by default
    assert.equal(logger.maybeRecordTelemetry(makeTelemetryRow(), t0).reason, "disabled");
    assert.equal(logger.getStatus(t0).rowCount, 0);

    // Enable with 10-second interval, plant 1, schedule 09:00-17:00
    logger.updateConfig({
      enabled: true,
      intervalSeconds: 10,
      plantId: "1",
      startTime: "09:00",
      endTime: "17:00",
    });

    // Different plant is filtered
    assert.equal(
      logger.maybeRecordTelemetry(makeTelemetryRow({ plant_id: "2" }), t0).reason,
      "plant_filtered"
    );

    // First matching row is saved
    assert.equal(logger.maybeRecordTelemetry(makeTelemetryRow(), t0).saved, true);
    assert.equal(logger.getStatus(t0).rowCount, 1);

    // Within interval (5s later) is skipped
    const t5 = new Date(t0.getTime() + 5000);
    assert.equal(
      logger.maybeRecordTelemetry(makeTelemetryRow({ soil: 41 }), t5).reason,
      "interval_not_elapsed"
    );

    // After interval (10s later) is saved
    const t10 = new Date(t0.getTime() + 10000);
    assert.equal(logger.maybeRecordTelemetry(makeTelemetryRow({ soil: 40 }), t10).saved, true);
    assert.equal(logger.getStatus(t10).rowCount, 2);

    // Outside schedule window is skipped
    const tNight = new Date(2026, 10, 30, 20, 0, 0);
    assert.equal(
      logger.maybeRecordTelemetry(makeTelemetryRow({ soil: 39 }), tNight).reason,
      "outside_schedule"
    );

    // Manual append works regardless of schedule/interval
    logger.appendRow(makeTelemetryRow({ soil: 38 }), tNight);
    assert.equal(logger.getStatus(tNight).rowCount, 3);

    const content = readFileSync(filePath, "utf8").trim().split("\n");
    assert.equal(content.length, 4); // 1 header + 3 rows

    // Reloading logger from existing file preserves rowCount
    const reloaded = createCsvLogger({ filePath });
    assert.equal(reloaded.getStatus().rowCount, 3);

    // Clear resets to header only
    reloaded.clearFile();
    assert.equal(reloaded.getStatus().rowCount, 0);
    assert.equal(readFileSync(filePath, "utf8"), `${CSV_COLUMNS.join(",")}\n`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
