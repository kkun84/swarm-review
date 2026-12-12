#include <stdint.h>

static uint8_t data_ready;
static uint16_t latest_raw;

/* AD変換が終わった時の割り込み。 */
void adc_isr(uint16_t raw)
{
    latest_raw = raw;
    data_ready = 1;
}

/* AD変換が終わるまで待ち、変換した値を返す。 */
uint16_t adc_wait(void)
{
    while (!data_ready) {
    }
    data_ready = 0;
    return latest_raw;
}
