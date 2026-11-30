function optionalNumber(value) {
  if (value === null || value === undefined) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function optionalBoolean(value) {
  return typeof value === "boolean" ? value : null;
}

const validSoilStatuses = new Set(["dry", "moist", "wet", "error"]);

function optionalSoilStatus(value) {
  return typeof value === "string" && validSoilStatuses.has(value) ? value : null;
}

export function parseTelemetry(topic, payload) {
  const topicMatch = /^plant\/([^/]+)\/telemetry$/.exec(topic);
  if (!topicMatch) {
    throw new Error("Unexpected telemetry topic");
  }

  let message;
  try {
    message = JSON.parse(payload.toString("utf8"));
  } catch (error) {
    throw new Error("Telemetry payload is not valid JSON", { cause: error });
  }

  if (!message || typeof message !== "object" || Array.isArray(message)) {
    throw new Error("Telemetry payload must be a JSON object");
  }

  const soil = optionalNumber(message.soil);
  if (soil !== null && (soil < 0 || soil > 100)) {
    throw new Error("Soil value must be between 0 and 100");
  }

  return {
    plantId: topicMatch[1],
    soil,
    soilRaw: optionalNumber(message.soil_raw),
    soilInitOk: optionalBoolean(message.soil_init_ok),
    soilOk: optionalBoolean(message.soil_ok),
    soilReal: optionalBoolean(message.soil_real),
    soilStatus: optionalSoilStatus(message.soil_status),
    temp: optionalNumber(message.temp),
    humidity: optionalNumber(message.hum),
    dhtOk: optionalBoolean(message.dht_ok),
    waterOk: optionalBoolean(message.water_ok),
    pumpOn: optionalBoolean(message.pump),
    pumpGpioOk: optionalBoolean(message.pump_gpio_ok),
    oledOk: optionalBoolean(message.oled_ok),
    mode: typeof message.mode === "string" ? message.mode : null,
    lowThreshold: optionalNumber(message.low),
    highThreshold: optionalNumber(message.high),
    alerts: optionalNumber(message.alerts),
  };
}
