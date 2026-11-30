import "dotenv/config";
import { timingSafeEqual } from "node:crypto";
import express from "express";
import mqtt from "mqtt";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { classifySoilStatus, evaluateAutoPumpFromDb } from "./auto_control.js";
import { createMqttCommand } from "./commands.js";
import { createCsvLogger, formatCsvDocument } from "./csv_logger.js";
import { parseTelemetry } from "./telemetry.js";

const webDirectory = dirname(fileURLToPath(import.meta.url));
const databasePath = resolve(webDirectory, process.env.DATABASE_PATH ?? "./data/plant-data.sqlite");
const csvPath = resolve(webDirectory, process.env.CSV_PATH ?? "./data/plant-data.csv");
const port = Number(process.env.PORT ?? 3000);
const mqttUrl = process.env.MQTT_URL ?? "mqtt://172.172.12.24:1883";
const mqttTopic = process.env.MQTT_TOPIC ?? "plant/+/telemetry";
const controlToken = process.env.CONTROL_TOKEN ?? "";

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be an integer between 1 and 65535");
}

mkdirSync(dirname(databasePath), { recursive: true });

const database = new DatabaseSync(databasePath);
database.exec("PRAGMA journal_mode = WAL");
database.exec("PRAGMA synchronous = NORMAL");
database.exec("PRAGMA busy_timeout = 5000");
database.exec(`
  CREATE TABLE IF NOT EXISTS telemetry (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    plant_id TEXT NOT NULL,
    received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    soil REAL,
    soil_raw INTEGER,
    soil_init_ok INTEGER,
    soil_ok INTEGER,
    soil_real INTEGER,
    soil_status TEXT,
    temp REAL,
    humidity REAL,
    dht_ok INTEGER,
    water_ok INTEGER,
    pump_on INTEGER,
    pump_gpio_ok INTEGER,
    oled_ok INTEGER,
    mode TEXT,
    low_threshold REAL,
    high_threshold REAL,
    alerts INTEGER
  );
  CREATE INDEX IF NOT EXISTS telemetry_plant_received
    ON telemetry (plant_id, received_at DESC);
  CREATE TABLE IF NOT EXISTS control_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    plant_id TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    source TEXT NOT NULL,
    command TEXT NOT NULL,
    payload TEXT NOT NULL,
    soil REAL,
    soil_status TEXT,
    reason TEXT
  );
  CREATE INDEX IF NOT EXISTS control_events_plant_created
    ON control_events (plant_id, created_at DESC);
  CREATE TABLE IF NOT EXISTS csv_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    enabled INTEGER NOT NULL DEFAULT 0,
    interval_seconds INTEGER NOT NULL DEFAULT 10,
    plant_id TEXT NOT NULL DEFAULT '',
    start_time TEXT NOT NULL DEFAULT '',
    end_time TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );
`);

const telemetryColumns = new Set(
  database.prepare("PRAGMA table_info(telemetry)").all().map((column) => column.name)
);
for (const [name, type] of [
  ["soil_raw", "INTEGER"],
  ["soil_init_ok", "INTEGER"],
  ["soil_ok", "INTEGER"],
  ["soil_real", "INTEGER"],
  ["soil_status", "TEXT"],
  ["dht_ok", "INTEGER"],
  ["pump_gpio_ok", "INTEGER"],
  ["oled_ok", "INTEGER"],
]) {
  if (!telemetryColumns.has(name)) {
    database.exec(`ALTER TABLE telemetry ADD COLUMN ${name} ${type}`);
  }
}

const insertTelemetry = database.prepare(`
  INSERT INTO telemetry (
    plant_id, soil, soil_raw, soil_init_ok, soil_ok, soil_real, soil_status, temp, humidity,
    dht_ok, water_ok, pump_on, pump_gpio_ok, oled_ok, mode, low_threshold, high_threshold, alerts
  ) VALUES (
    ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
  )
`);

const selectLatestTelemetryByPlant = database.prepare(`
  SELECT * FROM telemetry WHERE plant_id = ? ORDER BY received_at DESC, id DESC LIMIT 1
`);

const selectLatestTelemetryAll = database.prepare(`
  SELECT * FROM telemetry ORDER BY received_at DESC, id DESC LIMIT 1
`);

