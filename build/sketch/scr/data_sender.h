#line 1 "/mnt/c516e717-3d35-4f30-9cab-b8d7c2236cdf/Projects/Teamwork_exam/AP_CLONE/Auto_Water_Plants/scr/data_sender.h"
#pragma once
#include <Arduino.h>
#include "sensor.h"
#include "motor_c.h"

bool net_begin();
void net_loop();            // khong chan; tu reconnect WiFi/MQTT
bool net_connected();
bool publish_telemetry(const SensorData &s, const Control &c, bool pump_on,
                       bool soil_init_ok, bool pump_gpio_ok, bool oled_ok);
bool publish_alert(const char *type);
