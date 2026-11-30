import test from "node:test";
import assert from "node:assert/strict";
import { ALERT_NO_WATER, ALERT_PUMP_TIMEOUT, classifySoilStatus, evaluateAutoPumpFromDb } from "./auto_control.js";

function makeRow(overrides = {}) {
  return {
    plant_id: "1",
    soil: 45,
    soil_init_ok: 1,
    soil_ok: 1,
    pump_gpio_ok: 1,
    oled_ok: 1,
    pump_on: 0,
    mode: "auto",
    low_threshold: 30,
    high_threshold: 60,
    alerts: 0,
    ...overrides,
  };
}

test("classifies soil status from moisture percentage and thresholds", () => {
  assert.equal(classifySoilStatus(25, true, 30, 60), "dry");
  assert.equal(classifySoilStatus(45, true, 30, 60), "moist");
  assert.equal(classifySoilStatus(60, true, 30, 60), "wet");
  assert.equal(classifySoilStatus(25, true, null, null), "dry");
  assert.equal(classifySoilStatus(45, true, null, null), "moist");
  assert.equal(classifySoilStatus(null, false, 30, 60), "error");
});

test("sends pump ON command when DB soil state is dry and pump is off", () => {
  const decision = evaluateAutoPumpFromDb(makeRow({ soil: 22, pump_on: 0 }), {
    deviceStatus: "online",
  });
  assert.equal(decision.shouldSend, true);
  assert.equal(decision.desiredPump, true);
  assert.equal(decision.soilStatus, "dry");
  assert.equal(decision.reason, "soil_dry");
  assert.deepEqual(decision.command, {
    topic: "plant/1/cmd/pump",
    payload: "on",
  });
});

test("holds current pump state inside hysteresis band (moist)", () => {
  const whileOn = evaluateAutoPumpFromDb(makeRow({ soil: 45, pump_on: 1 }), {
    deviceStatus: "online",
  });
  assert.equal(whileOn.shouldSend, false);
  assert.equal(whileOn.desiredPump, true);
  assert.equal(whileOn.soilStatus, "moist");
  assert.equal(whileOn.reason, "soil_moist_hold");

  const whileOff = evaluateAutoPumpFromDb(makeRow({ soil: 45, pump_on: 0 }), {
    deviceStatus: "online",
  });
  assert.equal(whileOff.shouldSend, false);
  assert.equal(whileOff.desiredPump, false);
});

test("sends pump OFF command when DB soil state reaches wet threshold", () => {
  const decision = evaluateAutoPumpFromDb(makeRow({ soil: 61, pump_on: 1 }), {
    deviceStatus: "online",
  });
  assert.equal(decision.shouldSend, true);
  assert.equal(decision.desiredPump, false);
  assert.equal(decision.soilStatus, "wet");
  assert.equal(decision.reason, "soil_wet");
  assert.deepEqual(decision.command, {
    topic: "plant/1/cmd/pump",
    payload: "off",
  });
});

test("sends pump OFF command when soil sensor reports error while pump is running", () => {
  const decision = evaluateAutoPumpFromDb(makeRow({ soil: null, soil_ok: 0, pump_on: 1 }), {
    deviceStatus: "online",
  });
  assert.equal(decision.shouldSend, true);
  assert.equal(decision.desiredPump, false);
  assert.equal(decision.soilStatus, "error");
  assert.deepEqual(decision.command, {
    topic: "plant/1/cmd/pump",
    payload: "off",
  });
});

test("does not auto-send commands in manual mode, offline, not ready, or timeout locked", () => {
  assert.equal(
    evaluateAutoPumpFromDb(makeRow({ soil: 20, mode: "manual" }), { deviceStatus: "online" }).shouldSend,
    false
  );
  assert.equal(
    evaluateAutoPumpFromDb(makeRow({ soil: 20 }), { deviceStatus: "offline" }).shouldSend,
    false
  );
  assert.equal(
    evaluateAutoPumpFromDb(makeRow({ soil: 20, oled_ok: 0 }), { deviceStatus: "online" }).shouldSend,
    false
  );
  const locked = evaluateAutoPumpFromDb(
    makeRow({ soil: 20, alerts: ALERT_PUMP_TIMEOUT }),
    { deviceStatus: "online" }
  );
  assert.equal(locked.shouldSend, false);
  assert.equal(locked.reason, "pump_timeout_locked");

  const noWater = evaluateAutoPumpFromDb(
    makeRow({ soil: 20, alerts: ALERT_NO_WATER }),
    { deviceStatus: "online" }
  );
  assert.equal(noWater.shouldSend, false);
  assert.equal(noWater.reason, "no_water");
});
