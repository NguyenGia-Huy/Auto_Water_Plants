import "dotenv/config";
import express from "express";
import mqtt from "mqtt";
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createAlertStore } from "./alert_store.js";
import {
  DEFAULT_PASSWORD,
  DEFAULT_USERNAME,
  buildClearSessionCookie,
  buildSessionCookie,
} from "./auth.js";
import { classifySoilStatus, evaluateAutoPumpFromDb } from "./auto_control.js";
import { createMqttCommand } from "./commands.js";
import { createCsvLogger, formatCsvDocument } from "./csv_logger.js";
import { createMailer } from "./mailer.js";
import {
  DEFAULT_RETENTION_DAYS,
  ensureTelemetryDateSchema,
  formatLocalDate,
  isValidDateString,
  pruneExpiredTelemetry,
} from "./retention.js";
import { parseTelemetry } from "./telemetry.js";
import { createUserStore } from "./user_store.js";

const webDirectory = dirname(fileURLToPath(import.meta.url));
const publicDirectory = resolve(webDirectory, "public");
const databasePath = resolve(webDirectory, process.env.DATABASE_PATH ?? "./data/plant-data.sqlite");
const alertsDatabasePath = resolve(webDirectory, process.env.ALERTS_DATABASE_PATH ?? "./data/soil-alerts.sqlite");
const usersDatabasePath = resolve(webDirectory, process.env.USERS_DATABASE_PATH ?? "./data/users.sqlite");
const backgroundsDirectory = resolve(dirname(usersDatabasePath), "backgrounds");
const csvPath = resolve(webDirectory, process.env.CSV_PATH ?? "./data/plant-data.csv");
const port = Number(process.env.PORT ?? 3000);
const mqttUrl = process.env.MQTT_URL ?? "mqtt://172.172.12.24:1883";
const mqttTopic = process.env.MQTT_TOPIC ?? "plant/+/telemetry";
const webUsername = process.env.WEB_USERNAME || DEFAULT_USERNAME;
const webPassword = process.env.WEB_PASSWORD || DEFAULT_PASSWORD;
const sessionTtlHours = Number(process.env.SESSION_TTL_HOURS ?? 12);
const dataRetentionDays = Number.parseInt(process.env.DATA_RETENTION_DAYS ?? String(DEFAULT_RETENTION_DAYS), 10);

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be an integer between 1 and 65535");
}
if (!Number.isFinite(sessionTtlHours) || sessionTtlHours <= 0) {
  throw new Error("SESSION_TTL_HOURS must be a positive number");
}
if (!Number.isInteger(dataRetentionDays) || dataRetentionDays < 1 || dataRetentionDays > 3650) {
  throw new Error("DATA_RETENTION_DAYS must be an integer between 1 and 3650");
}

const userStore = createUserStore({
  filePath: usersDatabasePath,
  defaultUsername: webUsername,
  defaultPassword: webPassword,
  sessionTtlMs: Math.round(sessionTtlHours * 60 * 60 * 1000),
  issuer: process.env.TOTP_ISSUER || "Auto Water Plants",
});
const alertStore = createAlertStore({
  filePath: alertsDatabasePath,
  retentionDays: dataRetentionDays,
});
const mailer = createMailer();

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

ensureTelemetryDateSchema(database);

function runRetentionCleanup() {
  const telemetryResult = pruneExpiredTelemetry(database, { retentionDays: dataRetentionDays });
  const alertsResult = alertStore.pruneExpired();
  if (
    telemetryResult.deletedTelemetry > 0
    || telemetryResult.deletedControlEvents > 0
    || alertsResult.deletedAlerts > 0
  ) {
    console.info(
      `[retention] pruned >${dataRetentionDays}d: telemetry=${telemetryResult.deletedTelemetry}, control=${telemetryResult.deletedControlEvents}, alerts=${alertsResult.deletedAlerts}`
    );
  }
  return {
    retentionDays: dataRetentionDays,
    cutoffDate: telemetryResult.cutoffDate,
    deletedTelemetry: telemetryResult.deletedTelemetry,
    deletedControlEvents: telemetryResult.deletedControlEvents,
    deletedAlerts: alertsResult.deletedAlerts,
  };
}

