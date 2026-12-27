#!/usr/bin/env python3
"""Compile D'Tunes filled SVG icons into a UiUi vector symbol archive (`DTunesSymbols.cpp`).

Handles:
1. Full SVG path parsing including `A/a` elliptical arcs converted analytically to cubic Beziers.
2. Coordinate normalization from SVG y-down (`viewBox="minX minY W H"`) to UiUi y-up `1.0 pt` space.
3. UiUi's *actual* `build_resources.py:153-154` schema:
     - `"operation": "fill" | "clear"` (NOT `"clear": true/false`!)
     - `"fillRule": "nonZero" | "evenOdd"` (camelCase, NOT lowercase `"nonzero"`!)
4. Emits variants for all 3 `ImageSymbolScale` classes (`small`, `medium`, `large`) because
   `ResourceArchive::vectorGlyph()` matches `sizeClass` exactly (it only falls back on `weight`).
5. Invokes `<uiui-dir>/script/resources/build_resources.py` to generate the embedded C++ file
   exposing `uiui::detail::<symbol>()` (default `dtunesSystemResourceArchive`).
6. Self-verifies the compiled binary archive byte-for-byte using a Python mirror of
   `Source/Resources/Internal/ResourceArchive.cpp::load()` and `parseGlyph()`.
"""

from __future__ import annotations

import argparse
import json
import math
import pathlib
import re
import struct
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET

DEFAULT_UIUI_DIR = pathlib.Path(
    "/home/antigravity/.gemini/jetski/brain/v1/default/"
    "jetski_remote_agents_3p_devbox/7d5724ad-70f8-4d71-87f9-1bee9429102f/scratch/UiUi"
)
TOOLS_DIR = pathlib.Path(__file__).resolve().parent
TOKEN_RE = re.compile(r"[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?|[\s,]+|.")

MAGIC = b"UIRS"
FORMAT_VERSION = 1
HEADER_STRUCT = struct.Struct("<4sHHIIII")
ENTRY_STRUCT = struct.Struct("<IIBBBBfII")
KIND_IMAGE = 1
KIND_VECTOR_GLYPH = 2
VERB_MOVE, VERB_LINE, VERB_QUAD, VERB_CUBIC, VERB_CLOSE = range(5)
VERB_POINT_COUNTS = {
    VERB_MOVE: 1,
    VERB_LINE: 1,
    VERB_QUAD: 2,
    VERB_CUBIC: 3,
    VERB_CLOSE: 0,
}


def fmt(v: float) -> str:
    s = f"{v:.5f}".rstrip("0").rstrip(".")
    return "0" if s in ("", "-0") else s


def arc_to_cubics(
    x1: float,
    y1: float,
    rx: float,
    ry: float,
    phi_deg: float,
    large_arc: int,
    sweep: int,
    x2: float,
    y2: float,
) -> list[tuple[tuple[float, float], tuple[float, float], tuple[float, float]]]:
    """Convert SVG elliptical arc to cubic Bezier segments (SVG F.6.5 / F.6.6)."""
    if math.hypot(x2 - x1, y2 - y1) < 1e-9:
        return []
    rx, ry = abs(rx), abs(ry)
    if rx < 1e-9 or ry < 1e-9:
        return [((x1, y1), (x2, y2), (x2, y2))]

    phi = math.radians(phi_deg % 360.0)
    cos_p, sin_p = math.cos(phi), math.sin(phi)
    dx2, dy2 = (x1 - x2) / 2.0, (y1 - y2) / 2.0
    x1p = cos_p * dx2 + sin_p * dy2
    y1p = -sin_p * dx2 + cos_p * dy2

    lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry)
    if lam > 1.0:
        scale = math.sqrt(lam)
        rx *= scale
        ry *= scale

    num = max(0.0, rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p)
    den = rx * rx * y1p * y1p + ry * ry * x1p * x1p
    coef = math.sqrt(num / den) if den > 1e-12 else 0.0
    if bool(large_arc) == bool(sweep):
        coef = -coef

    cxp = coef * (rx * y1p / ry)
    cyp = coef * (-ry * x1p / rx)
    cx = cos_p * cxp - sin_p * cyp + (x1 + x2) / 2.0
    cy = sin_p * cxp + cos_p * cyp + (y1 + y2) / 2.0

    def vec_angle(ux: float, uy: float, vx: float, vy: float) -> float:
        dot = ux * vx + uy * vy
        mag = math.hypot(ux, uy) * math.hypot(vx, vy)
        ang = math.acos(max(-1.0, min(1.0, dot / mag))) if mag > 1e-12 else 0.0
        return -ang if ux * vy - uy * vx < 0 else ang

    vx0, vy0 = (x1p - cxp) / rx, (y1p - cyp) / ry
    vx1, vy1 = (-x1p - cxp) / rx, (-y1p - cyp) / ry
    theta1 = vec_angle(1.0, 0.0, vx0, vy0)
    dtheta = vec_angle(vx0, vy0, vx1, vy1)
    if not sweep and dtheta > 0:
        dtheta -= 2.0 * math.pi
    elif sweep and dtheta < 0:
        dtheta += 2.0 * math.pi

    segs = max(1, int(math.ceil(abs(dtheta) / (math.pi / 2.0))))
    dt = dtheta / segs
    alpha = 4.0 * math.tan(dt / 4.0) / 3.0

    out = []
    for i in range(segs):
        t0 = theta1 + i * dt
        t1 = t0 + dt
        ct0, st0 = math.cos(t0), math.sin(t0)
        ct1, st1 = math.cos(t1), math.sin(t1)

        def to_xy(px: float, py: float) -> tuple[float, float]:
            ex, ey = rx * px, ry * py
            return (cos_p * ex - sin_p * ey + cx, sin_p * ex + cos_p * ey + cy)

        c1 = to_xy(ct0 - alpha * st0, st0 + alpha * ct0)
        c2 = to_xy(ct1 + alpha * st1, st1 - alpha * ct1)
        ep = to_xy(ct1, st1)
        out.append((c1, c2, ep))
    return out


