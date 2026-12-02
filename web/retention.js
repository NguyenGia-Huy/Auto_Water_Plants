export const DEFAULT_RETENTION_DAYS = 30;

export function formatLocalDate(input = new Date()) {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) {
    const fallback = new Date();
    return formatLocalDate(fallback);
  }
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function isValidDateString(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

export function computeRetentionCutoff(retentionDays = DEFAULT_RETENTION_DAYS, nowMs = Date.now()) {
  const days = Number.isInteger(retentionDays) && retentionDays > 0
    ? retentionDays
    : DEFAULT_RETENTION_DAYS;
  const cutoffDateObj = new Date(nowMs - days * 24 * 60 * 60 * 1000);
  return {
    retentionDays: days,
    cutoffIso: cutoffDateObj.toISOString(),
    cutoffDate: formatLocalDate(cutoffDateObj),
  };
}

export function ensureTelemetryDateSchema(database) {
  const telemetryCols = new Set(
    database.prepare("PRAGMA table_info(telemetry)").all().map((c) => c.name)
  );
  if (!telemetryCols.has("recorded_date")) {
    database.exec("ALTER TABLE telemetry ADD COLUMN recorded_date TEXT");
  }

  const controlCols = new Set(
    database.prepare("PRAGMA table_info(control_events)").all().map((c) => c.name)
  );
  if (!controlCols.has("recorded_date")) {
    database.exec("ALTER TABLE control_events ADD COLUMN recorded_date TEXT");
  }

  // Backfill recorded_date for existing rows lacking it
  const missingTelemetry = database
    .prepare("SELECT id, received_at FROM telemetry WHERE recorded_date IS NULL OR recorded_date = ''")
    .all();
  if (missingTelemetry.length > 0) {
    const updateTelemetryDate = database.prepare("UPDATE telemetry SET recorded_date = ? WHERE id = ?");
    database.exec("BEGIN");
    try {
      for (const row of missingTelemetry) {
        updateTelemetryDate.run(formatLocalDate(row.received_at), row.id);
      }
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }

  const missingControl = database
    .prepare("SELECT id, created_at FROM control_events WHERE recorded_date IS NULL OR recorded_date = ''")
    .all();
  if (missingControl.length > 0) {
    const updateControlDate = database.prepare("UPDATE control_events SET recorded_date = ? WHERE id = ?");
    database.exec("BEGIN");
    try {
      for (const row of missingControl) {
        updateControlDate.run(formatLocalDate(row.created_at), row.id);
      }
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }

  database.exec(`
    CREATE INDEX IF NOT EXISTS telemetry_date_plant
      ON telemetry (recorded_date DESC, plant_id, received_at DESC);
    CREATE INDEX IF NOT EXISTS control_events_date_plant
      ON control_events (recorded_date DESC, plant_id, created_at DESC);
  `);
}

export function pruneExpiredTelemetry(database, { retentionDays = DEFAULT_RETENTION_DAYS, nowMs = Date.now() } = {}) {
  const { cutoffIso, cutoffDate } = computeRetentionCutoff(retentionDays, nowMs);
  const telemetryRes = database
    .prepare("DELETE FROM telemetry WHERE received_at < ? OR (recorded_date IS NOT NULL AND recorded_date < ?)")
    .run(cutoffIso, cutoffDate);
  const controlRes = database
    .prepare("DELETE FROM control_events WHERE created_at < ? OR (recorded_date IS NOT NULL AND recorded_date < ?)")
    .run(cutoffIso, cutoffDate);

  return {
    retentionDays,
    cutoffIso,
    cutoffDate,
    deletedTelemetry: Number(telemetryRes.changes ?? 0),
    deletedControlEvents: Number(controlRes.changes ?? 0),
  };
}
