import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_RETENTION_DAYS,
  computeRetentionCutoff,
  formatLocalDate,
  isValidDateString,
} from "./retention.js";

const VALID_ALERT_TYPES = new Set(["dry_soil", "overwatered"]);
const DEFAULT_COOLDOWN_MS = 60 * 1000;

function toFiniteNumber(value, fallback = null) {
  if (value === null || value === undefined || value === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function classifySoilAlert(row) {
  if (!row) return null;
  if (row.soil_ok === false || row.soil_ok === 0) return null;

  const soil = toFiniteNumber(row.soil, null);
  if (soil === null) return null;

  const low = toFiniteNumber(row.low_threshold, 30);
  const high = toFiniteNumber(row.high_threshold, 60);
  const pumpOn = row.pump_on === true || row.pump_on === 1;

  if (soil < low) {
    const severity = soil <= low * 0.5 ? "critical" : "warning";
    return {
      alertType: "dry_soil",
      severity,
      soil,
      lowThreshold: low,
      highThreshold: high,
      pumpOn,
      message: `Đất khô (${soil}% < ngưỡng bật ${low}%) — Cần tưới nước.`,
    };
  }

  if (soil > high) {
    const severity = (pumpOn || soil >= Math.min(95, high + 15)) ? "critical" : "warning";
    const message = pumpOn
      ? `Đất tưới vượt ngưỡng gây úng (${soil}% > ngưỡng tắt ${high}%, máy bơm vẫn đang bật!).`
      : `Đất vượt ngưỡng ẩm gây úng (${soil}% > ngưỡng tắt ${high}%).`;
    return {
      alertType: "overwatered",
      severity,
      soil,
      lowThreshold: low,
      highThreshold: high,
      pumpOn,
      message,
    };
  }

  return null;
}

function formatAlertRow(row) {
  return {
    id: row.id,
    plantId: row.plant_id,
    recordedDate: row.recorded_date,
    createdAt: row.created_at,
    alertType: row.alert_type,
    severity: row.severity,
    soil: row.soil,
    lowThreshold: row.low_threshold,
    highThreshold: row.high_threshold,
    pumpOn: row.pump_on === null ? null : Boolean(row.pump_on),
    message: row.message,
  };
}

export function createAlertStore({
  filePath,
  retentionDays = DEFAULT_RETENTION_DAYS,
  cooldownMs = DEFAULT_COOLDOWN_MS,
  now = () => Date.now(),
} = {}) {
  if (typeof filePath !== "string" || !filePath.trim()) {
    throw new Error("filePath is required for soil alerts database");
  }

  mkdirSync(dirname(filePath), { recursive: true });
  const db = new DatabaseSync(filePath);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA synchronous = NORMAL");
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec(`
    CREATE TABLE IF NOT EXISTS soil_alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      plant_id TEXT NOT NULL,
      recorded_date TEXT NOT NULL,
      created_at TEXT NOT NULL,
      alert_type TEXT NOT NULL CHECK (alert_type IN ('dry_soil', 'overwatered')),
      severity TEXT NOT NULL DEFAULT 'warning' CHECK (severity IN ('warning', 'critical')),
      soil REAL NOT NULL,
      low_threshold REAL,
      high_threshold REAL,
      pump_on INTEGER,
      message TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS soil_alerts_date_plant
      ON soil_alerts (recorded_date DESC, plant_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS soil_alerts_type_created
      ON soil_alerts (alert_type, created_at DESC);
  `);

  const insertAlertStmt = db.prepare(`
    INSERT INTO soil_alerts (
      plant_id, recorded_date, created_at, alert_type, severity,
      soil, low_threshold, high_threshold, pump_on, message
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const selectLatestByPlantStmt = db.prepare(`
    SELECT id, alert_type, created_at FROM soil_alerts
    WHERE plant_id = ?
    ORDER BY created_at DESC, id DESC
    LIMIT 1
  `);

  const countAllStmt = db.prepare("SELECT COUNT(*) AS count FROM soil_alerts");
  const deleteExpiredStmt = db.prepare(
    "DELETE FROM soil_alerts WHERE created_at < ? OR recorded_date < ?"
  );

  function pruneExpired(nowMs = now()) {
    const { cutoffIso, cutoffDate } = computeRetentionCutoff(retentionDays, nowMs);
    const res = deleteExpiredStmt.run(cutoffIso, cutoffDate);
    return {
      retentionDays,
      cutoffIso,
      cutoffDate,
      deletedAlerts: Number(res.changes ?? 0),
    };
  }

  function maybeRecordFromTelemetry(telemetryRow, timestampOverride = null) {
    const classified = classifySoilAlert(telemetryRow);
    if (!classified) {
      return { recorded: false, reason: "normal" };
    }

    const plantId = String(telemetryRow.plant_id ?? telemetryRow.plantId ?? "").trim();
    if (!plantId) {
      return { recorded: false, reason: "missing_plant_id" };
    }

    const eventDateObj = timestampOverride
      ? new Date(timestampOverride)
      : telemetryRow.received_at
        ? new Date(telemetryRow.received_at)
        : new Date(now());
    const eventMs = Number.isNaN(eventDateObj.getTime()) ? now() : eventDateObj.getTime();
    const createdAt = new Date(eventMs).toISOString();
    const recordedDate = formatLocalDate(eventMs);

    const previous = selectLatestByPlantStmt.get(plantId);
    if (previous && previous.alert_type === classified.alertType) {
      const prevMs = Date.parse(previous.created_at);
      if (Number.isFinite(prevMs) && eventMs - prevMs < cooldownMs) {
        return { recorded: false, reason: "cooldown_active" };
      }
    }

    const res = insertAlertStmt.run(
      plantId,
      recordedDate,
      createdAt,
      classified.alertType,
      classified.severity,
      classified.soil,
      classified.lowThreshold,
      classified.highThreshold,
      classified.pumpOn ? 1 : 0,
      classified.message
    );

    return {
      recorded: true,
      alert: {
        id: Number(res.lastInsertRowid),
        plantId,
        recordedDate,
        createdAt,
        ...classified,
      },
    };
  }

  function backfillIfEmpty(telemetryRows) {
    const { count } = countAllStmt.get();
    if (count > 0 || !Array.isArray(telemetryRows) || telemetryRows.length === 0) {
      return 0;
    }
    let inserted = 0;
    db.exec("BEGIN");
    try {
      for (const row of telemetryRows) {
        const result = maybeRecordFromTelemetry(row, row.received_at);
        if (result.recorded) inserted += 1;
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return inserted;
  }

  function listAlerts({ plantId = null, date = null, alertType = null, limit = 100 } = {}) {
    const safeLimit = Number.isInteger(limit) && limit >= 1 && limit <= 500 ? limit : 100;
    const conditions = [];
    const params = [];

    if (plantId) {
      conditions.push("plant_id = ?");
      params.push(plantId);
    }
    if (date && isValidDateString(date)) {
      conditions.push("recorded_date = ?");
      params.push(date);
    }
    if (alertType && VALID_ALERT_TYPES.has(alertType)) {
      conditions.push("alert_type = ?");
      params.push(alertType);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const sql = `
      SELECT * FROM soil_alerts
      ${where}
      ORDER BY created_at DESC, id DESC
      LIMIT ?
    `;
    return db.prepare(sql).all(...params, safeLimit).map(formatAlertRow);
  }

  function getSummary({ plantId = null } = {}) {
    const where = plantId ? "WHERE plant_id = ?" : "";
    const params = plantId ? [plantId] : [];

    const totals = db.prepare(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN alert_type = 'dry_soil' THEN 1 ELSE 0 END) AS dry_count,
        SUM(CASE WHEN alert_type = 'overwatered' THEN 1 ELSE 0 END) AS overwatered_count
      FROM soil_alerts
      ${where}
    `).get(...params);

    const dailyCounts = db.prepare(`
      SELECT
        recorded_date AS date,
        COUNT(*) AS total,
        SUM(CASE WHEN alert_type = 'dry_soil' THEN 1 ELSE 0 END) AS dry_count,
        SUM(CASE WHEN alert_type = 'overwatered' THEN 1 ELSE 0 END) AS overwatered_count
      FROM soil_alerts
      ${where}
      GROUP BY recorded_date
      ORDER BY recorded_date DESC
    `).all(...params).map((row) => ({
      date: row.date,
      total: Number(row.total ?? 0),
      dryCount: Number(row.dry_count ?? 0),
      overwateredCount: Number(row.overwatered_count ?? 0),
    }));

    return {
      filePath,
      retentionDays,
      totalAlerts: Number(totals?.total ?? 0),
      dryCount: Number(totals?.dry_count ?? 0),
      overwateredCount: Number(totals?.overwatered_count ?? 0),
      dailyCounts,
    };
  }

  pruneExpired();

  return {
    filePath,
    retentionDays,
    pruneExpired,
    maybeRecordFromTelemetry,
    backfillIfEmpty,
    listAlerts,
    getSummary,
    close: () => db.close(),
  };
}
