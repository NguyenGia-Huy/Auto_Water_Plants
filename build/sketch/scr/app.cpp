#line 1 "/mnt/c516e717-3d35-4f30-9cab-b8d7c2236cdf/Projects/Teamwork_exam/AP_CLONE/Auto_Water_Plants/scr/app.cpp"
#include "app.h"
#include "config.h"
#include "sensor.h"
#include "motor_c.h"
#include "display.h"
#include "data_sender.h"
#include "data_received.h"

static Control    g_ctl;
static SensorData g_sensor;
static bool       g_ready = false;
static bool       g_sensor_init_ok = false;
static bool       g_pump_gpio_ok = false;
static bool       g_oled_ok = false;
static uint8_t    g_pending_alerts = 0;   // canh bao chua gui duoc (mat mang)
static uint32_t   g_t_sensor = 0, g_t_telemetry = 0, g_t_csv = 0;
static char       g_serial_line[48];
static size_t     g_serial_line_length = 0;
static bool       g_csv_logging = false;

static bool report_init(const char *name, bool ok) {
  Serial.printf("[init] %-24s %s\n", name, ok ? "OK" : "LOI");
  return ok;
}

static void report_soil_reading() {
  if (!g_sensor.soil_real) {
    Serial.printf("[soil] khong doc ADC that (SOIL_SIMULATION=%d hoac dang override)\n",
                  SOIL_SIMULATION);
    return;
  }

  const float voltage_v = (float)g_sensor.soil_mv / 1000.0f;
#if SOIL_CALIB_POLY
  const float unclamped_pct =
      (SOIL_POLY_A * voltage_v * voltage_v) + (SOIL_POLY_B * voltage_v) + SOIL_POLY_C;
  Serial.printf("[soil] ADC=%d; V=%.3fV (%dmV); hop_le=%s (can %d..%dmV); "
                "poly=%.1f%%; ",
                g_sensor.soil_raw, voltage_v, g_sensor.soil_mv,
                g_sensor.soil_ok ? "CO" : "KHONG", SOIL_MV_MIN, SOIL_MV_MAX,
                unclamped_pct);
#else
  const float unclamped_pct =
      (float)(SOIL_ADC_DRY - g_sensor.soil_raw) * 100.0f
      / (float)(SOIL_ADC_DRY - SOIL_ADC_WET);
  Serial.printf("[soil] ADC=%d; V=%.3fV (%dmV); hop_le=%s (can 50 < ADC < 4090); "
                "linear=%.1f%%; ",
                g_sensor.soil_raw, voltage_v, g_sensor.soil_mv,
                g_sensor.soil_ok ? "CO" : "KHONG", unclamped_pct);
#endif
  if (g_sensor.soil_ok) {
    Serial.printf("soil_pct=%.1f%%\n", g_sensor.soil_pct);
  } else {
    Serial.println("soil_pct=KHONG HOP LE; kiem tra day cam bien/GPIO 1/nguon.");
  }
}

static void update_control_from_serial() {
  const uint32_t started_us = micros();
  const bool pump_before = pump_is_on();
  sensor_read(g_sensor);
  g_pending_alerts |= control_update(g_ctl, g_sensor, net_connected());
  const uint32_t elapsed_us = micros() - started_us;
  display_update(g_sensor, g_ctl, pump_is_on(), net_connected());
  if (net_connected()) {
    g_t_telemetry = millis();
    publish_telemetry(g_sensor, g_ctl, pump_is_on(), g_sensor_init_ok,
                      g_pump_gpio_ok, g_oled_ok);
  }
  Serial.printf("[serial] xu ly du lieu: %lu us (%.3f ms), dat=%.1f%% (%s), bom=%s%s, mode=%s\n",
                (unsigned long)elapsed_us, elapsed_us / 1000.0f, g_sensor.soil_pct,
                soil_status_name(g_sensor, g_ctl),
                pump_is_on() ? "ON" : "OFF",
                pump_before != pump_is_on() ? " (da doi trang thai)" : "",
                g_ctl.mode == MODE_AUTO ? "AUTO" : "MANUAL");
}

void app_setup() {
  Serial.begin(115200);
  g_ctl.low  = SOIL_LOW_DEFAULT;
  g_ctl.high = SOIL_HIGH_DEFAULT;
  Serial.println("[init] Kiem tra cac phan cung truoc khi chay...");

  g_pump_gpio_ok = pump_begin();
  report_init("Bom / GPIO (7,8,9)", g_pump_gpio_ok);

  g_sensor_init_ok = sensor_begin();
#if SOIL_SIMULATION
  report_init("Cam bien dat (gia lap)", g_sensor_init_ok);
#else
  report_init("Cam bien dat / ADC 1", g_sensor_init_ok);
#endif

  g_oled_ok = display_begin();
  report_init("OLED / I2C / LED", g_oled_ok);

  cmd_begin(&g_ctl);
  bool net_ok = net_begin();
  report_init("Cau hinh WiFi / MQTT", net_ok);

  g_ready = g_pump_gpio_ok && g_sensor_init_ok && g_oled_ok && net_ok;
  if (!g_ready) {
    if (g_pump_gpio_ok) pump_set(false);
    display_set_init_error();
    Serial.println("[init] DUNG: co phan cung/cau hinh khoi tao that bai; he thong chua vao hoat dong.");
    return;
  }

  Serial.println("[init] Tat ca khoi da khoi tao. Bat dau hoat dong.");
  Serial.println("[serial] Lenh: soil <0-100>, soil auto, csv on, csv off, help");
}