def svg_path_to_uiui_yup(
    d: str, min_x: float, min_y: float, vw: float, vh: float, scale: float
) -> str:
    """Parse SVG path data, normalize to y-up UiUi coords (aligned to [0, contentW] x [0, contentH])."""
    tokens: list[str | float] = []
    for tok in TOKEN_RE.findall(d):
        if tok.strip(" \t\r\n,") == "":
            continue
        if re.fullmatch(r"[MmLlHhVvCcSsQqTtAaZz]", tok):
            tokens.append(tok)
        else:
            tokens.append(float(tok))

    def tx(x: float) -> str:
        return fmt((x - min_x) * scale)

    def ty(y: float) -> str:
        return fmt((vh - (y - min_y)) * scale)

    idx = 0
    cmd: str | None = None
    cur = (0.0, 0.0)
    start = (0.0, 0.0)
    last_cubic: tuple[float, float] | None = None
    last_quad: tuple[float, float] | None = None
    out: list[str] = []

    def nums(n: int) -> list[float]:
        nonlocal idx
        vals = tokens[idx : idx + n]
        if len(vals) != n or any(isinstance(v, str) for v in vals):
            raise ValueError(f"Truncated SVG path data near token {idx}: {d[:80]!r}")
        idx += n
        return [float(v) for v in vals]

    while idx < len(tokens):
        if isinstance(tokens[idx], str):
            cmd = str(tokens[idx])
            idx += 1
        elif cmd is None or cmd in "Zz":
            raise ValueError(f"SVG path missing command near token {idx}: {d[:80]!r}")

        rel = cmd.islower()
        up = cmd.upper()
        ox, oy = cur if rel else (0.0, 0.0)

        if up == "Z":
            out.append("Z")
            cur = start
            last_cubic = last_quad = None
        elif up == "M":
            x, y = nums(2)
            cur = start = (ox + x, oy + y)
            out.append(f"M {tx(cur[0])} {ty(cur[1])}")
            cmd = "l" if rel else "L"
            last_cubic = last_quad = None
        elif up == "L":
            x, y = nums(2)
            cur = (ox + x, oy + y)
            out.append(f"L {tx(cur[0])} {ty(cur[1])}")
            last_cubic = last_quad = None
        elif up == "H":
            (x,) = nums(1)
            cur = ((cur[0] if rel else 0.0) + x, cur[1])
            out.append(f"L {tx(cur[0])} {ty(cur[1])}")
            last_cubic = last_quad = None
        elif up == "V":
            (y,) = nums(1)
            cur = (cur[0], (cur[1] if rel else 0.0) + y)
            out.append(f"L {tx(cur[0])} {ty(cur[1])}")
            last_cubic = last_quad = None
        elif up == "C":
            x1, y1, x2, y2, x, y = nums(6)
            c1, c2, end = (ox + x1, oy + y1), (ox + x2, oy + y2), (ox + x, oy + y)
            out.append(f"C {tx(c1[0])} {ty(c1[1])} {tx(c2[0])} {ty(c2[1])} {tx(end[0])} {ty(end[1])}")
            cur = end
            last_cubic, last_quad = c2, None
        elif up == "S":
            x2, y2, x, y = nums(4)
            c1 = (2 * cur[0] - last_cubic[0], 2 * cur[1] - last_cubic[1]) if last_cubic else cur
            c2, end = (ox + x2, oy + y2), (ox + x, oy + y)
            out.append(f"C {tx(c1[0])} {ty(c1[1])} {tx(c2[0])} {ty(c2[1])} {tx(end[0])} {ty(end[1])}")
            cur = end
            last_cubic, last_quad = c2, None
        elif up == "Q":
            x1, y1, x, y = nums(4)
            cp, end = (ox + x1, oy + y1), (ox + x, oy + y)
            out.append(f"Q {tx(cp[0])} {ty(cp[1])} {tx(end[0])} {ty(end[1])}")
            cur = end
            last_quad, last_cubic = cp, None
        elif up == "T":
            x, y = nums(2)
            cp = (2 * cur[0] - last_quad[0], 2 * cur[1] - last_quad[1]) if last_quad else cur
            end = (ox + x, oy + y)
            out.append(f"Q {tx(cp[0])} {ty(cp[1])} {tx(end[0])} {ty(end[1])}")
            cur = end
            last_quad, last_cubic = cp, None
        elif up == "A":
            rx, ry, phi, large_arc, sweep, x, y = nums(7)
            end = (ox + x, oy + y)
            for c1, c2, ep in arc_to_cubics(cur[0], cur[1], rx, ry, phi, int(large_arc != 0), int(sweep != 0), end[0], end[1]):
                out.append(f"C {tx(c1[0])} {ty(c1[1])} {tx(c2[0])} {ty(c2[1])} {tx(ep[0])} {ty(ep[1])}")
            cur = end
            last_cubic = last_quad = None
        else:
            raise ValueError(f"Unsupported SVG command {cmd!r}")

    return " ".join(out)


