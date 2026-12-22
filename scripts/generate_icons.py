#!/usr/bin/env python3
"""
Generates standalone Para Book SVG, PNG, and ICO icons in static/images/ and /favicon.ico
with zero external Python dependencies.
"""
import os
import struct
import zlib

PROJECT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
IMG_DIR = os.path.join(PROJECT_DIR, 'static', 'images')

SVG_TEMPLATE = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="{size}" height="{size}">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#3b82f6"/>
      <stop offset="100%" stop-color="#1d4ed8"/>
    </linearGradient>
  </defs>
  <rect x="0" y="0" width="512" height="512" rx="{rx}" fill="url(#bg)"/>
  <g fill="#ffffff">
    <path d="M128 132c0-17.7 14.3-32 32-32h192c26.5 0 48 21.5 48 48v224c0 17.7-14.3 32-32 32H164c-19.9 0-36-16.1-36-36V132zm40 12v192h184V148c0-8.8-7.2-16-16-16H176c-4.4 0-8 3.6-8 12zm0 220c0 6.6 5.4 12 12 12h172v-20H180c-6.6 0-12 3.4-12 8z"/>
    <path d="M292 132h44v98l-22-16-22 16v-98z" fill="#93c5fd"/>
  </g>
</svg>
"""


def write_png(path, width, height, maskable=False):
    rad = 0.0 if maskable else width * 0.22
    rows = []
    # Normalized book emblem coordinates [0..1]
    pad = 0.26 if maskable else 0.22
    bx0, bx1 = pad, 1.0 - pad
    by0, by1 = pad * 0.95, 1.0 - pad * 0.95

    for y in range(height):
        row = bytearray([0])  # filter type 0
        ny = (y + 0.5) / height
        for x in range(width):
            nx = (x + 0.5) / width

            # Rounded rect alpha
            alpha = 255
            if not maskable:
                dx = max(rad - (x + 0.5), 0.0, (x + 0.5) - (width - rad))
                dy = max(rad - (y + 0.5), 0.0, (y + 0.5) - (height - rad))
                dist = (dx * dx + dy * dy) ** 0.5
                if dist > rad + 0.6:
                    row.extend((0, 0, 0, 0))
                    continue
                elif dist > rad - 0.6:
                    alpha = int(max(0.0, min(1.0, rad + 0.6 - dist)) * 255)

            # Diagonal blue gradient (#3b82f6 -> #1d4ed8)
            t = (nx + ny) * 0.5
            r = int(59 * (1 - t) + 29 * t)
            g = int(130 * (1 - t) + 78 * t)
            b = int(246 * (1 - t) + 216 * t)

            # Book cover & spine shape
            if bx0 <= nx <= bx1 and by0 <= ny <= by1:
                spine_w = (bx1 - bx0) * 0.13
                bottom_band = by1 - (by1 - by0) * 0.14
                # Bookmark ribbon at top-right
                rib_x0 = bx0 + (bx1 - bx0) * 0.60
                rib_x1 = bx0 + (bx1 - bx0) * 0.78
                rib_y1 = by0 + (by1 - by0) * 0.42
                notch_y = rib_y1 - abs((nx - (rib_x0 + rib_x1) * 0.5) / ((rib_x1 - rib_x0) * 0.5)) * (by1 - by0) * 0.07

                if rib_x0 <= nx <= rib_x1 and by0 <= ny <= notch_y:
                    r, g, b = 251, 191, 36  # warm gold bookmark (#fbbf24)
                elif bottom_band <= ny <= by1 - (by1 - by0) * 0.04 and nx >= bx0 + spine_w * 0.7:
                    r, g, b = 226, 232, 240  # pages edge (#e2e8f0)
                elif nx <= bx0 + spine_w:
                    r, g, b = 219, 234, 254  # spine highlight (#dbeafe)
                else:
                    r, g, b = 255, 255, 255  # crisp white book cover

            row.extend((r, g, b, alpha))
        rows.append(bytes(row))

    raw = b''.join(rows)

    def chunk(tag, data):
        return (
            struct.pack('>I', len(data))
            + tag
            + data
            + struct.pack('>I', zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    png = (
        b'\x89PNG\r\n\x1a\n'
        + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 6, 0, 0, 0))
        + chunk(b'IDAT', zlib.compress(raw, 9))
        + chunk(b'IEND', b'')
    )
    with open(path, 'wb') as f:
        f.write(png)
    return png


def write_ico(path, png_32_bytes):
    # Modern ICO container wrapping a 32x32 PNG payload
    header = struct.pack('<HHH', 0, 1, 1)
    entry = struct.pack('<BBBBHHII', 32, 32, 0, 0, 1, 32, len(png_32_bytes), 6 + 16)
    with open(path, 'wb') as f:
        f.write(header + entry + png_32_bytes)


def main():
    os.makedirs(IMG_DIR, exist_ok=True)
    with open(os.path.join(IMG_DIR, 'icon-192.svg'), 'w', encoding='utf-8') as f:
        f.write(SVG_TEMPLATE.format(size=192, rx=108))
    with open(os.path.join(IMG_DIR, 'icon-512.svg'), 'w', encoding='utf-8') as f:
        f.write(SVG_TEMPLATE.format(size=512, rx=108))
    with open(os.path.join(IMG_DIR, 'icon-maskable.svg'), 'w', encoding='utf-8') as f:
        f.write(SVG_TEMPLATE.format(size=512, rx=0))

    png32 = write_png(os.path.join(IMG_DIR, 'favicon-32.png'), 32, 32, maskable=False)
    write_ico(os.path.join(PROJECT_DIR, 'favicon.ico'), png32)
    write_png(os.path.join(IMG_DIR, 'apple-touch-icon.png'), 180, 180, maskable=True)
    write_png(os.path.join(IMG_DIR, 'icon-192.png'), 192, 192, maskable=False)
    write_png(os.path.join(IMG_DIR, 'icon-512.png'), 512, 512, maskable=False)
    write_png(os.path.join(IMG_DIR, 'icon-maskable-192.png'), 192, 192, maskable=True)
    write_png(os.path.join(IMG_DIR, 'icon-maskable-512.png'), 512, 512, maskable=True)
    print(f'Generated Para Book SVG, PNG & ICO icons in {IMG_DIR}')


if __name__ == '__main__':
    main()