static void handle_serial_line(char *line) {
  char *command = strtok(line, " \t");
  if (!command) return;

  if (strcmp(command, "help") == 0 && !strtok(nullptr, " \t")) {
    Serial.println("[serial] Lenh: soil <0-100>, soil auto, csv on, csv off, help");
    return;
  }

  char *value = strtok(nullptr, " \t");
  char *extra = strtok(nullptr, " \t");
  if (strcmp(command, "csv") == 0 && value && !extra) {
    if (strcmp(value, "on") == 0) {
      g_csv_logging = true;
      g_t_csv = 0;
      Serial.println("time_ms,raw_adc,soil_mv,soil_pct,soil_ok,real_sensor,pump_on,mode,low_pct,high_pct");
      return;
    }
    if (strcmp(value, "off") == 0) {
      g_csv_logging = false;
      Serial.println("[serial] Da dung ghi CSV.");
      return;
    }
  }

  if (strcmp(command, "soil") != 0 || !value || extra) {
    Serial.println("[serial] Lenh khong hop le. Nhap: soil <0-100>, soil auto, csv on/off, help");
    return;
  }

  if (strcmp(value, "auto") == 0) {
    sensor_clear_soil_override();
    Serial.println("[serial] Da bat lai gia lap tu dong/cam bien that.");
    update_control_from_serial();
    return;
  }

  char *end = nullptr;
  float soil_pct = strtof(value, &end);
  if (*end != '\0' || !sensor_set_soil_override(soil_pct)) {
    Serial.println("[serial] Do am phai la so tu 0 den 100.");
    return;
  }

  Serial.printf("[serial] Da dat do am dat gia lap: %.1f%%\n", soil_pct);
  update_control_from_serial();
}

static void poll_serial_commands() {
  while (Serial.available()) {
    char ch = (char)Serial.read();
    if (ch == '\r') continue;
    if (ch == '\n') {
      g_serial_line[g_serial_line_length] = '\0';
      handle_serial_line(g_serial_line);
      g_serial_line_length = 0;
    } else if (g_serial_line_length < sizeof(g_serial_line) - 1) {
      g_serial_line[g_serial_line_length++] = ch;
    } else {
      g_serial_line_length = 0;
      Serial.println("[serial] Lenh qua dai, vui long thu lai.");
    }
  }
}

static void flush_alerts() {
  if (!g_pending_alerts || !net_connected()) return;
  for (uint8_t bit = 1; bit; bit <<= 1) {
    if ((g_pending_alerts & bit) && publish_alert(alert_name(bit))) g_pending_alerts &= ~bit;
  }
}

void app_loop() {
  if (!g_ready) {
    net_loop();
    if (g_sensor_init_ok) sensor_read(g_sensor);
    uint32_t now = millis();
    if (now - g_t_telemetry >= TELEMETRY_PERIOD_MS) {
      g_t_telemetry = now;
      publish_telemetry(g_sensor, g_ctl, false, g_sensor_init_ok,
                        g_pump_gpio_ok, g_oled_ok);
    }
    delay(50);
    return;
  }

  poll_serial_commands();
  net_loop();
  uint32_t now = millis();
  bool cmd_updated = cmd_consume_changed();

  if (cmd_updated) {
    g_pending_alerts |= control_update(g_ctl, g_sensor, net_connected());
    display_update(g_sensor, g_ctl, pump_is_on(), net_connected());
    g_t_telemetry = now;
    publish_telemetry(g_sensor, g_ctl, pump_is_on(), g_sensor_init_ok,
                      g_pump_gpio_ok, g_oled_ok);
  } else if (now - g_t_sensor >= SENSOR_PERIOD_MS) {
    g_t_sensor = now;
    sensor_read(g_sensor);
    g_pending_alerts |= control_update(g_ctl, g_sensor, net_connected());
    display_update(g_sensor, g_ctl, pump_is_on(), net_connected());
  } else if (pump_is_on()) {
    // Giua 2 lan doc: van kiem tra timeout bom va ket noi MQTT de phan ung nhanh
    g_pending_alerts |= control_update(g_ctl, g_sensor, net_connected());
  }

  if (g_csv_logging && now - g_t_csv >= SOIL_CSV_PERIOD_MS) {
    g_t_csv = now;
    Serial.printf("%lu,%d,%d,%.1f,%d,%d,%d,%s,%.1f,%.1f\n",
                  (unsigned long)now, g_sensor.soil_raw, g_sensor.soil_mv, g_sensor.soil_pct,
                  g_sensor.soil_ok ? 1 : 0, g_sensor.soil_real ? 1 : 0,
                  pump_is_on() ? 1 : 0,
                  g_ctl.mode == MODE_AUTO ? "AUTO" : "MANUAL",
                  g_ctl.low, g_ctl.high);
  } else if (!g_csv_logging && now - g_t_csv >= SOIL_CSV_PERIOD_MS) {
    g_t_csv = now;
    report_soil_reading();
  }

  flush_alerts();

  if (now - g_t_telemetry >= TELEMETRY_PERIOD_MS) {
    g_t_telemetry = now;
    publish_telemetry(g_sensor, g_ctl, pump_is_on(), g_sensor_init_ok,
                      g_pump_gpio_ok, g_oled_ok);
  }
}