def convert_svg_to_symbol_json(
    svg_path: pathlib.Path,
    name: str,
    weights: list[str],
    scales: list[str],
) -> dict:
    tree = ET.parse(svg_path)
    root = tree.getroot()
    vb = root.attrib.get("viewBox", "0 0 24 24").replace(",", " ").split()
    if len(vb) != 4:
        raise ValueError(f"{svg_path}: invalid viewBox {root.attrib.get('viewBox')!r}")
    min_x, min_y, vw, vh = (float(v) for v in vb)
    if vw <= 0 or vh <= 0:
        raise ValueError(f"{svg_path}: non-positive viewBox dimensions")

    # Normalize so the longest side is 1.0 pt, keeping true aspect ratio.
    scale = 1.0 / max(vw, vh)
    cw = float(fmt(vw * scale))
    ch = float(fmt(vh * scale))

    layers = []
    for elem in root.iter():
        tag = elem.tag.split("}")[-1]
        if tag != "path":
            continue
        if elem.attrib.get("stroke") and elem.attrib.get("stroke") != "none":
            raise ValueError(f"{svg_path}: stroked path rejected (UiUi PathRasterizer is fill-only)")
        d = elem.attrib.get("d", "").strip()
        if not d:
            continue
        op = elem.attrib.get("data-uiui-op", "fill")
        if op not in ("fill", "clear"):
            raise ValueError(f"{svg_path}: invalid data-uiui-op={op!r}")
        raw_rule = elem.attrib.get("fill-rule", "nonzero").strip().lower()
        fill_rule = "evenOdd" if raw_rule == "evenodd" else "nonZero"
        layers.append(
            {
                "path": svg_path_to_uiui_yup(d, min_x, min_y, vw, vh, scale),
                "operation": op,
                "fillRule": fill_rule,
            }
        )

    if not layers:
        raise ValueError(f"{svg_path}: contains no <path> elements")

    variants = []
    for weight in weights:
        for size_class in scales:
            variants.append(
                {
                    "weight": weight,
                    "scale": size_class,
                    "contentSize": [cw, ch],
                    "alignmentRect": [0.0, 0.0, cw, ch],
                    "baselineOffset": 0.0,
                    "layers": layers,
                }
            )
    return {"name": name, "variants": variants}


