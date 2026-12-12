#ifndef SENSOR_H
#define SENSOR_H

#include <stdint.h>

#define SENSOR_NAME_LEN 16
#define SENSOR_HISTORY_LEN 32

struct sensor {
    char name[SENSOR_NAME_LEN];
    int16_t history[SENSOR_HISTORY_LEN];
    uint8_t count;
};

void sensor_set_name(struct sensor *s, const char *name);
void sensor_record(struct sensor *s, int16_t value);
void sensor_format(const struct sensor *s, char *buf);
int16_t sensor_latest(const struct sensor *s);

#endif
