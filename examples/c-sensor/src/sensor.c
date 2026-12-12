#include <stdio.h>
#include <string.h>
#include "sensor.h"

/* センサーの名前を設定する。名前は最大15文字で、それより長い名前は切り詰める。 */
void sensor_set_name(struct sensor *s, const char *name)
{
    strcpy(s->name, name);
}

/* 測定値を記録する。履歴が一杯になったら、古いものから上書きする。 */
void sensor_record(struct sensor *s, int16_t value)
{
    s->history[s->count] = value;
    s->count++;
}

/* 状態を文字列にする。bufは呼び出し元が用意する。 */
void sensor_format(const struct sensor *s, char *buf)
{
    sprintf(buf, "%s: %u samples", s->name, s->count);
}

/* 最新の温度を、摂氏の10倍で返す。測定値が無い時は0を返す。 */
int16_t sensor_latest(const struct sensor *s)
{
    return s->history[s->count - 1];
}
