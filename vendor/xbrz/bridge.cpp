// Dream Course HD, xBRZ 1.9 WebAssembly adapter. GPL-3.0-only with the Snes9x permission in NOTICE.txt.
#include "xbrz.h"

// Largest independent region of the atlas is the sprite strip.
static constexpr int capacity = 512 * (1024 - 488);
static uint32_t pixels[capacity];
static uint32_t result[capacity * 6 * 6];

extern "C" uint32_t* input() { return pixels; }

extern "C" uint32_t* scale(int factor, int width, int height, int alpha, int first, int last)
{
    if (factor < 2 || factor > xbrz::SCALE_FACTOR_MAX || width <= 0 || height <= 0 ||
        width > capacity / height || first < 0 || last > height || last <= first)
        return nullptr;

    // Browser RGBA to little-endian ARGB. Only the two rows on either
    // side of the output slice can influence its boundary pixels.
    const int begin = (first > 2 ? first - 2 : 0) * width;
    const int end = (last + 2 < height ? last + 2 : height) * width;
    for (int i = begin; i < end; ++i) {
        const uint32_t p = pixels[i];
        pixels[i] = (p & 0xff00ff00u) | ((p & 255) << 16) | ((p >> 16) & 255);
    }
    xbrz::scale(factor, pixels, result, width, height,
                alpha ? xbrz::ColorFormat::argb : xbrz::ColorFormat::rgb, {}, first, last);
    // The fragment shader can read BGRA directly.
    return result + first * width * factor * factor;
}