const selectTelemetryHistoryByPlant = database.prepare(`
  SELECT * FROM (
    SELECT * FROM telemetry WHERE plant_id = ? ORDER BY received_at DESC, id DESC LIMIT ?
  ) ORDER BY received_at ASC, id ASC
`);

const selectTelemetryHistoryAll = database.prepare(`
  SELECT * FROM (
    SELECT * FROM telemetry ORDER BY received_at DESC, id DESC LIMIT ?
  ) ORDER BY received_at ASC, id ASC
`);

const selectControlHistoryByPlant = database.prepare(`
  SELECT * FROM control_events WHERE plant_id = ? ORDER BY created_at DESC, id DESC LIMIT ?
`);

const selectControlHistoryAll = database.prepare(`
  SELECT * FROM control_events ORDER BY created_at DESC, id DESC LIMIT ?
`);

const insertControlEvent = database.prepare(`
  INSERT INTO control_events (
    plant_id, source, command, payload, soil, soil_status, reason
  ) VALUES (
    ?, ?, ?, ?, ?, ?, ?
  )
`);

const selectCsvSettings = database.prepare(`
  SELECT enabled, interval_seconds, plant_id, start_time, end_time
  FROM csv_settings WHERE id = 1
`);

const upsertCsvSettings = database.prepare(`
  INSERT INTO csv_settings (id, enabled, interval_seconds, plant_id, start_time, end_time, updated_at)
  VALUES (1, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(id) DO UPDATE SET
    enabled = excluded.enabled,
    interval_seconds = excluded.interval_seconds,
    plant_id = excluded.plant_id,
    start_time = excluded.start_time,
    end_time = excluded.end_time,
    updated_at = excluded.updated_at
`);

const selectAllTelemetryForExport = database.prepare(`
  SELECT * FROM telemetry ORDER BY received_at ASC, id ASC
`);

const selectPlantTelemetryForExport = database.prepare(`
  SELECT * FROM telemetry WHERE plant_id = ? ORDER BY received_at ASC, id ASC
`);

const savedCsvSettingsRow = selectCsvSettings.get();
const csvLogger = createCsvLogger({
  filePath: csvPath,
  initialConfig: savedCsvSettingsRow
    ? {
        enabled: Boolean(savedCsvSettingsRow.enabled),
        intervalSeconds: savedCsvSettingsRow.interval_seconds,
        plantId: savedCsvSettingsRow.plant_id,
        startTime: savedCsvSettingsRow.start_time,
        endTime: savedCsvSettingsRow.end_time,
      }
    : undefined,
});

const mqttClient = mqtt.connect(mqttUrl, {
  username: process.env.MQTT_USERNAME || undefined,
  password: process.env.MQTT_PASSWORD || undefined,
  clientId: `plant-dashboard-${process.pid}`,
  reconnectPeriod: 5000,
});
const deviceStatuses = new Map();
const lastAutoDecisions = new Map();

function evaluatePlantFromDatabase(plantId) {
  const latestRow = selectLatestTelemetryByPlant.get(plantId);
  const decision = evaluateAutoPumpFromDb(latestRow, {
    deviceStatus: deviceStatuses.get(plantId) ?? null,
  });
  lastAutoDecisions.set(plantId, {
    checkedAt: new Date().toISOString(),
    soil: latestRow?.soil ?? null,
    soilStatus: decision.soilStatus,
    desiredPump: decision.desiredPump,
    shouldSend: decision.shouldSend,
    reason: decision.reason,
    commandPayload: decision.command?.payload ?? null,
  });

  if (!decision.shouldSend || !decision.command || !mqttClient.connected) {
    return;
  }

  const { topic, payload } = decision.command;
  mqttClient.publish(topic, payload, { qos: 1, retain: false }, (error) => {
    if (error) {
      console.error(`[auto] failed to publish ${topic}=${payload}:`, error.message);
      return;
    }
    insertControlEvent.run(
      plantId,
      "web-auto",
      "pump",
      payload,
      latestRow.soil,
      decision.soilStatus,
      decision.reason
    );
    console.info(
      `[auto] checked DB plant ${plantId}: soil=${latestRow.soil}% (${decision.soilStatus}) -> sent ${topic}=${payload} (${decision.reason})`
    );
  });
}

