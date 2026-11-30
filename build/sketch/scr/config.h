#line 1 "/mnt/c516e717-3d35-4f30-9cab-b8d7c2236cdf/Projects/Teamwork_exam/AP_CLONE/Auto_Water_Plants/scr/config.h"
#pragma once
// ---- Cau hinh toan he thong (ESP32-S3, 1 chau cay) ----

// --- Chan GPIO (theo README) ---
#define PIN_LED_GREEN 39  // OK
#define PIN_LED_YELLOW 40 // dang tuoi
#define PIN_LED_RED 41    // canh bao / loi
#define PIN_SOIL 1        // do am dat (ADC)
#define PIN_DHT 2         // DHT22
#define PIN_OLED_SCL 4
#define PIN_OLED_SDA 5
#define PIN_L298N_EN 7  // ENA: bat/tat kenh A (thao jumper ENA tren module)
#define PIN_L298N_IN1 8 // IN1: chieu quay bom
#define PIN_L298N_IN2 9 // IN2: chieu quay bom
#define PIN_WATER 6 // cam bien muc nuoc (so): LOW = het nuoc

// --- Gia lap cam bien dat de thu he thong ---
#define SOIL_SIMULATION 0 // doi thanh 0 de doc cam bien dat that
#define SOIL_SIMULATION_MIN_PCT 20.0f
#define SOIL_SIMULATION_MAX_PCT 70.0f
#define SOIL_SIMULATION_PERIOD_MS 120000UL // chu ky 20% -> 70% -> 20%

// --- Loc nhieu cam bien dat (Trimmed Mean + EMA) ---
#define SOIL_SAMPLE_COUNT 15   // so mau ADC/mV moi chu ky (so le >= 5)
#define SOIL_TRIM_COUNT   3    // bo 3 mau nho nhat + 3 mau lon nhat de triet spike
#define SOIL_EMA_ALPHA    0.2f // loc thong thap EMA (0 < alpha <= 1)

// --- Hieu chuan do am dat theo Nagahage et al. (2019), MDPI Agriculture 9(7), 141 ---
// 1 = Da thuc bac 2 theo dien ap V (Volt): soil_pct = a*V^2 + b*V + c
// 0 = Tuyen tinh 2 diem theo ADC tho (SOIL_ADC_DRY / SOIL_ADC_WET)
#define SOIL_CALIB_POLY 1
// He so khoi dau cho cam bien v1.2 nguon 3.3V.
// Chay `node tools/calibrate_nagahage.mjs <file.csv>` voi mau dat that de cap nhat a, b, c.
#define SOIL_POLY_A   16.369f
#define SOIL_POLY_B -131.994f
#define SOIL_POLY_C  230.150f
#define SOIL_MV_MIN  300  // mV toi thieu hop le (duoi muc nay = chap GND)
#define SOIL_MV_MAX 3100  // mV toi da hop le (tren muc nay = dut day / chap 3.3V)

// --- Hieu chuan tuyen tinh 2 diem du phong (khi SOIL_CALIB_POLY = 0) ---
#define SOIL_ADC_DRY 3200 // gia tri ADC khi de ngoai khong khi (0%)
#define SOIL_ADC_WET 1400 // gia tri ADC khi ngam nuoc (100%)

// --- Nguong tuoi mac dinh (%), co the doi qua MQTT ---
#define SOIL_LOW_DEFAULT 30.0f  // duoi nguong -> bat bom
#define SOIL_HIGH_DEFAULT 60.0f // dat nguong -> tat bom

// --- An toan ---
#define PUMP_MAX_RUN_MS 60000UL // bom chay lien tuc toi da

// --- Chu ky ---
#define SENSOR_PERIOD_MS 250UL
#define SOIL_CSV_PERIOD_MS 1000UL
#define TELEMETRY_PERIOD_MS 2000UL

// --- WiFi / MQTT (sua truoc khi nap) ---
#define WIFI_SSID "VIETTEL_NHA TRO"
#define WIFI_PASS "hung1996"
#define MQTT_HOST "192.168.1.117"
#define MQTT_PORT 1883
#define MQTT_USER "plantuser"
#define MQTT_PASS "123456"
#define PLANT_ID "1" // doi so chau khi mo rong
#define TOPIC_PREFIX "plant/" PLANT_ID "/"
