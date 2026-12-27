#!/usr/bin/env python3
"""Generate clean, original MIT-licensed filled geometric SVG icons for D'Tunes UiUi.

Every SVG contains strictly closed, filled <path> layers (zero <stroke> attributes)
because UiUi's Web PathRasterizer.cpp is fill-only. Layers that punch transparent holes
over prior fill layers carry `data-uiui-op="clear"` (rendered white in standalone SVG
previews and compiled to UiUi `"operation": "clear"` destination-out layers).

Running this script writes `svg-sources/*.svg` and `DTunesSymbols.json`.
"""

from __future__ import annotations

import json
import math
from pathlib import Path

OUT_DIR = Path(__file__).resolve().parent
SVG_DIR = OUT_DIR / "svg-sources"
MANIFEST_PATH = OUT_DIR / "DTunesSymbols.json"

KAPPA = 4.0 * (math.sqrt(2.0) - 1.0) / 3.0


def fmt(v: float) -> str:
    s = f"{v:.3f}".rstrip("0").rstrip(".")
    return "0" if s == "-0" else s


def pt(x: float, y: float) -> str:
    return f"{fmt(x)} {fmt(y)}"


def move_line(pts: list[tuple[float, float]]) -> str:
    parts = [f"M {pt(*pts[0])}"]
    for p in pts[1:]:
        parts.append(f"L {pt(*p)}")
    parts.append("Z")
    return " ".join(parts)


def circle_path(cx: float, cy: float, r: float, ccw: bool = False) -> str:
    """Closed cubic-bezier circle. ccw=False gives CW in SVG y-down (positive area)."""
    k = r * KAPPA
    if not ccw:
        return (
            f"M {pt(cx + r, cy)} "
            f"C {pt(cx + r, cy + k)} {pt(cx + k, cy + r)} {pt(cx, cy + r)} "
            f"C {pt(cx - k, cy + r)} {pt(cx - r, cy + k)} {pt(cx - r, cy)} "
            f"C {pt(cx - r, cy - k)} {pt(cx - k, cy - r)} {pt(cx, cy - r)} "
            f"C {pt(cx + k, cy - r)} {pt(cx + r, cy - k)} {pt(cx + r, cy)} Z"
        )
    return (
        f"M {pt(cx + r, cy)} "
        f"C {pt(cx + r, cy - k)} {pt(cx + k, cy - r)} {pt(cx, cy - r)} "
        f"C {pt(cx - k, cy - r)} {pt(cx - r, cy - k)} {pt(cx - r, cy)} "
        f"C {pt(cx - r, cy + k)} {pt(cx - k, cy + r)} {pt(cx, cy + r)} "
        f"C {pt(cx + k, cy + r)} {pt(cx + r, cy + k)} {pt(cx + r, cy)} Z"
    )


def ellipse_path(cx: float, cy: float, rx: float, ry: float) -> str:
    kx, ky = rx * KAPPA, ry * KAPPA
    return (
        f"M {pt(cx + rx, cy)} "
        f"C {pt(cx + rx, cy + ky)} {pt(cx + kx, cy + ry)} {pt(cx, cy + ry)} "
        f"C {pt(cx - kx, cy + ry)} {pt(cx - rx, cy + ky)} {pt(cx - rx, cy)} "
        f"C {pt(cx - rx, cy - ky)} {pt(cx - kx, cy - ry)} {pt(cx, cy - ry)} "
        f"C {pt(cx + kx, cy - ry)} {pt(cx + rx, cy - ky)} {pt(cx + rx, cy)} Z"
    )


def rounded_rect(x: float, y: float, w: float, h: float, r: float) -> str:
    r = max(0.0, min(r, w / 2.0, h / 2.0))
    if r <= 1e-4:
        return move_line([(x, y), (x + w, y), (x + w, y + h), (x, y + h)])
    k = r * KAPPA
    x1, y1 = x + w, y + h
    return (
        f"M {pt(x + r, y)} L {pt(x1 - r, y)} "
        f"C {pt(x1 - r + k, y)} {pt(x1, y + r - k)} {pt(x1, y + r)} "
        f"L {pt(x1, y1 - r)} "
        f"C {pt(x1, y1 - r + k)} {pt(x1 - r + k, y1)} {pt(x1 - r, y1)} "
        f"L {pt(x + r, y1)} "
        f"C {pt(x + r - k, y1)} {pt(x, y1 - r + k)} {pt(x, y1 - r)} "
        f"L {pt(x, y + r)} "
        f"C {pt(x, y + r - k)} {pt(x + r - k, y)} {pt(x + r, y)} Z"
    )


def capsule(x1: float, y1: float, x2: float, y2: float, width: float) -> str:
    """Filled rounded-endcap segment from (x1,y1) to (x2,y2), consistent CW winding."""
    dx, dy = x2 - x1, y2 - y1
    length = math.hypot(dx, dy)
    r = width / 2.0
    if length < 1e-5:
        return circle_path(x1, y1, r)
    ux, uy = dx / length, dy / length
    nx, ny = -uy * r, ux * r
    k = r * KAPPA
    p1l = (x1 - nx, y1 - ny)
    p2l = (x2 - nx, y2 - ny)
    p2r = (x2 + nx, y2 + ny)
    p1r = (x1 + nx, y1 + ny)
    tx, ty = ux * k, uy * k
    mx2, my2 = x2 + ux * r, y2 + uy * r
    mx1, my1 = x1 - ux * r, y1 - uy * r
    return (
        f"M {pt(*p1l)} L {pt(*p2l)} "
        f"C {pt(p2l[0] + tx, p2l[1] + ty)} {pt(mx2 - nx * KAPPA, my2 - ny * KAPPA)} {pt(mx2, my2)} "
        f"C {pt(mx2 + nx * KAPPA, my2 + ny * KAPPA)} {pt(p2r[0] + tx, p2r[1] + ty)} {pt(*p2r)} "
        f"L {pt(*p1r)} "
        f"C {pt(p1r[0] - tx, p1r[1] - ty)} {pt(mx1 + nx * KAPPA, my1 + ny * KAPPA)} {pt(mx1, my1)} "
        f"C {pt(mx1 - nx * KAPPA, my1 - ny * KAPPA)} {pt(p1l[0] - tx, p1l[1] - ty)} {pt(*p1l)} Z"
    )


def polyline_capsules(pts: list[tuple[float, float]], width: float, closed: bool = False) -> str:
    segs = []
    n = len(pts)
    limit = n if closed else n - 1
    for i in range(limit):
        a, b = pts[i], pts[(i + 1) % n]
        segs.append(capsule(a[0], a[1], b[0], b[1], width))
    return " ".join(segs)


