import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const CSV_COLUMNS = [
  "received_at",
  "plant_id",
  "soil",
  "soil_raw",
  "soil_status",
  "soil_ok",
  "soil_real",
  "temp",
  "humidity",
  "dht_ok",
  "water_ok",
  "pump_on",
  "pump_gpio_ok",
  "oled_ok",
  "mode",
  "low_threshold",
  "high_threshold",
  "alerts",
];

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;
const PLANT_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

export function escapeCsvCell(value) {
  if (value === null || value === undefined) return "";
  const text = String(value);
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function formatCsvRow(row) {
  return CSV_COLUMNS.map((column) => escapeCsvCell(row[column])).join(",");
}

export function formatCsvDocument(rows) {
  const lines = [CSV_COLUMNS.join(",")];
  for (const row of rows) {
    lines.push(formatCsvRow(row));
  }
  return `${lines.join("\n")}\n`;
}

function parseTimeMinutes(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") {
    throw new Error("Giờ phải có định dạng HH:MM");
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  const match = TIME_PATTERN.exec(trimmed);
  if (!match) {
    throw new Error("Giờ phải có định dạng HH:MM (00:00 - 23:59)");
  }
  return Number(match[1]) * 60 + Number(match[2]);
}

export function isWithinScheduleWindow(date, startTime, endTime) {
  const startMinutes = parseTimeMinutes(startTime);
  const endMinutes = parseTimeMinutes(endTime);
  if (startMinutes === null && endMinutes === null) return true;

  const nowMinutes = date.getHours() * 60 + date.getMinutes();
  if (startMinutes !== null && endMinutes === null) {
    return nowMinutes >= startMinutes;
  }
  if (startMinutes === null && endMinutes !== null) {
    return nowMinutes <= endMinutes;
  }
  if (startMinutes === endMinutes) {
    return true;
  }
  if (startMinutes < endMinutes) {
    return nowMinutes >= startMinutes && nowMinutes <= endMinutes;
  }
  // Overnight window, e.g. 22:00 -> 06:00
  return nowMinutes >= startMinutes || nowMinutes <= endMinutes;
}

export function normalizeCsvConfig(input, current = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Cấu hình CSV phải là một đối tượng JSON");
  }

  const enabled = input.enabled !== undefined
    ? Boolean(input.enabled)
    : Boolean(current.enabled ?? false);

  let intervalSeconds = current.intervalSeconds ?? 10;
  if (input.intervalSeconds !== undefined) {
    const parsed = Number(input.intervalSeconds);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 86400) {
      throw new Error("Chu kỳ lưu (giây) phải là số nguyên từ 0 đến 86400");
    }
    intervalSeconds = parsed;
  }

  let plantId = current.plantId ?? "";
  if (input.plantId !== undefined) {
    if (input.plantId === null || input.plantId === "") {
      plantId = "";
    } else if (typeof input.plantId === "string" && PLANT_ID_PATTERN.test(input.plantId.trim())) {
      plantId = input.plantId.trim();
    } else {
      throw new Error("plantId không hợp lệ");
    }
  }

  let startTime = current.startTime ?? "";
  if (input.startTime !== undefined) {
    const trimmed = typeof input.startTime === "string" ? input.startTime.trim() : "";
    if (trimmed) parseTimeMinutes(trimmed);
    startTime = trimmed;
  }

  let endTime = current.endTime ?? "";
  if (input.endTime !== undefined) {
    const trimmed = typeof input.endTime === "string" ? input.endTime.trim() : "";
    if (trimmed) parseTimeMinutes(trimmed);
    endTime = trimmed;
  }

  return {
    enabled,
    intervalSeconds,
    plantId,
    startTime,
    endTime,
  };
}

export function createCsvLogger({ filePath, initialConfig = {} }) {
  mkdirSync(dirname(filePath), { recursive: true });

  let config = normalizeCsvConfig(initialConfig, {
    enabled: false,
    intervalSeconds: 10,
    plantId: "",
    startTime: "",
    endTime: "",
  });

  const lastSavedByPlantMs = new Map();
  let lastSavedAt = null;
  let rowCount = 0;

  function ensureFile() {
    mkdirSync(dirname(filePath), { recursive: true });
    if (!existsSync(filePath) || statSync(filePath).size === 0) {
      writeFileSync(filePath, `${CSV_COLUMNS.join(",")}\n`, "utf8");
    }
  }

  function syncStatsFromFile() {
    if (!existsSync(filePath)) {
      rowCount = 0;
      return;
    }
    const content = readFileSync(filePath, "utf8");
    const lines = content.split(/\r?\n/).filter((line) => line.trim().length > 0);
    rowCount = lines.length > 0 ? Math.max(0, lines.length - 1) : 0;
    if (rowCount > 0) {
      const lastLine = lines[lines.length - 1];
      const firstComma = lastLine.indexOf(",");
      const timestamp = firstComma > 0 ? lastLine.slice(0, firstComma).replace(/^"|"$/g, "") : "";
      if (timestamp && !Number.isNaN(Date.parse(timestamp))) {
        lastSavedAt = timestamp;
      }
    }
  }

  ensureFile();
  syncStatsFromFile();

  function appendRow(row, now = new Date()) {
    ensureFile();
    const record = {
      ...row,
      received_at: row.received_at ?? now.toISOString(),
    };
    appendFileSync(filePath, `${formatCsvRow(record)}\n`, "utf8");
    rowCount += 1;
    lastSavedAt = record.received_at;
    if (record.plant_id !== undefined && record.plant_id !== null) {
      lastSavedByPlantMs.set(String(record.plant_id), now.getTime());
    }
    return record;
  }

  function maybeRecordTelemetry(row, now = new Date()) {
    if (!config.enabled) {
      return { saved: false, reason: "disabled" };
    }
    if (config.plantId && String(row.plant_id ?? "") !== config.plantId) {
      return { saved: false, reason: "plant_filtered" };
    }
    if (!isWithinScheduleWindow(now, config.startTime, config.endTime)) {
      return { saved: false, reason: "outside_schedule" };
    }
    const plantKey = String(row.plant_id ?? "");
    const lastMs = lastSavedByPlantMs.get(plantKey);
    const intervalMs = config.intervalSeconds * 1000;
    if (intervalMs > 0 && lastMs !== undefined && (now.getTime() - lastMs) < intervalMs) {
      return { saved: false, reason: "interval_not_elapsed" };
    }
    const record = appendRow(row, now);
    return { saved: true, reason: "recorded", record };
  }

  function updateConfig(nextConfig) {
    config = normalizeCsvConfig(nextConfig, config);
    return { ...config };
  }

  function clearFile() {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, `${CSV_COLUMNS.join(",")}\n`, "utf8");
    rowCount = 0;
    lastSavedAt = null;
    lastSavedByPlantMs.clear();
  }

  function getStatus(now = new Date()) {
    const fileSizeBytes = existsSync(filePath) ? statSync(filePath).size : 0;
    return {
      ...config,
      inScheduleWindow: isWithinScheduleWindow(now, config.startTime, config.endTime),
      filePath,
      rowCount,
      fileSizeBytes,
      lastSavedAt,
    };
  }

  return {
    filePath,
    ensureFile,
    appendRow,
    maybeRecordTelemetry,
    updateConfig,
    clearFile,
    getStatus,
    getConfig: () => ({ ...config }),
  };
}
