export const ALERT_NO_WATER = 1 << 1;
export const ALERT_PUMP_TIMEOUT = 1 << 2;

function toOptionalBool(value) {
  if (value === null || value === undefined) return null;
  return Boolean(value);
}

function thresholdOrDefault(value, fallback) {
  if (value === null || value === undefined) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function classifySoilStatus(soil, soilOk, lowThreshold = 30, highThreshold = 60) {
  if (soilOk === false || soil === null || soil === undefined || !Number.isFinite(Number(soil))) {
    return "error";
  }
  const soilValue = Number(soil);
  const low = thresholdOrDefault(lowThreshold, 30);
  const high = thresholdOrDefault(highThreshold, 60);
  if (soilValue < low) return "dry";
  if (soilValue >= high) return "wet";
  return "moist";
}

export function evaluateAutoPumpFromDb(latestRow, { deviceStatus } = {}) {
  if (!latestRow) {
    return {
      shouldSend: false,
      desiredPump: null,
      command: null,
      soilStatus: null,
      reason: "no_telemetry",
    };
  }

  const soilOk = toOptionalBool(latestRow.soil_ok);
  const soilStatus = classifySoilStatus(
    latestRow.soil,
    soilOk,
    latestRow.low_threshold,
    latestRow.high_threshold
  );
  const mode = latestRow.mode ?? "auto";

  if (mode !== "auto") {
    return {
      shouldSend: false,
      desiredPump: null,
      command: null,
      soilStatus,
      reason: "manual_mode",
    };
  }

  if (deviceStatus !== "online") {
    return {
      shouldSend: false,
      desiredPump: null,
      command: null,
      soilStatus,
      reason: "device_offline",
    };
  }

  const ready = toOptionalBool(latestRow.soil_init_ok) === true
    && toOptionalBool(latestRow.pump_gpio_ok) === true
    && toOptionalBool(latestRow.oled_ok) === true;
  if (!ready) {
    return {
      shouldSend: false,
      desiredPump: null,
      command: null,
      soilStatus,
      reason: "peripherals_not_ready",
    };
  }

  const currentPump = toOptionalBool(latestRow.pump_on);
  let desiredPump;
  let reason;

  if (soilStatus === "error") {
    desiredPump = false;
    reason = "soil_sensor_error";
  } else if (soilStatus === "dry") {
    desiredPump = true;
    reason = "soil_dry";
  } else if (soilStatus === "wet") {
    desiredPump = false;
    reason = "soil_wet";
  } else {
    desiredPump = currentPump ?? false;
    reason = "soil_moist_hold";
  }

  const alerts = Number.isFinite(Number(latestRow.alerts)) ? Number(latestRow.alerts) : 0;
  if (desiredPump && (toOptionalBool(latestRow.water_ok) === false || (alerts & ALERT_NO_WATER) !== 0)) {
    return {
      shouldSend: false,
      desiredPump: false,
      command: null,
      soilStatus,
      reason: "no_water",
    };
  }
  if (desiredPump && (alerts & ALERT_PUMP_TIMEOUT) !== 0) {
    return {
      shouldSend: false,
      desiredPump: false,
      command: null,
      soilStatus,
      reason: "pump_timeout_locked",
    };
  }

  const shouldSend = desiredPump !== currentPump;
  return {
    shouldSend,
    desiredPump,
    command: shouldSend
      ? {
          topic: `plant/${latestRow.plant_id}/cmd/pump`,
          payload: desiredPump ? "on" : "off",
        }
      : null,
    soilStatus,
    reason,
  };
}