def arc_stroke(cx: float, cy: float, r: float, deg_start: float, deg_end: float, width: float, steps: int = 0) -> str:
    """Filled rounded-cap circular arc from deg_start to deg_end (SVG y-down degrees)."""
    span = deg_end - deg_start
    if abs(span) >= 359.9:
        return circle_path(cx, cy, r + width / 2.0) + " " + circle_path(cx, cy, max(0.05, r - width / 2.0), ccw=True)
    if steps <= 0:
        steps = max(8, int(abs(span) / 10))
    hw = width / 2.0
    r_out = r + hw
    r_in = max(0.01, r - hw)
    a0 = math.radians(deg_start)
    a1 = math.radians(deg_end)
    sgn = 1.0 if span >= 0 else -1.0

    # Outer & inner samples
    out_pts = [
        (cx + r_out * math.cos(a0 + (a1 - a0) * i / steps), cy + r_out * math.sin(a0 + (a1 - a0) * i / steps))
        for i in range(steps + 1)
    ]
    in_pts = [
        (cx + r_in * math.cos(a1 + (a0 - a1) * i / steps), cy + r_in * math.sin(a1 + (a0 - a1) * i / steps))
        for i in range(steps + 1)
    ]
    # Endcap at a1 (tangent direction along arc increasing angle * sgn)
    tx1, ty1 = -math.sin(a1) * sgn, math.cos(a1) * sgn
    ex1, ey1 = cx + r * math.cos(a1), cy + r * math.sin(a1)
    tip1 = (ex1 + tx1 * hw, ey1 + ty1 * hw)
    k = hw * KAPPA
    # Direction from outer to inner at a1
    in_dx1, in_dy1 = -math.cos(a1), -math.sin(a1)

    tx0, ty0 = math.sin(a0) * sgn, -math.cos(a0) * sgn
    ex0, ey0 = cx + r * math.cos(a0), cy + r * math.sin(a0)
    tip0 = (ex0 + tx0 * hw, ey0 + ty0 * hw)
    out_dx0, out_dy0 = math.cos(a0), math.sin(a0)

    parts = [f"M {pt(*out_pts[0])}"]
    for p in out_pts[1:]:
        parts.append(f"L {pt(*p)}")
    parts.append(
        f"C {pt(out_pts[-1][0] + tx1 * k, out_pts[-1][1] + ty1 * k)} "
        f"{pt(tip1[0] - in_dx1 * k, tip1[1] - in_dy1 * k)} {pt(*tip1)}"
    )
    parts.append(
        f"C {pt(tip1[0] + in_dx1 * k, tip1[1] + in_dy1 * k)} "
        f"{pt(in_pts[0][0] + tx1 * k, in_pts[0][1] + ty1 * k)} {pt(*in_pts[0])}"
    )
    for p in in_pts[1:]:
        parts.append(f"L {pt(*p)}")
    parts.append(
        f"C {pt(in_pts[-1][0] + tx0 * k, in_pts[-1][1] + ty0 * k)} "
        f"{pt(tip0[0] - out_dx0 * k, tip0[1] - out_dy0 * k)} {pt(*tip0)}"
    )
    parts.append(
        f"C {pt(tip0[0] + out_dx0 * k, tip0[1] + out_dy0 * k)} "
        f"{pt(out_pts[0][0] + tx0 * k, out_pts[0][1] + ty0 * k)} {pt(*out_pts[0])} Z"
    )
    return " ".join(parts)


def poly_rounded(pts: list[tuple[float, float]], r: float) -> str:
    """Closed polygon with rounded corners of radius r."""
    n = len(pts)
    parts = []
    for i in range(n):
        prev_p = pts[(i - 1) % n]
        cur = pts[i]
        next_p = pts[(i + 1) % n]
        v1x, v1y = prev_p[0] - cur[0], prev_p[1] - cur[1]
        v2x, v2y = next_p[0] - cur[0], next_p[1] - cur[1]
        l1 = math.hypot(v1x, v1y)
        l2 = math.hypot(v2x, v2y)
        cr = min(r, l1 * 0.45, l2 * 0.45)
        p_in = (cur[0] + v1x / l1 * cr, cur[1] + v1y / l1 * cr)
        p_out = (cur[0] + v2x / l2 * cr, cur[1] + v2y / l2 * cr)
        parts.append((f"M {pt(*p_in)}" if i == 0 else f"L {pt(*p_in)}"))
        parts.append(f"Q {pt(*cur)} {pt(*p_out)}")
    parts.append("Z")
    return " ".join(parts)


def star_path(cx: float, cy: float, r_out: float, r_in: float, points: int = 5, corner_r: float = 0.7) -> str:
    verts = []
    for i in range(points * 2):
        angle = -math.pi / 2.0 + i * math.pi / points
        r = r_out if i % 2 == 0 else r_in
        verts.append((cx + r * math.cos(angle), cy + r * math.sin(angle)))
    return poly_rounded(verts, corner_r)


def heart_path(cx: float = 12.0, top_y: float = 7.4, scale: float = 1.0) -> str:
    def p(dx: float, dy: float) -> str:
        return pt(cx + dx * scale, top_y + dy * scale)

    return (
        f"M {p(0, 12.9)} "
        f"C {p(-0.4, 12.9)} {p(-9.0, 7.6)} {p(-9.0, 1.8)} "
        f"C {p(-9.0, -1.7)} {p(-6.3, -4.1)} {p(-3.3, -4.1)} "
        f"C {p(-1.5, -4.1)} {p(-0.5, -3.2)} {p(0, -2.1)} "
        f"C {p(0.5, -3.2)} {p(1.5, -4.1)} {p(3.3, -4.1)} "
        f"C {p(6.3, -4.1)} {p(9.0, -1.7)} {p(9.0, 1.8)} "
        f"C {p(9.0, 7.6)} {p(0.4, 12.9)} {p(0, 12.9)} Z"
    )


def four_point_sparkle(cx: float, cy: float, r: float, waist: float = 0.22) -> str:
    w = r * waist
    return (
        f"M {pt(cx, cy - r)} "
        f"Q {pt(cx + w, cy - w)} {pt(cx + r, cy)} "
        f"Q {pt(cx + w, cy + w)} {pt(cx, cy + r)} "
        f"Q {pt(cx - w, cy + w)} {pt(cx - r, cy)} "
        f"Q {pt(cx - w, cy - w)} {pt(cx, cy - r)} Z"
    )


def gear_path(cx: float = 12.0, cy: float = 12.0, r_base: float = 7.4, r_tip: float = 10.2, teeth: int = 8) -> str:
    pts = []
    step = 2.0 * math.pi / teeth
    for i in range(teeth):
        a = i * step - math.pi / 2.0
        for off, rad in [(-0.34, r_base), (-0.18, r_tip), (0.18, r_tip), (0.34, r_base)]:
            ang = a + off * step
            pts.append((cx + rad * math.cos(ang), cy + rad * math.sin(ang)))
    return poly_rounded(pts, 0.55)


def triangle_arrow(cx: float, cy: float, dx: float, dy: float, length: float = 4.2, half_w: float = 3.2) -> str:
    ln = math.hypot(dx, dy)
    ux, uy = dx / ln, dy / ln
    nx, ny = -uy, ux
    tip = (cx + ux * length, cy + uy * length)
    b1 = (cx - nx * half_w, cy - ny * half_w)
    b2 = (cx + nx * half_w, cy + ny * half_w)
    return poly_rounded([tip, b1, b2], 0.45)


