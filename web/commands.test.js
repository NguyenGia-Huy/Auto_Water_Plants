import test from "node:test";
import assert from "node:assert/strict";
import { createMqttCommand } from "./commands.js";

test("creates pump and mode MQTT commands", () => {
  assert.deepEqual(createMqttCommand({ plantId: "1", command: "pump", value: "on" }), {
    topic: "plant/1/cmd/pump",
    payload: "on",
  });
  assert.deepEqual(createMqttCommand({ plantId: "1", command: "mode", value: "manual" }), {
    topic: "plant/1/cmd/mode",
    payload: "manual",
  });
});

test("validates and serializes threshold commands", () => {
  assert.deepEqual(createMqttCommand({
    plantId: "garden_2",
    command: "threshold",
    value: { low: "32", high: "58" },
  }), {
    topic: "plant/garden_2/cmd/threshold",
    payload: '{"low":32,"high":58}',
  });
  assert.throws(() => createMqttCommand({
    plantId: "1",
    command: "threshold",
    value: { low: 60, high: 30 },
  }), /Thresholds/);
});

test("rejects invalid plant IDs and unsupported commands", () => {
  assert.throws(() => createMqttCommand({ plantId: "../other", command: "pump", value: "on" }));
  assert.throws(() => createMqttCommand({ plantId: "1", command: "pump", value: "start" }));
});
