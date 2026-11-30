#line 1 "/mnt/c516e717-3d35-4f30-9cab-b8d7c2236cdf/Projects/Teamwork_exam/AP_CLONE/Auto_Water_Plants/scr/display.cpp"
#include "display.h"
#include "config.h"
#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <driver/gpio.h>

static Adafruit_SSD1306 oled(128, 64, &Wire, -1);
static bool oled_ok = false;
static bool leds_ok = false;

bool display_begin() {
  gpio_config_t led_config = {};
  led_config.pin_bit_mask = (1ULL << PIN_LED_GREEN)
                          | (1ULL << PIN_LED_YELLOW)
                          | (1ULL << PIN_LED_RED);
  led_config.mode = GPIO_MODE_OUTPUT;
  led_config.pull_up_en = GPIO_PULLUP_DISABLE;
  led_config.pull_down_en = GPIO_PULLDOWN_DISABLE;
  led_config.intr_type = GPIO_INTR_DISABLE;
  if (gpio_config(&led_config) != ESP_OK
      || gpio_set_level((gpio_num_t)PIN_LED_GREEN, 0) != ESP_OK
      || gpio_set_level((gpio_num_t)PIN_LED_YELLOW, 0) != ESP_OK
      || gpio_set_level((gpio_num_t)PIN_LED_RED, 0) != ESP_OK) {
    Serial.println("[init] Loi khi cau hinh GPIO den trang thai (39, 40, 41).");
    return false;
  }
  // Dang ky GPIO voi Arduino-ESP32 v3 periman de digitalWrite() hoat dong
  pinMode(PIN_LED_GREEN, OUTPUT);
  pinMode(PIN_LED_YELLOW, OUTPUT);
  pinMode(PIN_LED_RED, OUTPUT);
  digitalWrite(PIN_LED_GREEN, LOW);
  digitalWrite(PIN_LED_YELLOW, LOW);
  digitalWrite(PIN_LED_RED, LOW);
  leds_ok = true;

  if (!Wire.begin(PIN_OLED_SDA, PIN_OLED_SCL)) {
    Serial.println("[init] Loi khoi tao bus I2C OLED (SDA=5, SCL=4).");
    return false;
  }
  oled_ok = oled.begin(SSD1306_SWITCHCAPVCC, 0x3C);
  if (!oled_ok) {
    Serial.println("[init] Khong tim thay/khoi tao duoc OLED tai dia chi I2C 0x3C.");
    return false;
  }
  oled.clearDisplay();
  oled.display();
  return true;
}

void display_set_init_error() {
  if (leds_ok) gpio_set_level((gpio_num_t)PIN_LED_RED, 1);
}

void display_update(const SensorData &s, const Control &c, bool pump_on, bool net_ok) {
  digitalWrite(PIN_LED_GREEN,  c.active == 0 ? HIGH : LOW);
  digitalWrite(PIN_LED_YELLOW, pump_on ? HIGH : LOW);
  digitalWrite(PIN_LED_RED,    c.active != 0 ? HIGH : LOW);

  if (!oled_ok) return;
  oled.clearDisplay();
  oled.setTextColor(SSD1306_WHITE);
  oled.setTextSize(1);

  oled.setCursor(0, 0);
  oled.print(c.mode == MODE_AUTO ? "AUTO" : "MANUAL");
  oled.setCursor(70, 0);
  oled.print(net_ok ? "MQTT:OK" : "MQTT:--");

  oled.setCursor(0, 14);
  oled.print("Dat : ");
  if (s.soil_ok) {
    const char *st = soil_status_name(s, c);
    const char *label = (strcmp(st, "dry") == 0) ? "KHO"
                      : (strcmp(st, "wet") == 0) ? "DU" : "AM";
    oled.printf("%.0f%% %s", s.soil_pct, label);
  } else {
    oled.print("LOI");
  }

  oled.setCursor(0, 26);
  oled.print("Nhiet: de sau");

  oled.setCursor(0, 38);
  oled.print("KK  : de sau");

  oled.setCursor(0, 50);
  oled.printf("Bom:%s Nuoc:--", pump_on ? "ON" : "OFF");
  oled.display();
}