def speaker_body(offset_x: float = 0.0) -> str:
    x = offset_x
    return poly_rounded(
        [
            (3.0 + x, 9.0),
            (6.8 + x, 9.0),
            (11.6 + x, 4.7),
            (11.6 + x, 19.3),
            (6.8 + x, 15.0),
            (3.0 + x, 15.0),
        ],
        0.9,
    )


def house_body() -> str:
    return (
        "M 11.2 3.1 Q 12 2.45 12.8 3.1 "
        "L 20.6 9.8 Q 21.1 10.2 21.1 10.85 L 21.1 12.0 Q 21.1 12.5 20.5 12.5 "
        "L 19.4 12.5 L 19.4 19.4 Q 19.4 20.8 18.0 20.8 "
        "L 6.0 20.8 Q 4.6 20.8 4.6 19.4 L 4.6 12.5 L 3.5 12.5 "
        "Q 2.9 12.5 2.9 12.0 L 2.9 10.85 Q 2.9 10.2 3.4 9.8 Z"
    )


def play_triangle(cx: float = 12.6, cy: float = 12.0, s: float = 1.0) -> str:
    return poly_rounded(
        [
            (cx - 5.6 * s, cy - 7.8 * s),
            (cx + 7.2 * s, cy),
            (cx - 5.6 * s, cy + 7.8 * s),
        ],
        1.3 * s,
    )


def note_single(cx: float = 11.5, cy: float = 12.0) -> str:
    head = ellipse_path(cx - 2.3, cy + 5.8, 3.6, 2.75)
    stem = rounded_rect(cx + 0.1, cy - 8.2, 2.1, 14.3, 0.9)
    flag = (
        f"M {pt(cx + 0.4, cy - 8.2)} "
        f"C {pt(cx + 5.0, cy - 7.8)} {pt(cx + 7.5, cy - 5.2)} {pt(cx + 7.6, cy - 1.5)} "
        f"L {pt(cx + 5.5, cy - 1.0)} "
        f"C {pt(cx + 5.3, cy - 3.6)} {pt(cx + 3.6, cy - 5.3)} {pt(cx + 1.0, cy - 5.6)} Z"
    )
    return f"{head} {stem} {flag}"


def note_beamed(cx: float = 12.0, cy: float = 12.0) -> str:
    h1 = ellipse_path(cx - 5.4, cy + 6.2, 3.0, 2.3)
    h2 = ellipse_path(cx + 3.6, cy + 4.4, 3.0, 2.3)
    s1 = rounded_rect(cx - 4.0, cy - 5.8, 1.9, 12.2, 0.7)
    s2 = rounded_rect(cx + 5.0, cy - 7.6, 1.9, 12.2, 0.7)
    beam = poly_rounded(
        [
            (cx - 4.0, cy - 6.0),
            (cx + 6.9, cy - 8.2),
            (cx + 6.9, cy - 5.4),
            (cx - 4.0, cy - 3.2),
        ],
        0.5,
    )
    return f"{h1} {h2} {s1} {s2} {beam}"


def layer(d: str, op: str = "fill", rule: str = "nonZero") -> dict:
    return {"d": d, "op": op, "rule": rule}


