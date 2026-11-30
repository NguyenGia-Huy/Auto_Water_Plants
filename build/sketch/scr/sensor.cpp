#line 1 "/mnt/c516e717-3d35-4f30-9cab-b8d7c2236cdf/Projects/Teamwork_exam/AP_CLONE/Auto_Water_Plants/scr/sensor.cpp"
#include "sensor.h"
#include "config.h"
// #include <DHT.h>

// static DHT dht(PIN_DHT, DHT22);
static bool  g_soil_override_enabled = false;
static float g_soil_override_pct = 0.0f;
static bool  g_ema_ready = false;
static float g_ema_raw = 0.0f;
static float g_ema_mv = 0.0f;

static int trimmed_mean(int *samples, int count, int trim) {
  for (int i = 1; i < count; i++) {
    int key = samples[i];
    int j = i - 1;
    while (j >= 0 && samples[j] > key) {
      samples[j + 1] = samples[j];
      j--;
    }
    samples[j + 1] = key;
  }
  int start = (trim * 2 < count) ? trim : 0;
  int end = count - start;
  long sum = 0;
  for (int i = start; i < end; i++) sum += samples[i];
  return (int)((sum + (end - start) / 2) / (end - start));
}

bool sensor_begin() {
  analogReadResolution(12);
#if !SOIL_SIMULATION
  pinMode(PIN_SOIL, INPUT);
  analogSetPinAttenuation(PIN_SOIL, ADC_11db);
#endif
  g_ema_ready = false;
  // ADC being near a rail is a sensor/wiring diagnostic, not an ADC init failure.
  return true;
}

bool soil_raw_valid(int raw) {
  // ADC kep o 2 dau = day dut / chap mach
  return raw > 50 && raw < 4090;
}

float soil_raw_to_pct(int raw) {
  float pct = (float)(SOIL_ADC_DRY - raw) * 100.0f / (float)(SOIL_ADC_DRY - SOIL_ADC_WET);
  return constrain(pct, 0.0f, 100.0f);
}

bool soil_mv_valid(int mv) {
  return mv >= SOIL_MV_MIN && mv <= SOIL_MV_MAX;
}

float soil_mv_to_pct(int mv) {
  // Da thuc bac 2 theo Nagahage et al. (2019): theta(%) = a*V^2 + b*V + c
  float v = (float)mv / 1000.0f;
  float pct = (SOIL_POLY_A * v * v) + (SOIL_POLY_B * v) + SOIL_POLY_C;
  return constrain(pct, 0.0f, 100.0f);
}

bool sensor_set_soil_override(float soil_pct) {
  if (!(soil_pct >= 0.0f && soil_pct <= 100.0f)) return false;
  g_soil_override_pct = soil_pct;
  g_soil_override_enabled = true;
  return true;
}

void sensor_clear_soil_override() {
  g_soil_override_enabled = false;
  g_ema_ready = false;
}

void sensor_read(SensorData &out) {
  out.soil_raw = -1;
  out.soil_mv = -1;
  out.soil_real = false;
  if (g_soil_override_enabled) {
    out.soil_pct = g_soil_override_pct;
    out.soil_ok = true;
  } else {
#if SOIL_SIMULATION
    const uint32_t phase = millis() % SOIL_SIMULATION_PERIOD_MS;
    const float progress = (phase < SOIL_SIMULATION_PERIOD_MS / 2)
        ? (float)phase / (SOIL_SIMULATION_PERIOD_MS / 2)
        : (float)(SOIL_SIMULATION_PERIOD_MS - phase) / (SOIL_SIMULATION_PERIOD_MS / 2);
    out.soil_pct = SOIL_SIMULATION_MIN_PCT
        + progress * (SOIL_SIMULATION_MAX_PCT - SOIL_SIMULATION_MIN_PCT);
    out.soil_ok = true;
#else
    // Doc SOIL_SAMPLE_COUNT mau + loc Trimmed Mean (triet spike) + EMA (lam muot)
    int raw_samples[SOIL_SAMPLE_COUNT];
    int mv_samples[SOIL_SAMPLE_COUNT];
    for (int i = 0; i < SOIL_SAMPLE_COUNT; i++) {
      raw_samples[i] = analogRead(PIN_SOIL);
      mv_samples[i] = (int)analogReadMilliVolts(PIN_SOIL);
      delayMicroseconds(200);
    }
    int raw_clean = trimmed_mean(raw_samples, SOIL_SAMPLE_COUNT, SOIL_TRIM_COUNT);
    int mv_clean = trimmed_mean(mv_samples, SOIL_SAMPLE_COUNT, SOIL_TRIM_COUNT);

    bool sample_ok = SOIL_CALIB_POLY ? soil_mv_valid(mv_clean) : soil_raw_valid(raw_clean);
    if (sample_ok) {
      if (!g_ema_ready) {
        g_ema_raw = (float)raw_clean;
        g_ema_mv = (float)mv_clean;
        g_ema_ready = true;
      } else {
        g_ema_raw = SOIL_EMA_ALPHA * (float)raw_clean + (1.0f - SOIL_EMA_ALPHA) * g_ema_raw;
        g_ema_mv  = SOIL_EMA_ALPHA * (float)mv_clean  + (1.0f - SOIL_EMA_ALPHA) * g_ema_mv;
      }
      out.soil_raw = (int)(g_ema_raw + 0.5f);
      out.soil_mv  = (int)(g_ema_mv + 0.5f);
    } else {
      g_ema_ready = false;
      out.soil_raw = raw_clean;
      out.soil_mv  = mv_clean;
    }

    out.soil_real = true;
    out.soil_ok   = sample_ok;
    if (!out.soil_ok) {
      out.soil_pct = NAN;
    } else {
#if SOIL_CALIB_POLY
      out.soil_pct = soil_mv_to_pct(out.soil_mv);
#else
      out.soil_pct = soil_raw_to_pct(out.soil_raw);
#endif
    }
#endif
  }

  // DHT22 va cam bien muc nuoc de danh dau hint, chua doc trong phien ban nay.
  // float h = dht.readHumidity();
  // float t = dht.readTemperature();
  // out.dht_ok = !isnan(h) && !isnan(t);
  // out.hum = out.dht_ok ? h : NAN;
  // out.temp = out.dht_ok ? t : NAN;
  // out.water_ok = (digitalRead(PIN_WATER) == HIGH);
}
