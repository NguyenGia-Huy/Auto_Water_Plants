#line 1 "/mnt/c516e717-3d35-4f30-9cab-b8d7c2236cdf/Projects/Teamwork_exam/AP_CLONE/Auto_Water_Plants/scr/data_sender.cpp"
#include "data_sender.h"
#include "data_received.h"
#include "config.h"
#include <WiFi.h>
#include <PubSubClient.h>
#include <Preferences.h>
#include <WebServer.h>

static WiFiClient   g_wifi;
static PubSubClient g_mqtt(g_wifi);
static Preferences  g_preferences;
static WebServer    g_setup_server(80);
static uint32_t     g_last_try = 0;
static String       g_setup_ssid;
static bool         g_preferences_ready = false;

static bool is_setup_client() {
  const IPAddress client_ip = g_setup_server.client().remoteIP();
  const IPAddress ap_ip = WiFi.softAPIP();
  const IPAddress subnet = WiFi.softAPSubnetMask();
  for (size_t i = 0; i < 4; i++) {
    if ((client_ip[i] & subnet[i]) != (ap_ip[i] & subnet[i])) return false;
  }
  return true;
}

static void handle_setup_page() {
  if (!is_setup_client()) {
    g_setup_server.send(403, "text/plain; charset=utf-8", "Chi truy cap trang nay khi ket noi Wi-Fi cau hinh ESP32.");
    return;
  }

  static const char page[] PROGMEM = R"HTML(
<!doctype html><html lang="vi"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Cấu hình Wi-Fi ESP32</title>
<style>
body{font:16px system-ui,sans-serif;max-width:520px;margin:40px auto;padding:0 18px;color:#18382c;background:#f3f7f3}
main{background:white;padding:24px;border-radius:16px;box-shadow:0 8px 28px #17352b18}
label{display:block;margin:18px 0 6px}input{box-sizing:border-box;width:100%;padding:12px;border:1px solid #ccd9cf;border-radius:8px;font:inherit}
button{margin-top:20px;padding:12px 18px;background:#36895e;color:white;border:0;border-radius:8px;font:inherit;font-weight:700}
#status{line-height:1.5;color:#52705e;white-space:pre-line}
</style></head><body><main><h1>Cài đặt Wi-Fi</h1>
<p>Nhập Wi-Fi mà ESP32 sẽ dùng để kết nối Internet và MQTT. Mật khẩu sẽ không được hiển thị lại.</p>
<form method="post" action="/save">
<label for="ssid">Tên Wi-Fi (SSID)</label><input id="ssid" name="ssid" maxlength="32" required autocomplete="off">
<label for="password">Mật khẩu Wi-Fi</label><input id="password" name="password" type="password" maxlength="63" autocomplete="new-password">
<button type="submit">Lưu và kết nối</button></form>
<p id="status">Đang kiểm tra kết nối...</p>
<script>
async function check(){try{const r=await fetch('/status',{cache:'no-store'});const s=await r.json();document.querySelector('#status').textContent=s.connected?'Đã kết nối Wi-Fi. IP: '+s.ip+'\nMQTT: '+(s.mqtt?'đã kết nối':'đang kết nối'):'Chưa kết nối Wi-Fi. Hãy kiểm tra tên/mật khẩu.'}catch{document.querySelector('#status').textContent='Không đọc được trạng thái.'}}
check();setInterval(check,3000);
</script></main></body></html>)HTML";
  g_setup_server.sendHeader("Cache-Control", "no-store");
  g_setup_server.send(200, "text/html; charset=utf-8", page);
}

static void handle_save_wifi() {
  if (!is_setup_client()) {
    g_setup_server.send(403, "text/plain; charset=utf-8", "Chi truy cap trang nay khi ket noi Wi-Fi cau hinh ESP32.");
    return;
  }

  String ssid = g_setup_server.arg("ssid");
  String password = g_setup_server.arg("password");
  if (ssid.isEmpty() || ssid.length() > 32
      || (password.length() > 0 && (password.length() < 8 || password.length() > 63))) {
    g_setup_server.send(400, "text/plain; charset=utf-8",
                        "SSID phai tu 1-32 ky tu; mat khau Wi-Fi phai trong hoac tu 8-63 ky tu.");
    return;
  }

  const bool ssid_saved = g_preferences_ready
      && g_preferences.putString("ssid", ssid) > 0;
  bool password_saved;
  if (password.isEmpty()) {
    g_preferences.remove("password");
    password_saved = g_preferences.getString("password", "").isEmpty();
  } else {
    password_saved = g_preferences.putString("password", password) > 0;
  }
  if (!ssid_saved || !password_saved) {
    g_setup_server.send(500, "text/plain; charset=utf-8", "Khong luu duoc cau hinh Wi-Fi vao flash.");
    return;
  }

  g_mqtt.disconnect();
  WiFi.disconnect(false, false);
  WiFi.begin(ssid.c_str(), password.c_str());
  g_setup_server.send(200, "text/html; charset=utf-8",
      "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'>"
      "<h2>Da luu cau hinh</h2><p>ESP32 dang ket noi. Giu ket noi voi Wi-Fi cau hinh "
      "va theo doi trang thai tren trang truoc.</p><a href='/'>Quay lai</a>");
}

static void handle_wifi_status() {
  if (!is_setup_client()) {
    g_setup_server.send(403, "application/json", "{\"error\":\"forbidden\"}");
    return;
  }
  char status[160];
  snprintf(status, sizeof status,
           "{\"connected\":%s,\"ip\":\"%s\",\"mqtt\":%s}",
           WiFi.status() == WL_CONNECTED ? "true" : "false",
           WiFi.localIP().toString().c_str(),
           g_mqtt.connected() ? "true" : "false");
  g_setup_server.sendHeader("Cache-Control", "no-store");
  g_setup_server.send(200, "application/json", status);
}

static bool start_setup_access_point() {
  uint64_t chip_id = ESP.getEfuseMac();
  char suffix[7];
  snprintf(suffix, sizeof suffix, "%06X", (uint32_t)(chip_id & 0xFFFFFF));
  g_setup_ssid = String("PlantSetup-") + suffix;

  static const char password_chars[] =
      "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  char ap_password[13];
  for (size_t i = 0; i < sizeof ap_password - 1; i++) {
    ap_password[i] = password_chars[esp_random() % (sizeof password_chars - 1)];
  }
  ap_password[sizeof ap_password - 1] = '\0';

  if (!WiFi.softAPConfig(IPAddress(192, 168, 4, 1),
                         IPAddress(192, 168, 4, 1),
                         IPAddress(255, 255, 255, 0))
      || !WiFi.softAP(g_setup_ssid.c_str(), ap_password)) {
    Serial.println("[wifi-setup] Khong tao duoc diem truy cap cau hinh.");
    return false;
  }

  g_setup_server.on("/", HTTP_GET, handle_setup_page);
  g_setup_server.on("/save", HTTP_POST, handle_save_wifi);
  g_setup_server.on("/status", HTTP_GET, handle_wifi_status);
  g_setup_server.onNotFound([]() {
    if (!is_setup_client()) {
      g_setup_server.send(403, "text/plain; charset=utf-8", "Forbidden");
      return;
    }
    g_setup_server.sendHeader("Location", "/", true);
    g_setup_server.send(302, "text/plain", "");
  });
  g_setup_server.begin();

  Serial.printf("[wifi-setup] AP: %s\n", g_setup_ssid.c_str());
  Serial.printf("[wifi-setup] Mat khau AP (luu lai): %s\n", ap_password);
  Serial.println("[wifi-setup] Ket noi AP va mo http://192.168.4.1 de doi Wi-Fi.");
  return true;
}

bool net_begin() {
  if (!WiFi.mode(WIFI_AP_STA)) {
    Serial.println("[init] Khong khoi tao duoc WiFi o che do AP+station.");
    return false;
  }
  if (!WiFi.setAutoReconnect(true)) {
    Serial.println("[init] Khong cau hinh duoc tu ket noi lai WiFi.");
    return false;
  }
  if (!g_preferences.begin("plant-net", false)) {
    Serial.println("[init] Khong mo duoc bo nho cau hinh WiFi.");
    return false;
  }
  g_preferences_ready = true;
  if (!start_setup_access_point()) return false;

  String ssid = g_preferences.getString("ssid", "");
  String password;
  if (ssid.isEmpty()) {
    ssid = WIFI_SSID;
    password = WIFI_PASS;
  } else {
    password = g_preferences.getString("password", "");
  }
  if (!ssid.isEmpty()) {
    WiFi.begin(ssid.c_str(), password.c_str());
    Serial.printf("[wifi] Dang ket noi Wi-Fi da luu: %s\n", ssid.c_str());
  } else {
    Serial.println("[wifi] Chua co Wi-Fi da luu; hay vao trang cau hinh.");
  }

  g_mqtt.setServer(MQTT_HOST, MQTT_PORT);
  if (!g_mqtt.setBufferSize(512)) {
    Serial.println("[init] Khong cap phat duoc bo dem cho MQTT.");
    return false;
  }
  g_mqtt.setCallback(cmd_on_message);
  return true;
}

bool net_connected() { return WiFi.status() == WL_CONNECTED && g_mqtt.connected(); }

static void mqtt_try_connect() {
  String cid = "plant-" PLANT_ID "-" + String((uint32_t)ESP.getEfuseMac(), HEX);
  bool ok;
  const char *lwt = TOPIC_PREFIX "status";
  if (strlen(MQTT_USER)) ok = g_mqtt.connect(cid.c_str(), MQTT_USER, MQTT_PASS, lwt, 1, true, "offline");
  else                   ok = g_mqtt.connect(cid.c_str(), nullptr, nullptr, lwt, 1, true, "offline");
  if (ok) {
    g_mqtt.publish(lwt, "online", true);
    cmd_subscribe(g_mqtt);
    Serial.println("[mqtt] connected");
  } else {
    Serial.printf("[mqtt] fail rc=%d\n", g_mqtt.state());
  }
}

void net_loop() {
  g_setup_server.handleClient();
  if (WiFi.status() != WL_CONNECTED) return;     // setAutoReconnect lo phan WiFi
  if (!g_mqtt.connected()) {
    if (millis() - g_last_try >= 5000) { g_last_try = millis(); mqtt_try_connect(); }
    return;
  }
  g_mqtt.loop();
}

static void put_num(char *buf, size_t n, const char *key, float v, int dec) {
  size_t len = strlen(buf);
  if (isnan(v)) snprintf(buf + len, n - len, "\"%s\":null,", key);
  else          snprintf(buf + len, n - len, "\"%s\":%.*f,", key, dec, v);
}

bool publish_telemetry(const SensorData &s, const Control &c, bool pump_on,
                       bool soil_init_ok, bool pump_gpio_ok, bool oled_ok) {
  if (!g_mqtt.connected()) return false;
  char buf[512] = "{";
  put_num(buf, sizeof buf, "soil", s.soil_pct, 1);
  size_t len = strlen(buf);
  snprintf(buf + len, sizeof buf - len,
           "\"soil_raw\":%d,\"soil_init_ok\":%s,\"soil_ok\":%s,\"soil_real\":%s,\"soil_status\":\"%s\",",
           s.soil_raw, soil_init_ok ? "true" : "false",
           s.soil_ok ? "true" : "false", s.soil_real ? "true" : "false",
           soil_status_name(s, c));
  put_num(buf, sizeof buf, "temp", s.temp, 1);
  put_num(buf, sizeof buf, "hum", s.hum, 1);
  len = strlen(buf);
  snprintf(buf + len, sizeof buf - len,
           "\"dht_ok\":null,\"water_ok\":null,\"pump_gpio_ok\":%s,\"oled_ok\":%s,\"pump\":%s,\"mode\":\"%s\","
           "\"low\":%.1f,\"high\":%.1f,\"alerts\":%u}",
           pump_gpio_ok ? "true" : "false", oled_ok ? "true" : "false",
           pump_on ? "true" : "false",
           c.mode == MODE_AUTO ? "auto" : "manual", c.low, c.high, c.active);
  return g_mqtt.publish(TOPIC_PREFIX "telemetry", buf);
}

bool publish_alert(const char *type) {
  if (!g_mqtt.connected()) return false;
  char buf[64];
  snprintf(buf, sizeof buf, "{\"type\":\"%s\"}", type);
  return g_mqtt.publish(TOPIC_PREFIX "alert", buf);
}