def build_symbols() -> dict[str, tuple[float, float, list[dict]]]:
    """Returns mapping: name -> (viewW, viewH, layers)."""
    s: dict[str, tuple[float, float, list[dict]]] = {}

    # ── Chevrons & Navigation (authentic narrow/wide viewBoxes) ──
    s["chevron.backward"] = (15.0, 24.0, [layer(polyline_capsules([(11.2, 3.8), (3.4, 12.0), (11.2, 20.2)], 2.8))])
    s["chevron.left"] = s["chevron.backward"]
    s["chevron.forward"] = (15.0, 24.0, [layer(polyline_capsules([(3.8, 3.8), (11.6, 12.0), (3.8, 20.2)], 2.8))])
    s["chevron.right"] = s["chevron.forward"]
    s["chevron.down"] = (24.0, 15.0, [layer(polyline_capsules([(3.8, 3.8), (12.0, 11.4), (20.2, 3.8)], 2.8))])
    s["chevron.up"] = (24.0, 15.0, [layer(polyline_capsules([(3.8, 11.2), (12.0, 3.6), (20.2, 11.2)], 2.8))])
    s["chevron.up.chevron.down"] = (
        16.0,
        24.0,
        [
            layer(
                polyline_capsules([(3.5, 8.8), (8.0, 4.0), (12.5, 8.8)], 2.3)
                + " "
                + polyline_capsules([(3.5, 15.2), (8.0, 20.0), (12.5, 15.2)], 2.3)
            )
        ],
    )

    # ── UiUi Internal & Core Symbols ──
    s["checkmark"] = (24.0, 24.0, [layer(polyline_capsules([(4.2, 12.6), (9.6, 18.2), (19.8, 6.2)], 2.9))])
    s["checkmark.circle.fill"] = (
        24.0,
        24.0,
        [
            layer(circle_path(12, 12, 10.2)),
            layer(polyline_capsules([(7.2, 12.4), (10.5, 15.8), (16.9, 8.6)], 2.3), op="clear"),
        ],
    )
    s["plus"] = (24.0, 24.0, [layer(capsule(12, 4.0, 12, 20.0, 2.7) + " " + capsule(4.0, 12, 20.0, 12, 2.7))])
    s["plus.circle"] = (
        24.0,
        24.0,
        [
            layer(circle_path(12, 12, 10.2)),
            layer(circle_path(12, 12, 8.2), op="clear"),
            layer(capsule(12, 7.2, 12, 16.8, 2.1) + " " + capsule(7.2, 12, 16.8, 12, 2.1)),
        ],
    )
    s["plus.circle.fill"] = (
        24.0,
        24.0,
        [
            layer(circle_path(12, 12, 10.2)),
            layer(capsule(12, 7.0, 12, 17.0, 2.3) + " " + capsule(7.0, 12, 17.0, 12, 2.3), op="clear"),
        ],
    )
    s["minus"] = (24.0, 24.0, [layer(capsule(4.0, 12, 20.0, 12, 2.7))])
    s["minus.circle.fill"] = (
        24.0,
        24.0,
        [
            layer(circle_path(12, 12, 10.2)),
            layer(capsule(7.0, 12, 17.0, 12, 2.3), op="clear"),
        ],
    )
    s["xmark"] = (24.0, 24.0, [layer(capsule(5.5, 5.5, 18.5, 18.5, 2.7) + " " + capsule(18.5, 5.5, 5.5, 18.5, 2.7))])
    s["xmark.circle.fill"] = (
        24.0,
        24.0,
        [
            layer(circle_path(12, 12, 10.2)),
            layer(capsule(8.3, 8.3, 15.7, 15.7, 2.2) + " " + capsule(15.7, 8.3, 8.3, 15.7, 2.2), op="clear"),
        ],
    )
    s["circle"] = (
        24.0,
        24.0,
        [
            layer(circle_path(12, 12, 10.0)),
            layer(circle_path(12, 12, 7.9), op="clear"),
        ],
    )
    s["circle.fill"] = (24.0, 24.0, [layer(circle_path(12, 12, 10.0))])
    s["circlebadge.fill"] = (24.0, 24.0, [layer(circle_path(12, 12, 8.6))])
    s["circle.lefthalf.filled"] = (
        24.0,
        24.0,
        [
            layer(circle_path(12, 12, 10.0)),
            layer(circle_path(12, 12, 7.9), op="clear"),
            layer(
                "M 12 4.0 A 8.0 8.0 0 0 0 12 20.0 Z"
            ),
        ],
    )
    s["ellipsis"] = (
        24.0,
        24.0,
        [layer(circle_path(5.0, 12, 2.2) + " " + circle_path(12.0, 12, 2.2) + " " + circle_path(19.0, 12, 2.2))],
    )
    s["ellipsis.circle"] = (
        24.0,
        24.0,
        [
            layer(circle_path(12, 12, 10.2)),
            layer(circle_path(12, 12, 8.2), op="clear"),
            layer(circle_path(7.6, 12, 1.4) + " " + circle_path(12.0, 12, 1.4) + " " + circle_path(16.4, 12, 1.4)),
        ],
    )
    s["progress.indicator"] = (
        24.0,
        24.0,
        [
            layer(
                " ".join(
                    capsule(
                        12 + 5.2 * math.cos(i * math.pi / 4.0),
                        12 + 5.2 * math.sin(i * math.pi / 4.0),
                        12 + 9.4 * math.cos(i * math.pi / 4.0),
                        12 + 9.4 * math.sin(i * math.pi / 4.0),
                        2.1,
                    )
                    for i in range(8)
                )
            )
        ],
    )
    s["line.3.horizontal"] = (
        24.0,
        24.0,
        [
            layer(
                capsule(3.5, 6.2, 20.5, 6.2, 2.2)
                + " "
                + capsule(3.5, 12.0, 20.5, 12.0, 2.2)
                + " "
                + capsule(3.5, 17.8, 20.5, 17.8, 2.2)
            )
        ],
    )
    s["info.circle"] = (
        24.0,
        24.0,
        [
            layer(circle_path(12, 12, 10.2)),
            layer(circle_path(12, 12, 8.2), op="clear"),
            layer(circle_path(12, 7.6, 1.35) + " " + capsule(12, 11.2, 12, 16.5, 2.1)),
        ],
    )

    # ── Navigation Tabs & Core App Chrome ──
    s["house.fill"] = (
        24.0,
        24.0,
        [
            layer(house_body()),
            layer(rounded_rect(9.7, 13.8, 4.6, 7.2, 1.1), op="clear"),
        ],
    )
    s["house"] = (
        24.0,
        24.0,
        [
            layer(house_body()),
            layer(
                "M 12.0 5.4 L 6.7 10.0 L 6.7 18.7 L 9.8 18.7 L 9.8 13.4 Q 9.8 12.3 10.9 12.3 "
                "L 13.1 12.3 Q 14.2 12.3 14.2 13.4 L 14.2 18.7 L 17.3 18.7 L 17.3 10.0 Z",
                op="clear",
            ),
        ],
    )
    s["magnifyingglass"] = (
        24.0,
        24.0,
        [
            layer(circle_path(10.3, 10.3, 7.5) + " " + capsule(15.6, 15.6, 20.5, 20.5, 2.7)),
            layer(circle_path(10.3, 10.3, 5.2), op="clear"),
        ],
    )
    s["magnifyingglass.circle"] = (
        24.0,
        24.0,
        [
            layer(circle_path(12, 12, 10.2)),
            layer(circle_path(12, 12, 8.2), op="clear"),
            layer(circle_path(11.1, 11.1, 4.1) + " " + capsule(14.1, 14.1, 16.9, 16.9, 2.0)),
            layer(circle_path(11.1, 11.1, 2.3), op="clear"),
        ],
    )
    s["music.note.list"] = (
        24.0,
        24.0,
        [
            layer(
                capsule(3.0, 6.2, 12.6, 6.2, 2.0)
                + " "
                + capsule(3.0, 11.6, 11.6, 11.6, 2.0)
                + " "
                + capsule(3.0, 17.0, 9.6, 17.0, 2.0)
                + " "
                + ellipse_path(14.6, 17.0, 3.0, 2.3)
                + " "
                + rounded_rect(15.9, 6.0, 1.9, 11.0, 0.7)
                + " "
                + poly_rounded([(15.9, 5.8), (21.2, 4.6), (21.2, 7.2), (15.9, 8.4)], 0.45)
            )
        ],
    )
    s["square.stack"] = (
        24.0,
        24.0,
        [
            layer(
                capsule(6.8, 3.2, 17.2, 3.2, 1.8)
                + " "
                + capsule(4.6, 6.6, 19.4, 6.6, 1.8)
                + " "
                + rounded_rect(3.0, 9.2, 18.0, 12.2, 2.8)
            ),
            layer(rounded_rect(5.0, 11.2, 14.0, 8.2, 1.3), op="clear"),
        ],
    )
    s["square.stack.fill"] = (
        24.0,
        24.0,
        [
            layer(
                capsule(6.8, 3.2, 17.2, 3.2, 1.8)
                + " "
                + capsule(4.6, 6.6, 19.4, 6.6, 1.8)
                + " "
                + rounded_rect(3.0, 9.2, 18.0, 12.2, 2.8)
            )
        ],
    )
    s["rectangle.stack"] = (
        24.0,
        24.0,
        [
            layer(
                capsule(7.0, 3.2, 17.0, 3.2, 1.8)
                + " "
                + capsule(4.6, 6.6, 19.4, 6.6, 1.8)
                + " "
                + rounded_rect(2.4, 9.2, 19.2, 12.2, 2.6)
            ),
            layer(rounded_rect(4.4, 11.2, 15.2, 8.2, 1.1), op="clear"),
        ],
    )
    s["gearshape.fill"] = (
        24.0,
        24.0,
        [
            layer(gear_path(12, 12, 7.6, 10.2, 8)),
            layer(circle_path(12, 12, 3.4), op="clear"),
        ],
    )
    s["gearshape"] = (
        24.0,
        24.0,
        [
            layer(gear_path(12, 12, 7.6, 10.2, 8)),
            layer(circle_path(12, 12, 5.7), op="clear"),
            layer(circle_path(12, 12, 4.1)),
            layer(circle_path(12, 12, 2.2), op="clear"),
        ],
    )
    s["person.circle.fill"] = (
        24.0,
        24.0,
        [
            layer(circle_path(12, 12, 10.2)),
            layer(
                circle_path(12, 9.3, 3.2)
                + " M 5.8 18.7 C 6.6 15.2 9.0 13.8 12 13.8 C 15.0 13.8 17.4 15.2 18.2 18.7 "
                "C 16.4 20.1 14.3 20.8 12 20.8 C 9.7 20.8 7.6 20.1 5.8 18.7 Z",
                op="clear",
            ),
        ],
    )
    s["person.crop.circle.fill"] = s["person.circle.fill"]
    s["person.circle"] = (
        24.0,
        24.0,
        [
            layer(circle_path(12, 12, 10.2)),
            layer(circle_path(12, 12, 8.3), op="clear"),
            layer(
                circle_path(12, 9.2, 3.0)
                + " M 6.4 18.4 C 7.2 15.3 9.3 14.0 12 14.0 C 14.7 14.0 16.8 15.3 17.6 18.4 "
                "C 16.0 19.8 14.1 20.5 12 20.5 C 9.9 20.5 8.0 19.8 6.4 18.4 Z"
            ),
        ],
    )
    s["person.crop.circle"] = s["person.circle"]
    s["person.2"] = (
        24.0,
        24.0,
        [
            layer(
                circle_path(9.0, 8.2, 3.4)
                + " M 2.5 19.6 C 2.7 15.4 5.4 13.4 9.0 13.4 C 12.6 13.4 15.3 15.4 15.5 19.6 Z"
                + " "
                + circle_path(16.6, 9.0, 2.7)
                + " M 16.2 13.8 C 19.3 13.8 21.3 15.6 21.6 19.6 L 17.0 19.6 "
                "C 16.8 17.2 16.0 15.4 14.6 14.2 C 15.1 13.9 15.6 13.8 16.2 13.8 Z"
            )
        ],
    )

    # ── Playback Controls ──
    s["play.fill"] = (24.0, 24.0, [layer(play_triangle(12.8, 12.0, 1.05))])
    s["play.circle.fill"] = (
        24.0,
        24.0,
        [
            layer(circle_path(12, 12, 10.2)),
            layer(play_triangle(12.6, 12.0, 0.72), op="clear"),
        ],
    )
    s["pause.fill"] = (
        24.0,
        24.0,
        [layer(rounded_rect(5.6, 4.2, 4.6, 15.6, 1.5) + " " + rounded_rect(13.8, 4.2, 4.6, 15.6, 1.5))],
    )
    s["forward.fill"] = (
        24.0,
        24.0,
        [
            layer(
                poly_rounded([(2.6, 5.8), (12.0, 12.0), (2.6, 18.2)], 1.0)
                + " "
                + poly_rounded([(11.4, 5.8), (20.8, 12.0), (11.4, 18.2)], 1.0)
            )
        ],
    )
    s["backward.fill"] = (
        24.0,
        24.0,
        [
            layer(
                poly_rounded([(21.4, 5.8), (12.0, 12.0), (21.4, 18.2)], 1.0)
                + " "
                + poly_rounded([(12.6, 5.8), (3.2, 12.0), (12.6, 18.2)], 1.0)
            )
        ],
    )
    s["shuffle"] = (
        24.0,
        24.0,
        [
            layer(
                polyline_capsules([(3.0, 7.2), (7.6, 7.2), (14.4, 16.8), (18.6, 16.8)], 2.1)
                + " "
                + polyline_capsules([(3.0, 16.8), (7.6, 16.8), (14.4, 7.2), (18.6, 7.2)], 2.1)
                + " "
                + triangle_arrow(17.8, 7.2, 1, 0, 3.8, 2.9)
                + " "
                + triangle_arrow(17.8, 16.8, 1, 0, 3.8, 2.9)
            )
        ],
    )
    s["repeat"] = (
        24.0,
        24.0,
        [
            layer(
                polyline_capsules([(4.0, 11.4), (4.0, 8.8), (5.6, 7.2), (17.2, 7.2)], 2.1)
                + " "
                + polyline_capsules([(20.0, 12.6), (20.0, 15.2), (18.4, 16.8), (6.8, 16.8)], 2.1)
                + " "
                + triangle_arrow(16.4, 7.2, 1, 0, 3.8, 2.9)
                + " "
                + triangle_arrow(7.6, 16.8, -1, 0, 3.8, 2.9)
            )
        ],
    )
    s["repeat.1"] = (
        24.0,
        24.0,
        [
            layer(
                polyline_capsules([(4.0, 11.4), (4.0, 8.8), (5.6, 7.2), (17.2, 7.2)], 2.1)
                + " "
                + polyline_capsules([(20.0, 12.6), (20.0, 15.2), (18.4, 16.8), (6.8, 16.8)], 2.1)
                + " "
                + triangle_arrow(16.4, 7.2, 1, 0, 3.8, 2.9)
                + " "
                + triangle_arrow(7.6, 16.8, -1, 0, 3.8, 2.9)
                + " "
                + capsule(12.2, 9.6, 12.2, 14.5, 1.9)
                + " "
                + capsule(10.6, 10.7, 12.2, 9.6, 1.6)
            )
        ],
    )

    # ── Favorites / Feedback ──
    s["heart.fill"] = (24.0, 24.0, [layer(heart_path(12.0, 7.6, 1.0))])
    s["heart"] = (
        24.0,
        24.0,
        [
            layer(heart_path(12.0, 7.6, 1.0)),
            layer(heart_path(12.0, 8.6, 0.72), op="clear"),
        ],
    )
    s["star.fill"] = (24.0, 24.0, [layer(star_path(12.0, 12.4, 10.0, 4.4, 5, 0.8))])
    s["star"] = (
        24.0,
        24.0,
        [
            layer(star_path(12.0, 12.4, 10.0, 4.4, 5, 0.8)),
            layer(star_path(12.0, 12.5, 6.7, 2.8, 5, 0.5), op="clear"),
        ],
    )
    s["hand.thumbsup"] = (
        24.0,
        24.0,
        [
            layer(
                rounded_rect(3.0, 10.4, 4.0, 9.8, 1.1)
                + " "
                + poly_rounded(
                    [
                        (8.4, 10.6),
                        (12.2, 3.6),
                        (14.5, 3.6),
                        (14.8, 9.6),
                        (20.0, 9.6),
                        (21.2, 11.4),
                        (19.6, 19.6),
                        (18.0, 20.2),
                        (8.4, 20.2),
                    ],
                    1.2,
                )
            )
        ],
    )
    s["hand.thumbsdown"] = (
        24.0,
        24.0,
        [
            layer(
                rounded_rect(3.0, 3.8, 4.0, 9.8, 1.1)
                + " "
                + poly_rounded(
                    [
                        (8.4, 13.4),
                        (12.2, 20.4),
                        (14.5, 20.4),
                        (14.8, 14.4),
                        (20.0, 14.4),
                        (21.2, 12.6),
                        (19.6, 4.4),
                        (18.0, 3.8),
                        (8.4, 3.8),
                    ],
                    1.2,
                )
            )
        ],
    )
    s["hand.slash"] = (
        24.0,
        24.0,
        [
            layer(
                rounded_rect(7.2, 9.5, 9.6, 10.5, 3.2)
                + " "
                + capsule(8.4, 5.2, 8.4, 12.0, 2.2)
                + " "
                + capsule(11.1, 3.8, 11.1, 11.0, 2.2)
                + " "
                + capsule(13.8, 4.4, 13.8, 11.4, 2.2)
                + " "
                + capsule(16.2, 7.0, 16.2, 13.0, 2.1)
            ),
            layer(capsule(5.0, 2.8, 21.0, 18.8, 1.8), op="clear"),
            layer(capsule(3.8, 4.0, 19.8, 20.0, 2.1)),
        ],
    )

    # ── Actions, Arrows & Sharing ──
    s["trash"] = (
        24.0,
        24.0,
        [
            layer(
                rounded_rect(3.8, 5.6, 16.4, 2.2, 1.0)
                + " "
                + rounded_rect(8.6, 3.2, 6.8, 2.6, 1.1)
                + " "
                + poly_rounded([(5.8, 8.8), (18.2, 8.8), (17.2, 20.6), (6.8, 20.6)], 1.3)
            ),
            layer(
                capsule(9.8, 11.4, 10.1, 17.8, 1.6) + " " + capsule(14.2, 11.4, 13.9, 17.8, 1.6),
                op="clear",
            ),
        ],
    )
    s["arrow.down.circle.fill"] = (
        24.0,
        24.0,
        [
            layer(circle_path(12, 12, 10.2)),
            layer(
                capsule(12, 7.0, 12, 14.8, 2.2)
                + " "
                + polyline_capsules([(8.2, 12.2), (12.0, 16.2), (15.8, 12.2)], 2.2),
                op="clear",
            ),
        ],
    )
    s["arrow.down.circle"] = (
        24.0,
        24.0,
        [
            layer(circle_path(12, 12, 10.2)),
            layer(circle_path(12, 12, 8.2), op="clear"),
            layer(
                capsule(12, 7.2, 12, 14.8, 2.0)
                + " "
                + polyline_capsules([(8.4, 12.2), (12.0, 16.0), (15.6, 12.2)], 2.0)
            ),
        ],
    )
    s["arrow.clockwise"] = (
        24.0,
        24.0,
        [
            layer(
                arc_stroke(12, 12.2, 7.6, -50, 275, 2.3)
                + " "
                + triangle_arrow(17.2, 6.2, 0.72, 0.69, 4.1, 3.1)
            )
        ],
    )
    s["arrow.up.arrow.down"] = (
        24.0,
        24.0,
        [
            layer(
                capsule(7.6, 6.2, 7.6, 19.2, 2.2)
                + " "
                + polyline_capsules([(4.0, 9.2), (7.6, 5.2), (11.2, 9.2)], 2.2)
                + " "
                + capsule(16.4, 4.8, 16.4, 17.8, 2.2)
                + " "
                + polyline_capsules([(12.8, 14.8), (16.4, 18.8), (20.0, 14.8)], 2.2)
            )
        ],
    )
    s["arrow.up.right"] = (
        24.0,
        24.0,
        [
            layer(
                capsule(6.0, 18.0, 17.4, 6.6, 2.5)
                + " "
                + polyline_capsules([(9.2, 6.2), (17.8, 6.2), (17.8, 14.8)], 2.5)
            )
        ],
    )
    s["square.and.arrow.up"] = (
        24.0,
        24.0,
        [
            layer(
                polyline_capsules([(8.2, 9.8), (5.6, 9.8), (5.6, 19.8), (18.4, 19.8), (18.4, 9.8), (15.8, 9.8)], 2.2)
                + " "
                + capsule(12.0, 3.8, 12.0, 14.6, 2.2)
                + " "
                + polyline_capsules([(8.3, 7.2), (12.0, 3.2), (15.7, 7.2)], 2.2)
            )
        ],
    )
    s["pencil"] = (
        24.0,
        24.0,
        [
            layer(
                poly_rounded(
                    [
                        (4.0, 20.0),
                        (4.8, 15.2),
                        (15.6, 4.4),
                        (19.6, 8.4),
                        (8.8, 19.2),
                    ],
                    0.7,
                )
            ),
            layer(capsule(13.2, 6.8, 17.2, 10.8, 1.2), op="clear"),
        ],
    )
    s["folder.badge.plus"] = (
        24.0,
        24.0,
        [
            layer(
                poly_rounded(
                    [
                        (2.8, 5.6),
                        (9.2, 5.6),
                        (11.0, 7.8),
                        (21.2, 7.8),
                        (21.2, 19.2),
                        (2.8, 19.2),
                    ],
                    1.8,
                )
            ),
            layer(capsule(16.0, 10.8, 16.0, 16.4, 1.9) + " " + capsule(13.2, 13.6, 18.8, 13.6, 1.9), op="clear"),
        ],
    )

    # ── AI, Moods, Weather & Time ──
    s["sparkles"] = (
        24.0,
        24.0,
        [
            layer(
                four_point_sparkle(10.0, 12.8, 7.6, 0.22)
                + " "
                + four_point_sparkle(17.8, 6.4, 3.8, 0.24)
                + " "
                + four_point_sparkle(18.8, 17.2, 2.7, 0.25)
            )
        ],
    )
    s["bolt.fill"] = (
        24.0,
        24.0,
        [
            layer(
                poly_rounded(
                    [
                        (13.6, 2.2),
                        (5.2, 13.2),
                        (11.4, 13.2),
                        (10.2, 21.8),
                        (18.8, 10.6),
                        (12.6, 10.6),
                    ],
                    0.8,
                )
            )
        ],
    )
    s["flame.fill"] = (
        24.0,
        24.0,
        [
            layer(
                "M 12.2 2.4 C 14.0 5.6 18.8 8.0 18.8 14.0 C 18.8 18.2 15.8 21.4 12.0 21.4 "
                "C 8.2 21.4 5.2 18.4 5.2 14.4 C 5.2 11.4 6.8 9.2 8.2 7.8 "
                "C 8.4 9.8 9.6 10.6 10.2 10.8 C 9.4 7.8 10.6 4.8 12.2 2.4 Z"
            ),
            layer(
                "M 12.0 13.2 C 13.2 14.8 14.4 15.8 14.4 17.6 C 14.4 19.0 13.3 20.0 12.0 20.0 "
                "C 10.7 20.0 9.6 19.0 9.6 17.6 C 9.6 15.8 11.0 14.6 12.0 13.2 Z",
                op="clear",
            ),
        ],
    )
    s["clock.fill"] = (
        24.0,
        24.0,
        [
            layer(circle_path(12, 12, 10.2)),
            layer(capsule(12, 6.8, 12, 12.2, 2.0) + " " + capsule(12, 12.2, 16.0, 14.4, 2.0), op="clear"),
        ],
    )
    s["clock"] = (
        24.0,
        24.0,
        [
            layer(circle_path(12, 12, 10.2)),
            layer(circle_path(12, 12, 8.2), op="clear"),
            layer(capsule(12, 6.8, 12, 12.2, 2.0) + " " + capsule(12, 12.2, 15.8, 14.2, 2.0)),
        ],
    )
    s["clock.arrow.circlepath"] = (
        24.0,
        24.0,
        [
            layer(
                arc_stroke(12.3, 12.0, 8.0, -140, 185, 2.1)
                + " "
                + triangle_arrow(5.2, 6.6, -0.4, 0.92, 3.8, 2.8)
                + " "
                + capsule(12.3, 7.6, 12.3, 12.2, 1.9)
                + " "
                + capsule(12.3, 12.2, 15.8, 14.0, 1.9)
            )
        ],
    )
    s["moon.fill"] = (
        24.0,
        24.0,
        [
            layer(circle_path(12.2, 12.0, 9.2)),
            layer(circle_path(16.6, 8.6, 7.6), op="clear"),
        ],
    )
    s["moon.stars.fill"] = (
        24.0,
        24.0,
        [
            layer(circle_path(10.8, 13.0, 8.2)),
            layer(circle_path(14.8, 9.8, 6.6), op="clear"),
            layer(four_point_sparkle(17.8, 5.4, 2.8, 0.25) + " " + four_point_sparkle(19.6, 11.2, 2.0, 0.25)),
        ],
    )
    s["sun.max.fill"] = (
        24.0,
        24.0,
        [
            layer(
                circle_path(12, 12, 5.0)
                + " "
                + " ".join(
                    capsule(
                        12 + 7.4 * math.cos(i * math.pi / 4.0),
                        12 + 7.4 * math.sin(i * math.pi / 4.0),
                        12 + 9.8 * math.cos(i * math.pi / 4.0),
                        12 + 9.8 * math.sin(i * math.pi / 4.0),
                        2.0,
                    )
                    for i in range(8)
                )
            )
        ],
    )

    # ── Audio, Equalizer, Lyrics & Lists ──
    s["slider.horizontal.3"] = (
        24.0,
        24.0,
        [
            layer(
                capsule(3.2, 6.2, 20.8, 6.2, 1.9)
                + " "
                + capsule(3.2, 12.0, 20.8, 12.0, 1.9)
                + " "
                + capsule(3.2, 17.8, 20.8, 17.8, 1.9)
                + " "
                + circle_path(8.6, 6.2, 2.7)
                + " "
                + circle_path(15.6, 12.0, 2.7)
                + " "
                + circle_path(10.2, 17.8, 2.7)
            )
        ],
    )
    s["quote.bubble.fill"] = (
        24.0,
        24.0,
        [
            layer(
                rounded_rect(2.6, 3.8, 18.8, 13.4, 3.4)
                + " "
                + poly_rounded([(7.0, 16.0), (11.2, 16.0), (6.0, 21.0)], 0.6)
            ),
            layer(
                capsule(7.0, 8.6, 17.0, 8.6, 1.8) + " " + capsule(7.0, 12.4, 13.8, 12.4, 1.8),
                op="clear",
            ),
        ],
    )
    s["quote.bubble"] = (
        24.0,
        24.0,
        [
            layer(
                rounded_rect(2.6, 3.8, 18.8, 13.4, 3.4)
                + " "
                + poly_rounded([(7.0, 16.0), (11.2, 16.0), (6.0, 21.0)], 0.6)
            ),
            layer(rounded_rect(4.7, 5.9, 14.6, 9.2, 1.8), op="clear"),
            layer(capsule(7.2, 9.0, 16.8, 9.0, 1.6) + " " + capsule(7.2, 12.2, 13.4, 12.2, 1.6)),
        ],
    )
    s["text.quote"] = (
        24.0,
        24.0,
        [
            layer(
                rounded_rect(3.0, 6.2, 3.0, 12.2, 1.4)
                + " "
                + capsule(9.2, 7.6, 20.6, 7.6, 2.2)
                + " "
                + capsule(9.2, 12.3, 19.6, 12.3, 2.2)
                + " "
                + capsule(9.2, 17.0, 16.8, 17.0, 2.2)
            )
        ],
    )
    s["list.bullet"] = (
        24.0,
        24.0,
        [
            layer(
                circle_path(4.6, 6.5, 1.7)
                + " "
                + circle_path(4.6, 12.0, 1.7)
                + " "
                + circle_path(4.6, 17.5, 1.7)
                + " "
                + capsule(9.2, 6.5, 20.6, 6.5, 2.1)
                + " "
                + capsule(9.2, 12.0, 20.6, 12.0, 2.1)
                + " "
                + capsule(9.2, 17.5, 20.6, 17.5, 2.1)
            )
        ],
    )
    s["speaker.wave.2.fill"] = (
        24.0,
        24.0,
        [
            layer(
                speaker_body()
                + " "
                + arc_stroke(11.6, 12.0, 4.6, -46, 46, 1.9)
                + " "
                + arc_stroke(11.6, 12.0, 8.2, -52, 52, 1.9)
            )
        ],
    )
    s["speaker.wave.3.fill"] = (
        24.0,
        24.0,
        [
            layer(
                speaker_body(-1.0)
                + " "
                + arc_stroke(10.6, 12.0, 4.0, -45, 45, 1.7)
                + " "
                + arc_stroke(10.6, 12.0, 7.2, -50, 50, 1.7)
                + " "
                + arc_stroke(10.6, 12.0, 10.4, -54, 54, 1.7)
            )
        ],
    )
    s["speaker.slash.fill"] = (
        24.0,
        24.0,
        [
            layer(speaker_body() + " " + capsule(3.6, 3.6, 20.4, 20.4, 2.3)),
            layer(capsule(4.8, 2.4, 21.6, 19.2, 1.8), op="clear"),
            layer(capsule(3.4, 3.8, 20.2, 20.6, 2.1)),
        ],
    )
    s["music.note"] = (24.0, 24.0, [layer(note_single(11.5, 12.0))])
    s["music.mic"] = (
        24.0,
        24.0,
        [
            layer(
                circle_path(14.8, 8.4, 4.8)
                + " "
                + capsule(11.4, 11.8, 5.2, 19.0, 3.2)
                + " "
                + circle_path(4.8, 19.4, 1.7)
            ),
            layer(capsule(11.0, 4.6, 18.6, 12.2, 1.3), op="clear"),
        ],
    )
    s["guitars"] = (
        24.0,
        24.0,
        [
            layer(
                ellipse_path(8.6, 16.0, 4.8, 4.2)
                + " "
                + ellipse_path(11.4, 13.0, 3.2, 2.9)
                + " "
                + capsule(12.2, 11.8, 19.2, 4.8, 2.1)
                + " "
                + rounded_rect(18.0, 2.8, 3.4, 3.4, 0.9)
            ),
            layer(circle_path(9.4, 15.2, 1.4), op="clear"),
        ],
    )
    s["opticaldisc"] = (
        24.0,
        24.0,
        [
            layer(circle_path(12, 12, 10.2)),
            layer(circle_path(12, 12, 3.2), op="clear"),
            layer(
                arc_stroke(12, 12, 6.4, -145, -100, 1.4) + " " + arc_stroke(12, 12, 6.4, 35, 80, 1.4),
                op="clear",
            ),
        ],
    )
    s["disc"] = s["opticaldisc"]
    s["headphones"] = (
        24.0,
        24.0,
        [
            layer(
                arc_stroke(12, 12.6, 8.2, 180, 360, 2.4)
                + " "
                + rounded_rect(2.8, 12.2, 4.2, 8.0, 2.0)
                + " "
                + rounded_rect(17.0, 12.2, 4.2, 8.0, 2.0)
            )
        ],
    )
    s["waveform"] = (
        24.0,
        24.0,
        [
            layer(
                capsule(3.4, 10.0, 3.4, 14.0, 2.1)
                + " "
                + capsule(7.6, 6.2, 7.6, 17.8, 2.1)
                + " "
                + capsule(12.0, 3.2, 12.0, 20.8, 2.1)
                + " "
                + capsule(16.4, 7.0, 16.4, 17.0, 2.1)
                + " "
                + capsule(20.6, 10.0, 20.6, 14.0, 2.1)
            )
        ],
    )
    s["waveform.path"] = (
        24.0,
        24.0,
        [
            layer(
                polyline_capsules(
                    [
                        (2.4, 12.0),
                        (5.8, 12.0),
                        (7.8, 6.8),
                        (10.8, 17.6),
                        (14.0, 4.6),
                        (16.6, 15.8),
                        (18.6, 12.0),
                        (21.6, 12.0),
                    ],
                    2.1,
                )
            )
        ],
    )

    # ── Status, Charts, Docs, System ──
    s["chart.bar.fill"] = (
        24.0,
        24.0,
        [
            layer(
                rounded_rect(3.2, 11.4, 4.6, 9.6, 1.3)
                + " "
                + rounded_rect(9.7, 3.4, 4.6, 17.6, 1.3)
                + " "
                + rounded_rect(16.2, 8.2, 4.6, 12.8, 1.3)
            )
        ],
    )
    s["exclamationmark.triangle.fill"] = (
        24.0,
        24.0,
        [
            layer(poly_rounded([(12.0, 2.6), (22.0, 20.4), (2.0, 20.4)], 2.2)),
            layer(capsule(12.0, 8.8, 12.0, 14.2, 2.1) + " " + circle_path(12.0, 17.3, 1.25), op="clear"),
        ],
    )
    s["exclamationmark.triangle"] = (
        24.0,
        24.0,
        [
            layer(poly_rounded([(12.0, 2.6), (22.0, 20.4), (2.0, 20.4)], 2.2)),
            layer(poly_rounded([(12.0, 6.2), (18.8, 18.4), (5.2, 18.4)], 1.0), op="clear"),
            layer(capsule(12.0, 9.8, 12.0, 14.3, 1.9) + " " + circle_path(12.0, 16.9, 1.15)),
        ],
    )
    s["wifi.slash"] = (
        24.0,
        24.0,
        [
            layer(
                arc_stroke(12.0, 18.0, 12.6, -135, -45, 2.0)
                + " "
                + arc_stroke(12.0, 18.0, 8.6, -135, -45, 2.0)
                + " "
                + arc_stroke(12.0, 18.0, 4.6, -135, -45, 2.0)
                + " "
                + circle_path(12.0, 18.8, 1.6)
            ),
            layer(capsule(5.2, 3.0, 21.0, 18.8, 1.7), op="clear"),
            layer(capsule(3.8, 4.4, 19.6, 20.2, 2.0)),
        ],
    )
    s["globe"] = (
        24.0,
        24.0,
        [
            layer(circle_path(12, 12, 10.2)),
            layer(circle_path(12, 12, 8.3), op="clear"),
            layer(ellipse_path(12, 12, 4.6, 9.0)),
            layer(ellipse_path(12, 12, 2.8, 7.6), op="clear"),
            layer(capsule(2.6, 9.2, 21.4, 9.2, 1.6) + " " + capsule(2.6, 14.8, 21.4, 14.8, 1.6)),
        ],
    )
    s["doc.text"] = (
        24.0,
        24.0,
        [
            layer(
                poly_rounded(
                    [
                        (4.8, 2.6),
                        (14.4, 2.6),
                        (19.2, 7.4),
                        (19.2, 21.4),
                        (4.8, 21.4),
                    ],
                    1.6,
                )
            ),
            layer(
                capsule(8.0, 11.4, 16.0, 11.4, 1.7)
                + " "
                + capsule(8.0, 14.8, 16.0, 14.8, 1.7)
                + " "
                + capsule(8.0, 18.2, 13.0, 18.2, 1.7),
                op="clear",
            ),
        ],
    )
    s["safari"] = (
        24.0,
        24.0,
        [
            layer(circle_path(12, 12, 10.2)),
            layer(circle_path(12, 12, 8.3), op="clear"),
            layer(poly_rounded([(16.6, 7.4), (13.4, 13.4), (7.4, 16.6), (10.6, 10.6)], 0.5)),
            layer(circle_path(12, 12, 1.0), op="clear"),
        ],
    )
    s["gift.fill"] = (
        24.0,
        24.0,
        [
            layer(
                rounded_rect(3.0, 7.4, 18.0, 4.0, 1.1)
                + " "
                + rounded_rect(4.4, 12.2, 15.2, 8.8, 1.4)
                + " "
                + arc_stroke(9.3, 5.8, 2.2, 90, 390, 1.7)
                + " "
                + arc_stroke(14.7, 5.8, 2.2, 150, 450, 1.7)
            ),
            layer(rounded_rect(10.8, 7.4, 2.4, 13.6, 0.3), op="clear"),
        ],
    )
    s["link"] = (
        24.0,
        24.0,
        [
            layer(
                # Diagonal rounded chain links + connecting bar
                capsule(7.4, 16.6, 16.6, 7.4, 2.2)
                + " "
                + arc_stroke(8.0, 16.0, 3.8, 45, 225, 2.2)
                + " "
                + arc_stroke(16.0, 8.0, 3.8, -135, 45, 2.2)
                + " "
                + capsule(5.3, 13.3, 8.7, 9.9, 2.2)
                + " "
                + capsule(15.3, 14.1, 18.7, 10.7, 2.2)
            )
        ],
    )
    s["shield"] = (
        24.0,
        24.0,
        [
            layer(
                "M 12.0 2.6 L 20.0 5.8 L 20.0 11.4 C 20.0 16.5 16.6 20.0 12.0 21.8 "
                "C 7.4 20.0 4.0 16.5 4.0 11.4 L 4.0 5.8 Z"
            ),
            layer(
                "M 12.0 5.0 L 17.8 7.3 L 17.8 11.3 C 17.8 15.2 15.2 17.9 12.0 19.3 "
                "C 8.8 17.9 6.2 15.2 6.2 11.3 L 6.2 7.3 Z",
                op="clear",
            ),
        ],
    )

    return s


