#line 1 "/mnt/c516e717-3d35-4f30-9cab-b8d7c2236cdf/Projects/Teamwork_exam/AP_CLONE/Auto_Water_Plants/scr/data_received.h"
#pragma once
#include <Arduino.h>
#include <PubSubClient.h>
#include "motor_c.h"

// Gan doi tuong Control de lenh MQTT chinh sua.
void cmd_begin(Control *ctl);
// Goi sau moi lan ket noi MQTT thanh cong.
void cmd_subscribe(PubSubClient &mqtt);
// Callback cho PubSubClient.
void cmd_on_message(char *topic, uint8_t *payload, unsigned int len);

// Ham thuan de test: xu ly lenh theo ten (vd "mode", "pump", "threshold").
// Tra ve true neu lenh hop le va da ap dung.
bool cmd_apply(Control &c, const String &name, const String &payload);

// Tra ve true (va xoa co) neu vua nhan lenh MQTT hop le can cap nhat ngay.
bool cmd_consume_changed();
