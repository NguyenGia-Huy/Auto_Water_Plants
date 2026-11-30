#line 1 "/mnt/c516e717-3d35-4f30-9cab-b8d7c2236cdf/Projects/Teamwork_exam/AP_CLONE/Auto_Water_Plants/scr/sensor.h"
#pragma once
#include <Arduino.h>

struct SensorData {
  float soil_pct = NAN;   // 0..100
  bool  soil_ok  = false; // false = cam bien dat loi
  int   soil_raw = -1;    // ADC da loc; -1 neu dang mo phong/ghi de
  int   soil_mv  = -1;    // Dien ap da loc (mV, hieu chuan eFuse); -1 neu mo phong/ghi de
  bool  soil_real = false;
  float temp     = NAN;   // DHT22 chua duoc doc
  float hum      = NAN;   // DHT22 chua duoc doc
  bool  dht_ok   = false; // DHT22 chua duoc doc
  bool  water_ok = true;  // tam cho phep bom khi chua doc cam bien muc nuoc
};

bool sensor_begin();
void sensor_read(SensorData &out);
bool sensor_set_soil_override(float soil_pct);
void sensor_clear_soil_override();

// Ham thuan, de test tren may: ADC / mV -> %
float soil_raw_to_pct(int raw);
bool  soil_raw_valid(int raw);
float soil_mv_to_pct(int mv);
bool  soil_mv_valid(int mv);
