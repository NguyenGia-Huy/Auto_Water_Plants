#line 1 "/mnt/c516e717-3d35-4f30-9cab-b8d7c2236cdf/Projects/Teamwork_exam/AP_CLONE/Auto_Water_Plants/scr/display.h"
#pragma once
#include <Arduino.h>
#include "sensor.h"
#include "motor_c.h"

bool display_begin();
void display_set_init_error();
// alerts = c.active; net_ok = WiFi+MQTT da ket noi
void display_update(const SensorData &s, const Control &c, bool pump_on, bool net_ok);
