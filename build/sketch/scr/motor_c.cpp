#line 1 "/mnt/c516e717-3d35-4f30-9cab-b8d7c2236cdf/Projects/Teamwork_exam/AP_CLONE/Auto_Water_Plants/scr/motor_c.cpp"
#include "motor_c.h"
#include "config.h"
#include <driver/gpio.h>

static bool     g_on = false;
static uint32_t g_start = 0;

bool pump_begin() {
  gpio_config_t config = {};
  config.pin_bit_mask = (1ULL << PIN_L298N_EN)
                      | (1ULL << PIN_L298N_IN1)
                      | (1ULL << PIN_L298N_IN2);
  config.mode = GPIO_MODE_OUTPUT;
  config.pull_up_en = GPIO_PULLUP_DISABLE;
  config.pull_down_en = GPIO_PULLDOWN_DISABLE;
  config.intr_type = GPIO_INTR_DISABLE;
  esp_err_t config_result = gpio_config(&config);
  esp_err_t en_result = gpio_set_level((gpio_num_t)PIN_L298N_EN, 0);
  esp_err_t in1_result = gpio_set_level((gpio_num_t)PIN_L298N_IN1, 0);
  esp_err_t in2_result = gpio_set_level((gpio_num_t)PIN_L298N_IN2, 0);
  if (config_result != ESP_OK || en_result != ESP_OK
      || in1_result != ESP_OK || in2_result != ESP_OK) {
    g_on = false;
    return false;
  }
  // Dang ky GPIO voi Arduino-ESP32 v3 periman de digitalWrite() hoat dong
  pinMode(PIN_L298N_EN, OUTPUT);
  pinMode(PIN_L298N_IN1, OUTPUT);
  pinMode(PIN_L298N_IN2, OUTPUT);
  digitalWrite(PIN_L298N_EN, LOW);
  digitalWrite(PIN_L298N_IN1, LOW);
  digitalWrite(PIN_L298N_IN2, LOW);
  g_on = false;
  return true;
}

void pump_set(bool on) {
  if (on == g_on) return;
  if (on) {
    gpio_set_level((gpio_num_t)PIN_L298N_IN1, 1);
    gpio_set_level((gpio_num_t)PIN_L298N_IN2, 0);
    gpio_set_level((gpio_num_t)PIN_L298N_EN, 1);
    g_start = millis();
  } else {
    gpio_set_level((gpio_num_t)PIN_L298N_EN, 0);
    gpio_set_level((gpio_num_t)PIN_L298N_IN1, 0);
    gpio_set_level((gpio_num_t)PIN_L298N_IN2, 0);
  }
  g_on = on;
}

bool pump_is_on() { return g_on; }
uint32_t pump_run_ms() { return g_on ? millis() - g_start : 0; }

const char *soil_status_name(const SensorData &s, const Control &c) {
  if (!s.soil_ok || isnan(s.soil_pct)) return "error";
  if (s.soil_pct < c.low)  return "dry";
  if (s.soil_pct >= c.high) return "wet";
  return "moist";
}

bool control_decide(const Control &c, const SensorData &s, bool pump_on,
                    uint32_t run_ms, bool net_ok, uint8_t *raised, bool *lock_now) {
  uint8_t r = 0;
  // Quyet dinh bat/tat bom do web gui qua MQTT (ca auto tu DB lan manual)
  bool want = c.pump_req;
  *lock_now = false;

  if (!s.soil_ok) r |= ALERT_SENSOR_FAIL;

  // Bao ve an toan cuc bo: o che do auto, tat bom neu cam bien loi hoac mat MQTT
  if (c.mode == MODE_AUTO && (!s.soil_ok || !net_ok)) {
    want = false;
  }

  if (!s.water_ok) { r |= ALERT_NO_WATER; want = false; }

  if (pump_on && run_ms >= PUMP_MAX_RUN_MS) { *lock_now = true; }
  if (c.locked || *lock_now) { r |= ALERT_PUMP_TIMEOUT; want = false; }

  *raised = r;
  return want;
}

uint8_t control_update(Control &c, const SensorData &s, bool net_ok) {
  if ((c.mode == MODE_AUTO && (!net_ok || !s.soil_ok)) || !s.water_ok) {
    c.pump_req = false;
  }
  uint8_t raised; bool lock_now;
  bool want = control_decide(c, s, pump_is_on(), pump_run_ms(), net_ok, &raised, &lock_now);
  if (lock_now) { c.locked = true; c.pump_req = false; }
  pump_set(want);
  uint8_t fresh = raised & ~c.active;
  c.active = raised;
  return fresh;
}

const char *alert_name(uint8_t bit) {
  switch (bit) {
    case ALERT_SENSOR_FAIL:  return "SENSOR_FAIL";
    case ALERT_NO_WATER:     return "NO_WATER";
    case ALERT_PUMP_TIMEOUT: return "PUMP_TIMEOUT";
    default:                 return "UNKNOWN";
  }
}