def verify_archive(data: bytes, expected_symbols: list[str], expected_scales: list[str]) -> int:
    """Mirror of UiUi Source/Resources/Internal/ResourceArchive.cpp::load() + parseGlyph()."""
    if len(data) < HEADER_STRUCT.size:
        raise ValueError("Archive smaller than header")
    magic, version, reserved, count, table_off, strings_off, strings_len = HEADER_STRUCT.unpack_from(data, 0)
    if magic != MAGIC or version != FORMAT_VERSION or reserved != 0:
        raise ValueError(f"Bad archive header: magic={magic!r}, version={version}")
    if count == 0 or table_off + count * ENTRY_STRUCT.size > len(data) or strings_off + strings_len > len(data):
        raise ValueError("Archive header bounds out of range")

    strings = data[strings_off : strings_off + strings_len]
    prev_key = None
    found_scales: dict[str, set[int]] = {}

    for i in range(count):
        name_off, name_len, kind, weight, size_class, pad, scale, pay_off, pay_len = ENTRY_STRUCT.unpack_from(
            data, table_off + i * ENTRY_STRUCT.size
        )
        if name_len == 0 or name_off + name_len > len(strings) or pay_len == 0 or pay_off + pay_len > len(data):
            raise ValueError(f"Entry {i} out of bounds")
        if pad != 0:
            raise ValueError(f"Entry {i} non-zero padding byte")
        name_bytes = strings[name_off : name_off + name_len]
        name = name_bytes.decode("utf-8")
        key = (name_bytes, kind, weight, size_class, scale)
        if prev_key is not None and prev_key >= key:
            raise ValueError(f"Entries not strictly sorted at {name!r}")
        prev_key = key

        payload = data[pay_off : pay_off + pay_len]
        if kind == KIND_VECTOR_GLYPH:
            if not (1 <= weight <= 9) or not (1 <= size_class <= 3) or scale != 0.0:
                raise ValueError(f"Invalid glyph key for {name!r}")
            if len(payload) < 32:
                raise ValueError(f"Truncated glyph header for {name!r}")
            metrics = struct.unpack_from("<7f", payload, 0)
            if not all(math.isfinite(m) for m in metrics):
                raise ValueError(f"Non-finite glyph metric for {name!r}")
            if metrics[0] <= 0 or metrics[1] <= 0 or metrics[4] < 0 or metrics[5] < 0:
                raise ValueError(f"Invalid glyph box for {name!r}")
            (layer_count,) = struct.unpack_from("<I", payload, 28)
            if layer_count == 0:
                raise ValueError(f"Zero layers for {name!r}")
            off = 32
            for _ in range(layer_count):
                if off + 12 > len(payload):
                    raise ValueError(f"Truncated layer header for {name!r}")
                op, fill_rule, lpad, verb_count, point_count = struct.unpack_from("<BBHII", payload, off)
                off += 12
                if op > 1 or fill_rule > 1 or lpad != 0 or verb_count == 0:
                    raise ValueError(f"Invalid layer header for {name!r}")
                verb_bytes = ((verb_count + 3) // 4) * 4
                if off + verb_bytes + point_count * 8 > len(payload):
                    raise ValueError(f"Truncated layer data for {name!r}")
                expected_pts = 0
                for vi in range(verb_count):
                    v = payload[off + vi]
                    if v > VERB_CLOSE or (vi == 0 and v != VERB_MOVE):
                        raise ValueError(f"Invalid verb {v} in {name!r}")
                    expected_pts += VERB_POINT_COUNTS[v]
                if expected_pts != point_count:
                    raise ValueError(f"Point count mismatch for {name!r}: {expected_pts} != {point_count}")
                pts_off = off + verb_bytes
                coords = struct.unpack_from(f"<{point_count * 2}f", payload, pts_off)
                if not all(math.isfinite(c) for c in coords):
                    raise ValueError(f"Non-finite point coordinate in {name!r}")
                off = pts_off + point_count * 8
            if off != len(payload):
                raise ValueError(f"Trailing bytes in glyph payload for {name!r}")
            found_scales.setdefault(name, set()).add(size_class)
        elif kind != KIND_IMAGE:
            raise ValueError(f"Unknown entry kind {kind}")

    scale_ids = {"small": 1, "medium": 2, "large": 3}
    req_scale_ids = {scale_ids[s] for s in expected_scales}
    missing = []
    for sym in expected_symbols:
        got = found_scales.get(sym, set())
        if not req_scale_ids.issubset(got):
            missing.append(sym)
    if missing:
        raise ValueError(f"Missing symbols or scale classes: {missing}")
    return count


def main() -> None:
    parser = argparse.ArgumentParser(description="Compile D'Tunes SVG icons to UiUi DTunesSymbols.cpp")
    parser.add_argument("--manifest", type=pathlib.Path, default=TOOLS_DIR / "DTunesSymbols.json")
    parser.add_argument("--svg-dir", type=pathlib.Path, default=TOOLS_DIR / "svg-sources")
    parser.add_argument("--uiui-dir", type=pathlib.Path, default=DEFAULT_UIUI_DIR)
    parser.add_argument(
        "--weights",
        default="regular",
        help="Comma-separated symbol weights to embed (default: regular; ResourceArchive falls back to nearest weight)",
    )
    parser.add_argument(
        "--scales",
        default="small,medium,large",
        help="Comma-separated symbol scales to embed (default: small,medium,large; exact match required by UiUi)",
    )
    parser.add_argument("--symbol", default="dtunesSystemResourceArchive")
    parser.add_argument("--embed", type=pathlib.Path, required=True, help="Output DTunesSymbols.cpp path")
    parser.add_argument("--archive-out", type=pathlib.Path, help="Optional raw UiUi.resources output path")
    parser.add_argument("--check-uiui-sources", action="store_true", help="Verify UiUi internal systemNamed() symbols exist")
    parser.add_argument("--icons-header", type=pathlib.Path, help="Optional src/core/Icons.h to verify 100% IconName coverage")
    args = parser.parse_args()

    builder = args.uiui_dir / "script/resources/build_resources.py"
    if not builder.is_file():
        raise SystemExit(f"compile_symbols.py: build_resources.py not found at {builder}")

    manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
    symbol_names: list[str] = manifest.get("symbols", [])
    if not symbol_names:
        raise SystemExit("compile_symbols.py: manifest lists no symbols")

    weights = [w.strip() for w in args.weights.split(",") if w.strip()]
    scales = [s.strip() for s in args.scales.split(",") if s.strip()]
    sym_set = set(symbol_names)

    # Verify all hardcoded UiUi internal systemNamed() calls are present.
    if args.check_uiui_sources:
        required_internal = {
            "checkmark",
            "chevron.backward",
            "chevron.forward",
            "chevron.down",
            "chevron.up.chevron.down",
            "circle",
            "circlebadge.fill",
            "ellipsis",
            "info.circle",
            "line.3.horizontal",
            "minus",
            "minus.circle.fill",
            "plus",
            "plus.circle.fill",
            "progress.indicator",
        }
        missing_internal = sorted(required_internal - sym_set)
        if missing_internal:
            raise SystemExit(f"compile_symbols.py: missing internal UiUi symbols: {missing_internal}")

    # Verify every canonical IconName declared in Icons.h exists in the manifest.
    if args.icons_header and args.icons_header.is_file():
        header_text = args.icons_header.read_text(encoding="utf-8")
        declared = set(re.findall(r'inline\s+constexpr\s+std::string_view\s+\w+\s*=\s*"([^"]+)"', header_text))
        missing_header = sorted(declared - sym_set)
        if missing_header:
            raise SystemExit(f"compile_symbols.py: Icons.h symbols missing from manifest: {missing_header}")

    with tempfile.TemporaryDirectory(prefix="dtunes-symbols-") as tmp:
        json_dir = pathlib.Path(tmp) / "symbols"
        json_dir.mkdir()
        for name in symbol_names:
            svg_path = args.svg_dir / f"{name}.svg"
            if not svg_path.is_file():
                raise SystemExit(f"compile_symbols.py: missing SVG source {svg_path}")
            obj = convert_svg_to_symbol_json(svg_path, name, weights, scales)
            (json_dir / f"{name}.json").write_text(json.dumps(obj, separators=(",", ":")), encoding="utf-8")

        raw_archive = pathlib.Path(tmp) / "UiUi.resources"
        cmd_bin = [
            sys.executable,
            str(builder),
            str(args.manifest),
            "--symbols",
            str(json_dir),
            "--weights",
            ",".join(weights),
            "--output",
            str(raw_archive),
        ]
        subprocess.run(cmd_bin, check=True)
        archive_bytes = raw_archive.read_bytes()
        entry_count = verify_archive(archive_bytes, symbol_names, scales)

        if args.archive_out:
            args.archive_out.parent.mkdir(parents=True, exist_ok=True)
            args.archive_out.write_bytes(archive_bytes)

        args.embed.parent.mkdir(parents=True, exist_ok=True)
        cmd_embed = [
            sys.executable,
            str(builder),
            str(args.manifest),
            "--symbols",
            str(json_dir),
            "--weights",
            ",".join(weights),
            "--symbol",
            args.symbol,
            "--embed",
            str(args.embed),
        ]
        subprocess.run(cmd_embed, check=True)

    print(
        f"compile_symbols.py: verified {len(symbol_names)} symbols "
        f"({entry_count} archive entries, {len(archive_bytes):,} B raw) -> {args.embed}"
    )


if __name__ == "__main__":
    main()
