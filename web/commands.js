const plantIdPattern = /^[A-Za-z0-9_-]{1,32}$/;

export function createMqttCommand(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("Request body must be an object");
  }

  const { plantId, command, value } = body;
  if (typeof plantId !== "string" || !plantIdPattern.test(plantId)) {
    throw new Error("plantId must contain 1-32 letters, numbers, underscores, or hyphens");
  }

  if (command === "pump" && ["on", "off", "reset"].includes(value)) {
    return { topic: `plant/${plantId}/cmd/pump`, payload: value };
  }
  if (command === "mode" && ["auto", "manual"].includes(value)) {
    return { topic: `plant/${plantId}/cmd/mode`, payload: value };
  }
  if (command === "threshold") {
    const parseThreshold = (input) => {
      if (typeof input === "number") return input;
      if (typeof input === "string" && input.trim()) return Number(input);
      return NaN;
    };
    const low = parseThreshold(value?.low);
    const high = parseThreshold(value?.high);
    if (!Number.isFinite(low) || !Number.isFinite(high)
        || low < 0 || high > 100 || low >= high) {
      throw new Error("Thresholds must satisfy 0 <= low < high <= 100");
    }
    return {
      topic: `plant/${plantId}/cmd/threshold`,
      payload: JSON.stringify({ low, high }),
    };
  }

  throw new Error("Unsupported command or value");
}