mqttClient.on("connect", () => {
  console.info(`[mqtt] connected to ${mqttUrl}`);
  mqttClient.subscribe(mqttTopic, { qos: 1 }, (error) => {
    if (error) {
      console.error(`[mqtt] failed to subscribe to ${mqttTopic}:`, error.message);
      return;
    }
    console.info(`[mqtt] subscribed to ${mqttTopic}`);
  });
  mqttClient.subscribe("plant/+/status", { qos: 1 }, (error) => {
    if (error) console.error("[mqtt] failed to subscribe to plant status:", error.message);
  });
});

mqttClient.on("reconnect", () => console.info("[mqtt] reconnecting"));
mqttClient.on("error", (error) => console.error("[mqtt] connection error:", error.message));
mqttClient.on("message", (topic, payload) => {
  const statusMatch = /^plant\/([^/]+)\/status$/.exec(topic);
  if (statusMatch) {
    const status = payload.toString("utf8");
    if (status === "online" || status === "offline") {
      deviceStatuses.set(statusMatch[1], status);
      if (status === "online") {
        evaluatePlantFromDatabase(statusMatch[1]);
      }
    } else {
      console.warn(`[mqtt] ignored invalid device status on ${topic}`);
    }
    return;
  }

  try {
    const telemetry = parseTelemetry(topic, payload);
    const soilStatus = telemetry.soilStatus ?? classifySoilStatus(
      telemetry.soil,
      telemetry.soilOk,
      telemetry.lowThreshold,
      telemetry.highThreshold
    );
    insertTelemetry.run(
      telemetry.plantId,
      telemetry.soil,
      telemetry.soilRaw,
      telemetry.soilInitOk === null ? null : Number(telemetry.soilInitOk),
      telemetry.soilOk === null ? null : Number(telemetry.soilOk),
      telemetry.soilReal === null ? null : Number(telemetry.soilReal),
      soilStatus,
      telemetry.temp,
      telemetry.humidity,
      telemetry.dhtOk === null ? null : Number(telemetry.dhtOk),
      telemetry.waterOk === null ? null : Number(telemetry.waterOk),
      telemetry.pumpOn === null ? null : Number(telemetry.pumpOn),
      telemetry.pumpGpioOk === null ? null : Number(telemetry.pumpGpioOk),
      telemetry.oledOk === null ? null : Number(telemetry.oledOk),
      telemetry.mode,
      telemetry.lowThreshold,
      telemetry.highThreshold,
      telemetry.alerts
    );
    if (process.env.DEBUG_TELEMETRY === "1") {
      console.info(`[db] saved telemetry for plant ${telemetry.plantId} (soil=${telemetry.soil}%, status=${soilStatus})`);
    }
    const insertedRow = selectLatestTelemetryByPlant.get(telemetry.plantId);
    if (insertedRow) {
      csvLogger.maybeRecordTelemetry(insertedRow);
    }
    evaluatePlantFromDatabase(telemetry.plantId);
  } catch (error) {
    console.error(`[mqtt] ignored message on ${topic}:`, error.message);
  }
});

function apiTelemetry(row) {
  if (!row) return null;
  const soilOk = row.soil_ok === null ? null : Boolean(row.soil_ok);
  return {
    ...row,
    soil_ok: soilOk,
    soil_init_ok: row.soil_init_ok === null ? null : Boolean(row.soil_init_ok),
    soil_real: row.soil_real === null ? null : Boolean(row.soil_real),
    soil_status: row.soil_status ?? classifySoilStatus(
      row.soil,
      soilOk,
      row.low_threshold,
      row.high_threshold
    ),
    dht_ok: row.dht_ok === null ? null : Boolean(row.dht_ok),
    water_ok: row.water_ok === null ? null : Boolean(row.water_ok),
    pump_on: row.pump_on === null ? null : Boolean(row.pump_on),
    pump_gpio_ok: row.pump_gpio_ok === null ? null : Boolean(row.pump_gpio_ok),
    oled_ok: row.oled_ok === null ? null : Boolean(row.oled_ok),
  };
}

const app = express();
app.disable("x-powered-by");
app.use(express.static(resolve(webDirectory, "public")));