runRetentionCleanup();

// Backfill soil-alerts.sqlite once from recent telemetry if the alerts DB was just created
const recentTelemetryForBackfill = database
  .prepare("SELECT * FROM telemetry ORDER BY received_at ASC, id ASC")
  .all();
const backfilledAlerts = alertStore.backfillIfEmpty(recentTelemetryForBackfill);
if (backfilledAlerts > 0) {
  console.info(`[alerts-db] backfilled ${backfilledAlerts} historical dry/overwatered alerts`);
}

const retentionTimer = setInterval(runRetentionCleanup, 60 * 60 * 1000);
retentionTimer.unref();

const insertTelemetry = database.prepare(`
  INSERT INTO telemetry (
    plant_id, recorded_date, soil, soil_raw, soil_init_ok, soil_ok, soil_real, soil_status, temp, humidity,
    dht_ok, water_ok, pump_on, pump_gpio_ok, oled_ok, mode, low_threshold, high_threshold, alerts
  ) VALUES (
    ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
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
    plant_id, recorded_date, source, command, payload, soil, soil_status, reason
  ) VALUES (
    ?, ?, ?, ?, ?, ?, ?, ?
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
      formatLocalDate(),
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
      formatLocalDate(),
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
      alertStore.maybeRecordFromTelemetry(insertedRow);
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

function isSecureRequest(request) {
  return Boolean(request.secure || request.get("x-forwarded-proto") === "https");
}

function requireApiAuth(request, response, next) {
  response.setHeader("cache-control", "no-store");
  const session = userStore.getSessionFromRequest(request);
  if (!session) {
    response.status(401).json({ error: "Vui lòng đăng nhập để truy cập và điều khiển hệ thống." });
    return;
  }
  request.authSession = session;
  next();
}

function requireAdmin(request, response, next) {
  if (request.authSession?.role !== "admin") {
    response.status(403).json({ error: "Chỉ quản trị viên mới có quyền quản lý tài khoản người dùng." });
    return;
  }
  next();
}

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "2kb" }));

app.get("/styles.css", (_request, response) => {
  response.sendFile(resolve(publicDirectory, "styles.css"));
});

app.get("/theme.js", (_request, response) => {
  response.sendFile(resolve(publicDirectory, "theme.js"));
});

app.get("/login.js", (_request, response) => {
  response.sendFile(resolve(publicDirectory, "login.js"));
});

app.get(["/login", "/login.html"], (request, response) => {
  response.setHeader("cache-control", "no-store");
  if (userStore.getSessionFromRequest(request)) {
    response.redirect(302, "/");
    return;
  }
  response.sendFile(resolve(publicDirectory, "login.html"));
});

app.get("/api/auth/me", (request, response) => {
  response.setHeader("cache-control", "no-store");
  const session = userStore.getSessionFromRequest(request);
  if (!session) {
    response.json({ authenticated: false });
    return;
  }
  const user = userStore.getUserById(session.userId);
  response.json({
    authenticated: true,
    userId: session.userId,
    username: session.username,
    role: session.role,
    email: user?.email ?? null,
    maskedEmail: user?.maskedEmail ?? null,
    totpEnabled: Boolean(user?.totpEnabled),
    verificationMethods: user?.verificationMethods ?? [],
    appearance: user?.appearance ?? { theme: "dark", bgImage: null, bgImageUrl: null, bgOpacity: 62 },
    smtpConfigured: mailer.smtpConfigured,
    expiresAt: new Date(session.expiresAt).toISOString(),
  });
});

app.post("/api/auth/login", async (request, response) => {
  response.setHeader("cache-control", "no-store");
  const username = typeof request.body?.username === "string" ? request.body.username : "";
  const password = typeof request.body?.password === "string" ? request.body.password : "";

  if (!username.trim() || !password) {
    response.status(400).json({ error: "Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu." });
    return;
  }

  const candidate = userStore.verifyCredentials(username, password);
  if (!candidate) {
    response.status(401).json({ error: "Sai tên đăng nhập hoặc mật khẩu." });
    return;
  }

  // If user configured Email or Phone Authenticator TOTP, require step-2 verification
  if (candidate.requiresVerification) {
    const challenge = userStore.createLoginChallenge(candidate.id);
    let emailDeliveryMode = null;
    let emailDeliveryError = null;

    if (challenge.email && challenge.emailOtp) {
      try {
        const delivery = await mailer.sendVerificationEmail({
          to: challenge.email,
          username: challenge.username,
          code: challenge.emailOtp,
          expiresMinutes: challenge.expiresMinutes,
        });
        emailDeliveryMode = delivery.mode;
      } catch (error) {
        console.error("[mail] failed to send verification email:", error.message);
        emailDeliveryError = `Không gửi được mã qua SMTP (${error.message}).`;
        if (!challenge.methods.includes("totp")) {
          response.status(502).json({
            error: `${emailDeliveryError} Vui lòng kiểm tra cấu hình SMTP trong .env.`,
          });
          return;
        }
      }
    }

    response.json({
      authenticated: false,
      requiresVerification: true,
      challengeId: challenge.challengeId,
      username: challenge.username,
      methods: challenge.methods,
      maskedEmail: challenge.maskedEmail,
      emailDeliveryMode,
      emailDeliveryError,
      expiresAt: new Date(challenge.expiresAt).toISOString(),
    });
    return;
  }

  const user = userStore.authenticate(username, password);
  const session = userStore.createSession(user);
  response.setHeader(
    "set-cookie",
    buildSessionCookie(session.token, {
      maxAgeSeconds: userStore.ttlSeconds,
      secure: isSecureRequest(request),
    })
  );
  response.json({
    authenticated: true,
    requiresVerification: false,
    userId: session.userId,
    username: session.username,
    role: session.role,
    expiresAt: new Date(session.expiresAt).toISOString(),
  });
});

app.post("/api/auth/login/verify", (request, response) => {
  response.setHeader("cache-control", "no-store");
  const challengeId = typeof request.body?.challengeId === "string" ? request.body.challengeId : "";
  const method = typeof request.body?.method === "string" ? request.body.method.trim().toLowerCase() : "";
  const code = typeof request.body?.code === "string" ? request.body.code : "";

  try {
    const { session } = userStore.verifyLoginChallenge(challengeId, { method, code });
    response.setHeader(
      "set-cookie",
      buildSessionCookie(session.token, {
        maxAgeSeconds: userStore.ttlSeconds,
        secure: isSecureRequest(request),
      })
    );
    response.json({
      authenticated: true,
      userId: session.userId,
      username: session.username,
      role: session.role,
      expiresAt: new Date(session.expiresAt).toISOString(),
    });
  } catch (error) {
    const status = error.code === "INVALID_CHALLENGE" ? 410 : 401;
    response.status(status).json({
      error: error.message,
      expired: error.code === "INVALID_CHALLENGE",
    });
  }
});

app.post("/api/auth/login/resend-email", async (request, response) => {
  response.setHeader("cache-control", "no-store");
  const challengeId = typeof request.body?.challengeId === "string" ? request.body.challengeId : "";
  try {
    const refreshed = userStore.regenerateEmailOtp(challengeId);
    const delivery = await mailer.sendVerificationEmail({
      to: refreshed.email,
      username: refreshed.username,
      code: refreshed.emailOtp,
      expiresMinutes: refreshed.expiresMinutes,
    });
    response.json({
      sent: true,
      maskedEmail: refreshed.maskedEmail,
      emailDeliveryMode: delivery.mode,
      expiresAt: new Date(refreshed.expiresAt).toISOString(),
    });
  } catch (error) {
    const status = error.code === "INVALID_CHALLENGE" ? 410 : error.code === "NO_EMAIL" ? 400 : 502;
    response.status(status).json({
      error: error.message,
      expired: error.code === "INVALID_CHALLENGE",
    });
  }
});

app.post("/api/auth/logout", (request, response) => {
  response.setHeader("cache-control", "no-store");
  userStore.destroySessionFromRequest(request);
  response.setHeader(
    "set-cookie",
    buildClearSessionCookie({ secure: isSecureRequest(request) })
  );
  response.json({ authenticated: false });
});

function sendProtectedPage(fileName) {
  return (request, response) => {
    response.setHeader("cache-control", "no-store");
    if (!userStore.getSessionFromRequest(request)) {
      response.redirect(302, "/login");
      return;
    }
    response.sendFile(resolve(publicDirectory, fileName));
  };
}

app.get(["/", "/index.html"], sendProtectedPage("index.html"));
app.get(["/charts", "/charts.html"], sendProtectedPage("charts.html"));
app.get(["/diagnostics", "/diagnostics.html"], sendProtectedPage("diagnostics.html"));
app.get(["/database", "/database.html"], sendProtectedPage("database.html"));
app.get(["/settings", "/settings.html"], sendProtectedPage("settings.html"));
app.get("/settings/users", (request, response) => {
  response.setHeader("cache-control", "no-store");
  const session = userStore.getSessionFromRequest(request);
  if (!session) {
    response.redirect(302, "/login");
    return;
  }
  if (session.role !== "admin") {
    response.redirect(302, "/settings?locked=users");
    return;
  }
  response.sendFile(resolve(publicDirectory, "settings.html"));
});

app.get("/app.js", (request, response) => {
  response.setHeader("cache-control", "no-store");
  if (!userStore.getSessionFromRequest(request)) {
    response.status(401).type("text/plain").send("Authentication required");
    return;
  }
  response.sendFile(resolve(publicDirectory, "app.js"));
});

app.use("/api", requireApiAuth);

const BACKGROUND_FILENAME_PATTERN = /^bg-(\d+)-\d+\.(png|jpg|webp|gif)$/;
const BACKGROUND_MIME_BY_EXT = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

function detectImageExtension(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47
    && buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) {
    return "png";
  }
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "jpg";
  }
  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString("ascii") === "RIFF"
    && buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "webp";
  }
  // GIF: GIF87a or GIF89a
  const gifSig = buffer.subarray(0, 6).toString("ascii");
  if (gifSig === "GIF87a" || gifSig === "GIF89a") {
    return "gif";
  }
  return null;
}

function safeDeleteBackgroundFile(fileName) {
  if (!fileName || !BACKGROUND_FILENAME_PATTERN.test(fileName)) return;
  const target = resolve(backgroundsDirectory, fileName);
  if (existsSync(target)) {
    try {
      unlinkSync(target);
    } catch {
      // Ignore file removal races
    }
  }
}

app.patch("/api/auth/appearance", (request, response) => {
  try {
    const user = userStore.updateAppearance(request.authSession.userId, {
      theme: request.body?.theme,
      bgOpacity: request.body?.bgOpacity,
    });
    response.json({ appearance: user.appearance });
  } catch (error) {
    response.status(400).json({ error: error.message });
  }
});

app.post(
  "/api/auth/appearance/background",
  express.raw({
    type: ["image/jpeg", "image/png", "image/webp", "image/gif"],
    limit: "6mb",
  }),
  (request, response) => {
    const buffer = request.body;
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      response.status(400).json({ error: "Vui lòng chọn file ảnh hợp lệ (PNG, JPG, WebP hoặc GIF, tối đa 6MB)." });
      return;
    }
    const ext = detectImageExtension(buffer);
    if (!ext) {
      response.status(400).json({ error: "File không phải ảnh PNG, JPG, WebP hoặc GIF hợp lệ." });
      return;
    }
    mkdirSync(backgroundsDirectory, { recursive: true });
    const fileName = `bg-${request.authSession.userId}-${Date.now()}.${ext}`;
    const filePath = resolve(backgroundsDirectory, fileName);
    writeFileSync(filePath, buffer);
    const { previousFile, user } = userStore.setBackgroundImage(request.authSession.userId, fileName);
    if (previousFile && previousFile !== fileName) {
      safeDeleteBackgroundFile(previousFile);
    }
    response.status(201).json({ appearance: user.appearance });
  }
);

app.get("/api/auth/appearance/background/:fileName", (request, response) => {
  const fileName = String(request.params.fileName ?? "");
  const match = BACKGROUND_FILENAME_PATTERN.exec(fileName);
  if (!match) {
    response.status(400).json({ error: "Tên file ảnh nền không hợp lệ." });
    return;
  }
  const ownerId = Number.parseInt(match[1], 10);
  if (ownerId !== request.authSession.userId) {
    response.status(403).json({ error: "Không có quyền truy cập ảnh nền của tài khoản khác." });
    return;
  }
  const filePath = resolve(backgroundsDirectory, fileName);
  if (!existsSync(filePath)) {
    response.status(404).json({ error: "Không tìm thấy file ảnh nền." });
    return;
  }
  response.setHeader("content-type", BACKGROUND_MIME_BY_EXT[match[2]] ?? "application/octet-stream");
  response.setHeader("x-content-type-options", "nosniff");
  response.setHeader("cache-control", "private, max-age=3600");
  response.sendFile(filePath);
});

app.delete("/api/auth/appearance/background", (request, response) => {
  const { previousFile, user } = userStore.setBackgroundImage(request.authSession.userId, null);
  safeDeleteBackgroundFile(previousFile);
  response.json({ appearance: user.appearance });
});

app.patch("/api/auth/email", (request, response) => {
  try {
    const user = userStore.updateUserEmail(request.authSession.userId, request.body?.email);
    response.json({ user });
  } catch (error) {
    const status = error.code === "DUPLICATE_EMAIL" ? 409 : 400;
    response.status(status).json({ error: error.message });
  }
});

app.post("/api/auth/totp/setup", (request, response) => {
  try {
    const setup = userStore.beginTotpSetup(request.authSession.userId);
    response.json(setup);
  } catch (error) {
    response.status(400).json({ error: error.message });
  }
});

app.post("/api/auth/totp/enable", (request, response) => {
  try {
    const user = userStore.confirmTotpSetup(request.authSession.userId, request.body?.code);
    response.json({ user });
  } catch (error) {
    const status = error.code === "INVALID_CODE" ? 400 : 400;
    response.status(status).json({ error: error.message });
  }
});

app.post("/api/auth/totp/disable", (request, response) => {
  try {
    const user = userStore.disableTotp(request.authSession.userId, {
      code: request.body?.code,
      password: request.body?.password,
    });
    response.json({ user });
  } catch (error) {
    response.status(400).json({ error: error.message });
  }
});

app.get("/api/users", requireAdmin, (_request, response) => {
  response.json({
    users: userStore.listUsers(),
    activeSessions: userStore.getActiveSessionCount(),
    databasePath: userStore.filePath,
    smtpConfigured: mailer.smtpConfigured,
  });
});

app.post("/api/users", requireAdmin, (request, response) => {
  try {
    const user = userStore.createUser({
      username: request.body?.username,
      password: request.body?.password,
      role: request.body?.role,
      email: request.body?.email,
    });
    response.status(201).json({
      user,
      users: userStore.listUsers(),
    });
  } catch (error) {
    const status = (error.code === "DUPLICATE_USERNAME" || error.code === "DUPLICATE_EMAIL") ? 409 : 400;
    response.status(status).json({ error: error.message });
  }
});

app.patch("/api/users/:id/role", requireAdmin, (request, response) => {
  const userId = Number.parseInt(request.params.id, 10);
  if (!Number.isInteger(userId) || userId <= 0) {
    response.status(400).json({ error: "ID tài khoản không hợp lệ." });
    return;
  }
  try {
    const user = userStore.updateUserRole(userId, request.body?.role, {
      actorUserId: request.authSession.userId,
    });
    response.json({
      user,
      users: userStore.listUsers(),
    });
  } catch (error) {
    const status = error.code === "USER_NOT_FOUND"
      ? 404
      : (error.code === "CANNOT_DEMOTE_SELF" || error.code === "LAST_ADMIN")
        ? 409
        : 400;
    response.status(status).json({ error: error.message });
  }
});

app.patch("/api/users/:id/email", requireAdmin, (request, response) => {
  const userId = Number.parseInt(request.params.id, 10);
  if (!Number.isInteger(userId) || userId <= 0) {
    response.status(400).json({ error: "ID tài khoản không hợp lệ." });
    return;
  }
  try {
    const user = userStore.updateUserEmail(userId, request.body?.email);
    response.json({
      user,
      users: userStore.listUsers(),
    });
  } catch (error) {
    const status = error.code === "USER_NOT_FOUND"
      ? 404
      : error.code === "DUPLICATE_EMAIL"
        ? 409
        : 400;
    response.status(status).json({ error: error.message });
  }
});

app.patch("/api/users/:id/password", requireAdmin, (request, response) => {
  const userId = Number.parseInt(request.params.id, 10);
  if (!Number.isInteger(userId) || userId <= 0) {
    response.status(400).json({ error: "ID tài khoản không hợp lệ." });
    return;
  }
  try {
    const user = userStore.updateUserPassword(userId, request.body?.password);
    response.json({
      user,
      users: userStore.listUsers(),
    });
  } catch (error) {
    const status = error.code === "USER_NOT_FOUND" ? 404 : 400;
    response.status(status).json({ error: error.message });
  }
});

app.delete("/api/users/:id", requireAdmin, (request, response) => {
  const userId = Number.parseInt(request.params.id, 10);
  if (!Number.isInteger(userId) || userId <= 0) {
    response.status(400).json({ error: "ID tài khoản không hợp lệ." });
    return;
  }
  try {
    const deleted = userStore.deleteUser(userId, {
      actorUserId: request.authSession.userId,
    });
    response.json({
      deleted,
      users: userStore.listUsers(),
    });
  } catch (error) {
    const status = error.code === "USER_NOT_FOUND"
      ? 404
      : (error.code === "CANNOT_DELETE_SELF" || error.code === "LAST_ADMIN")
        ? 409
        : 400;
    response.status(status).json({ error: error.message });
  }
});

app.get("/api/database/telemetry", (request, response, next) => {
  try {
    const plantId = typeof request.query.plantId === "string" && request.query.plantId.trim()
      ? request.query.plantId.trim()
      : null;
    const dateParam = typeof request.query.date === "string" && request.query.date.trim()
      ? request.query.date.trim()
      : null;
    if (dateParam && !isValidDateString(dateParam)) {
      response.status(400).json({ error: "date phải theo định dạng YYYY-MM-DD" });
      return;
    }
    const requestedLimit = Number.parseInt(request.query.limit ?? "100", 10);
    if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 500) {
      response.status(400).json({ error: "limit must be an integer from 1 to 500" });
      return;
    }

    const dailyWhere = plantId ? "WHERE plant_id = ?" : "";
    const dailyParams = plantId ? [plantId] : [];
    const dailySummary = database.prepare(`
      SELECT
        recorded_date AS date,
        COUNT(*) AS sample_count,
        MIN(soil) AS min_soil,
        ROUND(AVG(soil), 1) AS avg_soil,
        MAX(soil) AS max_soil,
        SUM(CASE WHEN pump_on = 1 THEN 1 ELSE 0 END) AS pump_on_count,
        MIN(received_at) AS first_at,
        MAX(received_at) AS last_at
      FROM telemetry
      ${dailyWhere}
      GROUP BY recorded_date
      ORDER BY recorded_date DESC
    `).all(...dailyParams).map((row) => ({
      date: row.date,
      sampleCount: Number(row.sample_count ?? 0),
      minSoil: row.min_soil === null ? null : Number(row.min_soil),
      avgSoil: row.avg_soil === null ? null : Number(row.avg_soil),
      maxSoil: row.max_soil === null ? null : Number(row.max_soil),
      pumpOnCount: Number(row.pump_on_count ?? 0),
      firstAt: row.first_at,
      lastAt: row.last_at,
    }));

    const totalRows = dailySummary.reduce((sum, item) => sum + item.sampleCount, 0);

    const conditions = [];
    const params = [];
    if (plantId) {
      conditions.push("plant_id = ?");
      params.push(plantId);
    }
    if (dateParam) {
      conditions.push("recorded_date = ?");
      params.push(dateParam);
    }
    const rowsWhere = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = database.prepare(`
      SELECT * FROM telemetry
      ${rowsWhere}
      ORDER BY received_at DESC, id DESC
      LIMIT ?
    `).all(...params, requestedLimit).map(apiTelemetry);

    response.json({
      retentionDays: dataRetentionDays,
      databasePath,
      totalRows,
      daysCount: dailySummary.length,
      selectedDate: dateParam,
      dailySummary,
      rows,
    });
  } catch (error) {
    next(error);
  }
});

app.get("/api/database/alerts", (request, response, next) => {
  try {
    const plantId = typeof request.query.plantId === "string" && request.query.plantId.trim()
      ? request.query.plantId.trim()
      : null;
    const dateParam = typeof request.query.date === "string" && request.query.date.trim()
      ? request.query.date.trim()
      : null;
    if (dateParam && !isValidDateString(dateParam)) {
      response.status(400).json({ error: "date phải theo định dạng YYYY-MM-DD" });
      return;
    }
    const alertType = typeof request.query.type === "string" && request.query.type.trim()
      ? request.query.type.trim()
      : null;
    const requestedLimit = Number.parseInt(request.query.limit ?? "100", 10);
    if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 500) {
      response.status(400).json({ error: "limit must be an integer from 1 to 500" });
      return;
    }

    response.json({
      summary: alertStore.getSummary({ plantId }),
      alerts: alertStore.listAlerts({
        plantId,
        date: dateParam,
        alertType,
        limit: requestedLimit,
      }),
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/database/prune", (_request, response) => {
  const result = runRetentionCleanup();
  response.json(result);
});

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
    authRequired: false,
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

app.post("/api/csv/config", (request, response) => {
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
      authRequired: false,
    });
  } catch (error) {
    response.status(400).json({ error: error.message });
  }
});

app.post("/api/csv/save-now", (request, response) => {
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
      authRequired: false,
    },
  });
});

app.post("/api/csv/clear", (_request, response) => {
  csvLogger.clearFile();
  response.json({
    cleared: true,
    status: {
      ...csvLogger.getStatus(),
      authRequired: false,
    },
  });
});

app.post("/api/commands", (request, response) => {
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
      formatLocalDate(),
      "web-manual",
      request.body.command,
      mqttCommand.payload,
      latestRow.soil,
      latestRow.soil_status,
      `manual_user:${request.authSession.username}`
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
  console.info(`[db] telemetry database (retention ${dataRetentionDays}d): ${databasePath}`);
  console.info(`[db] soil alerts database (retention ${dataRetentionDays}d): ${alertsDatabasePath}`);
  console.info(`[db] users database: ${usersDatabasePath}`);
  console.info(`[csv] logging to ${csvPath}`);
});

server.on("error", (error) => {
  console.error(`[web] failed to start on port ${port}:`, error.message);
  clearInterval(retentionTimer);
  mqttClient.end(true);
  alertStore.close();
  userStore.close();
  database.close();
  process.exit(1);
});

function shutdown() {
  clearInterval(retentionTimer);
  server.close(() => {
    mqttClient.end(false, {}, () => {
      alertStore.close();
      userStore.close();
      database.close();
      process.exit(0);
    });
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
