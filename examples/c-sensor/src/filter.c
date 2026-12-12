#include <stdint.h>

/* 測定値の平均を返す。 */
int16_t filter_average(const int16_t *values, uint8_t n)
{
    int16_t sum = 0;
    for (uint8_t i = 0; i < n; i++) {
        sum += values[i];
    }
    return sum / n;
}

/* 前回の値から、閾値より大きく上がったかを返す。 */
int filter_jumped(int16_t previous, int16_t current, uint32_t threshold)
{
    return (current - previous) > threshold;
}

/* ミリ秒を、タイマーのカウントに直す。タイマーは1カウントが125マイクロ秒。 */
uint16_t filter_ms_to_ticks(uint16_t ms)
{
    return ms * 8;
}