app.get("/api/telemetry/latest", (request, response, next) => {
  try {
    const plantId = typeof request.query.plantId === "string" ? request.query.plantId : null;
    const row = plantId
      ? selectLatestTelemetryByPlant.get(plantId)
      : selectLatestTelemetryAll.get();
    response.json(apiTelemetry(row));
  } catch (error) {
    next(error);
  }
});

app.get("/api/telemetry/history", (request, response, next) => {
  try {
    const requestedLimit = Number.parseInt(request.query.limit ?? "100", 10);
    if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 500) {
      response.status(400).json({ error: "limit must be an integer from 1 to 500" });
      return;
    }

    const plantId = typeof request.query.plantId === "string" ? request.query.plantId : null;
    const rows = plantId
      ? selectTelemetryHistoryByPlant.all(plantId, requestedLimit)
      : selectTelemetryHistoryAll.all(requestedLimit);
    response.json(rows.map(apiTelemetry));
  } catch (error) {
    next(error);
  }
});

app.get("/api/status", (request, response) => {
  const plantId = typeof request.query.plantId === "string" ? request.query.plantId : null;
  response.json({
    mqttConnected: mqttClient.connected,
    topic: mqttTopic,
    plantId,
    deviceStatus: plantId ? deviceStatuses.get(plantId) ?? null : null,
    autoDecision: plantId ? lastAutoDecisions.get(plantId) ?? null : null,
  });
});

app.get("/api/control/history", (request, response, next) => {
  try {
    const requestedLimit = Number.parseInt(request.query.limit ?? "20", 10);
    if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 100) {
      response.status(400).json({ error: "limit must be an integer from 1 to 100" });
      return;
    }
    const plantId = typeof request.query.plantId === "string" ? request.query.plantId : null;
    const rows = plantId
      ? selectControlHistoryByPlant.all(plantId, requestedLimit)
      : selectControlHistoryAll.all(requestedLimit);
    response.json(rows);
  } catch (error) {
    next(error);
  }
});

app.get("/api/csv/status", (_request, response) => {
  response.json({
    ...csvLogger.getStatus(),
    authRequired: Boolean(controlToken),
  });
});

app.get("/api/csv/download", (request, response, next) => {
  try {
    const source = request.query.source === "db" ? "db" : "file";
    const plantId = typeof request.query.plantId === "string" && request.query.plantId.trim()
      ? request.query.plantId.trim()
      : null;

    if (plantId && !/^[A-Za-z0-9_-]{1,32}$/.test(plantId)) {
      response.status(400).json({ error: "plantId không hợp lệ" });
      return;
    }

    if (source === "db") {
      const rows = plantId
        ? selectPlantTelemetryForExport.all(plantId)
        : selectAllTelemetryForExport.all();
      const csvContent = formatCsvDocument(rows);
      const filename = plantId ? `plant-${plantId}-db.csv` : "plant-data-db.csv";
      response.setHeader("content-type", "text/csv; charset=utf-8");
      response.setHeader("content-disposition", `attachment; filename="${filename}"`);
      response.setHeader("cache-control", "no-store");
      response.send(csvContent);
      return;
    }

    csvLogger.ensureFile();
    const csvContent = readFileSync(csvLogger.filePath, "utf8");
    response.setHeader("content-type", "text/csv; charset=utf-8");
    response.setHeader("content-disposition", 'attachment; filename="plant-data.csv"');
    response.setHeader("cache-control", "no-store");
    response.send(csvContent);
  } catch (error) {
    next(error);
  }
});

app.use(express.json({ limit: "2kb" }));

function verifyControlToken(request, response, { allowWhenUnconfigured = false } = {}) {
  if (!controlToken) {
    if (allowWhenUnconfigured) return true;
    response.status(503).json({ error: "Remote control is disabled; configure CONTROL_TOKEN on the server" });
    return false;
  }

  const authorization = request.get("authorization") ?? "";
  const suppliedToken = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  const expected = Buffer.from(controlToken);
  const supplied = Buffer.from(suppliedToken);
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) {
    response.status(401).json({ error: "Invalid control token" });
    return false;
  }
  return true;
}

app.post("/api/csv/config", (request, response) => {
  if (!verifyControlToken(request, response, { allowWhenUnconfigured: true })) return;

  try {
    const nextConfig = csvLogger.updateConfig(request.body);
    upsertCsvSettings.run(
      Number(nextConfig.enabled),
      nextConfig.intervalSeconds,
      nextConfig.plantId,
      nextConfig.startTime,
      nextConfig.endTime
    );
    response.json({
      ...csvLogger.getStatus(),
      authRequired: Boolean(controlToken),
    });
  } catch (error) {
    response.status(400).json({ error: error.message });
  }
});

