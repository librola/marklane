#!/usr/bin/env python3
"""Generate clean sRGB 64x64 and 256x256 PNG icons for fnOS without external dependencies."""

from __future__ import annotations

import math
import struct
import zlib
from pathlib import Path


def write_png(path: Path, width: int, height: int, rgba: bytes) -> None:
    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    raw_rows = bytearray()
    stride = width * 4
    for y in range(height):
        raw_rows.append(0)
        raw_rows.extend(rgba[y * stride : (y + 1) * stride])

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(bytes(raw_rows), level=9))
        + chunk(b"IEND", b"")
    )
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(png)


def clamp(v: float, lo: float = 0.0, hi: float = 1.0) -> float:
    return max(lo, min(hi, v))


def dist_segment(px: float, py: float, ax: float, ay: float, bx: float, by: float) -> float:
    vx, vy = bx - ax, by - ay
    wx, wy = px - ax, py - ay
    c1 = vx * wx + vy * wy
    if c1 <= 0:
        return math.hypot(px - ax, py - ay)
    c2 = vx * vx + vy * vy
    if c2 <= c1:
        return math.hypot(px - bx, py - by)
    t = c1 / c2
    return math.hypot(px - (ax + t * vx), py - (ay + t * vy))


def render_icon(size: int) -> bytes:
    buf = bytearray(size * size * 4)
    r_corner = size * 0.22
    half = size / 2.0
    box = half - size * 0.04

    # Stylized "M" + subtle markdown down-arrow motif in crisp white over cobalt gradient
    stroke = size * 0.072
    m_pts = [
        (size * 0.25, size * 0.69),
        (size * 0.25, size * 0.31),
        (size * 0.44, size * 0.54),
        (size * 0.63, size * 0.31),
        (size * 0.63, size * 0.69),
    ]
    arrow_segs = [
        (size * 0.77, size * 0.36, size * 0.77, size * 0.66),
        (size * 0.69, size * 0.57, size * 0.77, size * 0.66),
        (size * 0.85, size * 0.57, size * 0.77, size * 0.66),
    ]

    for y in range(size):
        for x in range(size):
            px, py = x + 0.5, y + 0.5
            # Signed distance to rounded square
            qx = abs(px - half) - (box - r_corner)
            qy = abs(py - half) - (box - r_corner)
            sdf = math.hypot(max(qx, 0.0), max(qy, 0.0)) + min(max(qx, qy), 0.0) - r_corner
            alpha_bg = clamp(0.5 - sdf)
            if alpha_bg <= 0.0:
                continue

            # Diagonal deep-to-bright cobalt blue gradient
            t = clamp((x * 0.6 + y * 0.9) / (size * 1.45))
            r = int(31 * (1 - t) + 59 * t)
            g = int(78 * (1 - t) + 130 * t)
            b = int(216 * (1 - t) + 246 * t)

            # Foreground glyph distance
            d = 1e9
            for i in range(len(m_pts) - 1):
                d = min(d, dist_segment(px, py, m_pts[i][0], m_pts[i][1], m_pts[i + 1][0], m_pts[i + 1][1]))
            for ax, ay, bx, by in arrow_segs:
                d = min(d, dist_segment(px, py, ax, ay, bx, by))

            glyph_alpha = clamp((stroke * 0.5 - d) + 0.6)
            out_r = int(r * (1 - glyph_alpha) + 255 * glyph_alpha)
            out_g = int(g * (1 - glyph_alpha) + 255 * glyph_alpha)
            out_b = int(b * (1 - glyph_alpha) + 255 * glyph_alpha)
            out_a = int(alpha_bg * 255)

            idx = (y * size + x) * 4
            buf[idx] = out_r
            buf[idx + 1] = out_g
            buf[idx + 2] = out_b
            buf[idx + 3] = out_a

    return bytes(buf)


def main() -> None:
    root = Path(__file__).resolve().parent.parent / "fpk"
    icon64 = render_icon(64)
    icon256 = render_icon(256)

    write_png(root / "ICON.PNG", 64, 64, icon64)
    write_png(root / "ICON_256.PNG", 256, 256, icon256)
    write_png(root / "app" / "ui" / "images" / "icon_64.png", 64, 64, icon64)
    write_png(root / "app" / "ui" / "images" / "icon_256.png", 256, 256, icon256)
    print("Generated 64x64 and 256x256 PNG icons in fpk/.")


if __name__ == "__main__":
    main()
