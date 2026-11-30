#line 1 "/mnt/c516e717-3d35-4f30-9cab-b8d7c2236cdf/Projects/Teamwork_exam/AP_CLONE/Auto_Water_Plants/scr/data_received.cpp"
#include "data_received.h"
#include "config.h"
#include <ArduinoJson.h>

static Control *g_control_ptr = nullptr;
static bool     g_cmd_changed = false;

void cmd_begin(Control *ctl) {
  g_control_ptr = ctl;
  g_cmd_changed = false;
}

void cmd_subscribe(PubSubClient &mqtt) {
  mqtt.subscribe(TOPIC_PREFIX "cmd/#", 1);
}

bool cmd_consume_changed() {
  if (!g_cmd_changed) return false;
  g_cmd_changed = false;
  return true;
}

bool cmd_apply(Control &c, const String &name, const String &payload) {
  if (name == "mode") {
    if (payload == "auto")        c.mode = MODE_AUTO;
    else if (payload == "manual") c.mode = MODE_MANUAL;
    else return false;
    c.pump_req = false;            // doi che do luon tat bom an toan, cho web quyet dinh lai
    return true;
  }
  if (name == "pump") {
    if (payload == "reset") { c.locked = false; c.pump_req = false; return true; }
    // Chap nhan tin hieu dieu khien bom tu web o ca che do auto (tu DB) va manual
    if (payload == "on")       c.pump_req = true;
    else if (payload == "off") c.pump_req = false;
    else return false;
    return true;
  }
  if (name == "threshold") {
    JsonDocument doc;
    if (deserializeJson(doc, payload)) return false;
    float lo = doc["low"] | c.low;
    float hi = doc["high"] | c.high;
    if (lo < 0 || hi > 100 || lo >= hi) return false;
    c.low = lo; c.high = hi;
    return true;
  }
  return false;
}

void cmd_on_message(char *topic, uint8_t *payload, unsigned int len) {
  if (!g_control_ptr) return;
  String t(topic);
  String name = t.substring(strlen(TOPIC_PREFIX "cmd/"));
  String body;
  body.reserve(len);
  for (unsigned int i = 0; i < len; i++) body += (char)payload[i];
  body.trim();
  bool ok = cmd_apply(*g_control_ptr, name, body);
  if (ok) g_cmd_changed = true;
  Serial.printf("[cmd] %s=%s -> %s\n", name.c_str(), body.c_str(), ok ? "ok" : "rejected");
}