def write_svg(path: Path, name: str, vw: float, vh: float, layers: list[dict]) -> None:
    elems = []
    for lyr in layers:
        op = lyr["op"]
        rule = "evenodd" if lyr["rule"] == "evenOdd" else "nonzero"
        fill = "#fff" if op == "clear" else "#000"
        op_attr = f' data-uiui-op="{op}"' if op != "fill" else ""
        elems.append(f'  <path d="{lyr["d"]}" fill="{fill}" fill-rule="{rule}"{op_attr}/>')
    content = (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {fmt(vw)} {fmt(vh)}" data-symbol="{name}">\n'
        + "\n".join(elems)
        + "\n</svg>\n"
    )
    path.write_text(content, encoding="utf-8")


def main() -> None:
    SVG_DIR.mkdir(parents=True, exist_ok=True)
    symbols = build_symbols()
    for name in sorted(symbols):
        vw, vh, layers = symbols[name]
        write_svg(SVG_DIR / f"{name}.svg", name, vw, vh, layers)
    manifest = {
        "images": [],
        "symbols": sorted(symbols),
    }
    MANIFEST_PATH.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"Generated {len(symbols)} filled SVG icons into {SVG_DIR} and updated {MANIFEST_PATH}")


if __name__ == "__main__":
    main()