app.post("/api/csv/save-now", (request, response) => {
  if (!verifyControlToken(request, response, { allowWhenUnconfigured: true })) return;

  const requestedPlantId = typeof request.body?.plantId === "string" && request.body.plantId.trim()
    ? request.body.plantId.trim()
    : null;
  if (requestedPlantId && !/^[A-Za-z0-9_-]{1,32}$/.test(requestedPlantId)) {
    response.status(400).json({ error: "plantId không hợp lệ" });
    return;
  }

  const latestRow = requestedPlantId
    ? selectLatestTelemetryByPlant.get(requestedPlantId)
    : selectLatestTelemetryAll.get();
  if (!latestRow) {
    response.status(404).json({ error: "Chưa có dữ liệu cảm biến trong DB để lưu vào CSV." });
    return;
  }

  const record = csvLogger.appendRow(latestRow);
  response.status(201).json({
    saved: true,
    record,
    status: {
      ...csvLogger.getStatus(),
      authRequired: Boolean(controlToken),
    },
  });
});

app.post("/api/csv/clear", (request, response) => {
  if (!verifyControlToken(request, response, { allowWhenUnconfigured: true })) return;

  csvLogger.clearFile();
  response.json({
    cleared: true,
    status: {
      ...csvLogger.getStatus(),
      authRequired: Boolean(controlToken),
    },
  });
});

app.post("/api/commands", (request, response) => {
  if (!verifyControlToken(request, response, { allowWhenUnconfigured: false })) return;

  if (!mqttClient.connected) {
    response.status(503).json({ error: "MQTT broker is not connected" });
    return;
  }

  let mqttCommand;
  try {
    mqttCommand = createMqttCommand(request.body);
  } catch (error) {
    response.status(400).json({ error: error.message });
    return;
  }

  if (deviceStatuses.get(request.body.plantId) !== "online") {
    response.status(409).json({ error: "Target ESP32 is not online" });
    return;
  }

  const latestRow = selectLatestTelemetryByPlant.get(request.body.plantId);
  if (!latestRow || latestRow.soil_init_ok !== 1
      || latestRow.pump_gpio_ok !== 1 || latestRow.oled_ok !== 1) {
    response.status(409).json({ error: "ESP32 peripherals are not ready" });
    return;
  }

  if (request.body.command === "pump"
      && (request.body.value === "on" || request.body.value === "off")
      && latestRow.mode !== "manual") {
    response.status(409).json({
      error: "Chế độ Tự động đang do Web đọc DB điều khiển; hãy chuyển sang Thủ công để bật/tắt bơm tay.",
    });
    return;
  }

  mqttClient.publish(mqttCommand.topic, mqttCommand.payload, { qos: 1, retain: false }, (error) => {
    if (error) {
      console.error(`[mqtt] failed to publish command to ${mqttCommand.topic}:`, error.message);
      response.status(502).json({ error: "Could not publish MQTT command" });
      return;
    }
    insertControlEvent.run(
      request.body.plantId,
      "web-manual",
      request.body.command,
      mqttCommand.payload,
      latestRow.soil,
      latestRow.soil_status,
      "manual_user"
    );
    response.status(202).json({
      accepted: true,
      topic: mqttCommand.topic,
      message: "Command sent; wait for telemetry to confirm the new device state",
    });
  });
});

app.use((error, _request, response, _next) => {
  console.error("[http] request failed:", error);
  response.status(500).json({ error: "Internal server error" });
});

const server = app.listen(port, "0.0.0.0", () => {
  console.info(`[web] dashboard available on http://0.0.0.0:${port}`);
  console.info(`[db] using ${databasePath}`);
  console.info(`[csv] logging to ${csvPath}`);
});

server.on("error", (error) => {
  console.error(`[web] failed to start on port ${port}:`, error.message);
  mqttClient.end(true);
  database.close();
  process.exit(1);
});

function shutdown() {
  server.close(() => {
    mqttClient.end(false, {}, () => {
      database.close();
      process.exit(0);
    });
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
