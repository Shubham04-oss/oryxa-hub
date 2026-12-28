# Draws the pictures beside it, which src/ui.tsx shows: six characters in six states, big and small.
# By hand, when a state or a character is new; no part of the build:
#   python3 -m venv /tmp/mascot && /tmp/mascot/bin/pip install numpy==2.5.5 pillow==13.0.0
#   /tmp/mascot/bin/python web/mascot/render.py             # all, in half a minute
#   /tmp/mascot/bin/python web/mascot/render.py 0- 3-bad    # those whose names start so
import sys
from math import cos, radians, sin
from multiprocessing import Pool
from pathlib import Path

import numpy as np
from PIL import Image

STATES = ["idle", "working", "waiting", "off", "gone", "bad"]
TONES = ["#f48c62", "#52bf9f", "#9f8fe8", "#ecb955", "#e88db3", "#6ba8ea"]
GREY = "#8e9095"
# A round body with soft arms melted into it, each: angle (0 right, 90 down), length, how thick at
# its start and at its end, how far it leans to you. The picture is 94 wide, its middle at 0.
ARMS = [
    [(-60, 27, 13.5, 13.5, 3), (14, 28, 13, 13, -1), (98, 24, 16, 15.5, 5), (192, 27, 13, 13.5, 2)],
    [(-84, 27, 16, 13, 1), (40, 27, 13.5, 14, 5), (150, 28, 14, 15, 4)],
    [(-150, 25, 13, 14, 2), (-40, 28, 14, 14.5, 2), (38, 24, 14, 14, 5), (100, 22, 14, 15, 4), (160, 24, 12, 13, 3)],
    [(-94, 27, 11.5, 12.5, 0), (-22, 27, 12, 13, 2), (50, 26, 12, 13, 4), (120, 27, 12, 12.5, 4), (194, 26, 12, 13, 2)],
    [(-122, 27, 14, 14.5, 1), (-52, 24, 13, 12.5, 1), (36, 22, 15, 15, 5), (122, 25, 15, 16, 4)],
    [(-90, 14, 22, 20, 1), (22, 30, 11, 12.5, 4), (158, 30, 11, 12.5, 4), (90, 16, 16, 15, 5)],
]
# Its face: an eye's half width and half height, half the gap between them, their height, the smile's
# half width.
FACES = [
    (3.5, 4.3, 8.6, -2, 4.0),
    (3.9, 4.1, 7.6, 0, 2.8),
    (3.0, 3.4, 10.6, -1, 3.4),
    (3.4, 4.0, 8.6, -2, 5.0),
    (3.2, 4.5, 7.4, -3, 3.0),
    (3.6, 3.3, 9.6, -2, 3.2),
]


def pose(state, character):
    """What a state does to the body: a new state starts here."""
    arms = ARMS[character]
    c = dict(r=23, cx=0, cy=0, sy=1.0, ball=None, eyes="open", ey=0)
    if state == "waiting":  # The arm nearest the top right goes, for one held up high.
        arms = [(a, l * 0.88, w * 0.95, e * 0.95, z) for a, l, w, e, z in arms if abs((a + 58 + 540) % 360 - 180) > 46]
        arms += [(-58, 49, 11, 13, 6)]
        c.update(cx=-6, cy=10)
    if state == "working":
        arms = [(a, l * 0.9, w * 0.92, e * 0.92, z) for a, l, w, e, z in arms]
        c.update(cx=-5, cy=5, r=22, ball=(37, -33, 9.5))
    if state == "off":
        arms = [(176, 24, 15, 14.5, 4), (4, 23, 15, 14, 4), (-96, 8, 17, 17, 3), (64, 14, 14, 14, 8)]
        c.update(r=21, cy=13, sy=0.72, eyes="shut", ey=-1)
    if state == "bad":
        arms = [(158, 32, 11, 11, 4), (24, 31, 11, 11, 4), (-88, 12, 17, 16, 2), (90, 8, 16, 16, 6)]
        c.update(r=20, cy=13, sy=0.84, eyes="sad", ey=-7)
    if state == "gone":
        c.update(eyes=None)
    if state == "drop":
        arms = []
        c.update(r=42, eyes=None)
    c["arms"] = [(np.array([cos(radians(a)) * l, sin(radians(a)) * l, z]), w, e) for a, l, w, e, z in arms]
    return c


def rgb(tone):
    return np.array([(int(tone[i : i + 2], 16) / 255) ** 2.2 for i in (1, 3, 5)])


def tone_of(state, character):
    return rgb(GREY if state in ("off", "gone") else TONES[character])


def melt(a, b, k=15):
    h = np.maximum(k - np.abs(a - b), 0) / k
    return np.minimum(a, b) - h * h * k * 0.25


def field(p, c):
    """How far each point is from the body: below 0 is inside."""
    x, y, z = p[0] - c["cx"], (p[1] - c["cy"]) / c["sy"], p[2] / 0.92
    d = np.sqrt(x * x + y * y + z * z) - c["r"]
    for b, w, e in c["arms"]:
        h = np.clip((x * b[0] + y * b[1] + z * b[2]) / (b @ b), 0, 1)
        d = melt(d, np.sqrt((x - b[0] * h) ** 2 + (y - b[1] * h) ** 2 + (z - b[2] * h) ** 2) - (w + (e - w) * h))
    d = d * min(c["sy"], 0.92)
    if c["ball"]:
        bx, by, br = c["ball"]
        d = np.minimum(d, np.sqrt((p[0] - bx) ** 2 + (p[1] - by) ** 2 + (p[2] - 6) ** 2) - br)
    return d


def body(state, character, n):
    """The lit body, `n` points wide, with no face yet."""
    c = pose(state, character)
    line = (np.arange(n) + 0.5) / n * 94 - 47
    x, y = np.meshgrid(line, line)
    p = np.stack([x, y, np.full_like(x, 60.0)])
    down = np.array([0, 0, -1.0]).reshape(3, 1, 1)
    t = np.zeros(x.shape)
    for _ in range(48):
        d = field(p + down * t, c)
        t = np.where((d > 0.02) & (t < 130), t + np.maximum(d, 0.01) * 0.85, t)
    hit = field(p + down * t, c) < 0.25
    q = (p + down * t)[:, hit]
    step = np.eye(3) * 0.6
    normal = np.stack([field(q + step[a][:, None], c) - field(q - step[a][:, None], c) for a in range(3)])
    normal = normal / np.sqrt((normal * normal).sum(0))
    lamp = np.array([-0.46, -0.72, 0.62])
    lamp /= np.linalg.norm(lamp)
    half = lamp + np.array([0, 0, 1.0])
    half /= np.linalg.norm(half)
    # Darker in the folds, and where an arm stands before the lamp.
    fold = np.ones(q.shape[1])
    for s in (3, 7, 13, 20):
        fold -= np.clip(s - field(q + normal * s, c), 0, None) / s * 0.13
    fold = np.clip(fold, 0.25, 1)
    seen = np.ones(q.shape[1])
    for s in range(2, 42, 4):
        seen = np.minimum(seen, np.clip(0.5 + field(q + normal * 1.2 + lamp[:, None] * s, c) / s * 3.2, 0, 1))
    tone = tone_of(state, character)
    lit = np.clip((normal.T @ lamp + 0.35) / 1.35, 0, 1) ** 1.25 * (0.45 + 0.55 * seen)
    up = np.clip(0.5 - 0.5 * normal[1], 0, 1)
    light = lit * 1.02 + (0.17 + 0.26 * up) * fold + np.clip(normal[1], 0, 1) * 0.10 * fold
    # Its shade is richer, not greyer; soft light round the edge; a satin shine.
    col = (tone[:, None] ** (1 + 0.38 * np.clip(1 - light, 0, 1))) * light
    col += (1 - np.clip(normal[2], 0, 1)) ** 3 * (0.10 + 0.20 * up) * fold * (tone[:, None] * 0.6 + 0.4)
    shine = np.clip(normal.T @ half, 0, 1)
    col += (shine**26) * 0.13 * seen + (shine**110) * 0.10 * seen
    out = np.zeros((n, n, 4))
    out[..., :3][hit] = np.clip(col.T, 0, 1)
    out[..., 3] = hit
    return out, c, x, y, hit


def picture(state, character, out, c, x, y, hit, big=1.0):
    """Paints the face on a body, `big` times its size, and halves the picture for soft edges."""
    out = out.copy()
    tone = tone_of(state, character)
    ink = tone**1.5 * 0.075 + 0.006  # A very dark shade of its own colour, never black.

    def edge(d, w=0.22):
        return np.clip(0.5 - d / w, 0, 1)

    def put(col, m):
        out[..., :3] = out[..., :3] * (1 - m[..., None]) + col * m[..., None]

    def stroke(u, off, w, bend, thick):
        d = np.where(np.abs(u) < w, np.abs(off) / np.sqrt(1 + (bend * u / w) ** 2), np.hypot(np.abs(u) - w, off))
        put(ink, edge(d - thick, 0.35))

    if c["eyes"]:
        wide, high, gap, ey, smile = FACES[character]
        wide, high, gap, smile = wide * big, high * big, gap * big, smile * big
        is_open = c["eyes"] == "open"
        cx, cy = c["cx"], c["cy"] + (ey if is_open else c["ey"]) * c["sy"]
        if is_open:
            blush = np.array([0.95, 0.22, 0.20]) * 0.75 + tone * 0.25
            for s in (-1, 1):
                u, v = (x - cx - s * (gap + 5.2)) / 3.6, (y - cy - 5.0) / 2.3
                put(blush, np.exp(-((u**2 + v**2) ** 1.3)) * 0.21 * hit)
        for s in (-1, 1):
            u, v = x - cx - s * gap, y - cy
            if is_open:
                eye = edge((np.sqrt((u / wide) ** 2 + (v / high) ** 2) - 1) * wide)
                put(ink, eye)
                put(ink * 2.6 + tone * 0.10, eye * np.clip(v / high, 0, 1) ** 1.5 * 0.8)
                put(np.ones(3), edge(np.hypot(u + wide * 0.28, v + high * 0.36) - wide * 0.36))
                put(np.ones(3), edge(np.hypot(u - wide * 0.34, v - high * 0.36) - wide * 0.17) * 0.75)
            else:
                w = 4.2 * big
                off = v - (1 - (u / w) ** 2) * 2.0 + 1 if c["eyes"] == "shut" else v - s * u * 0.34
                stroke(u, off, w, 0.7, 0.95 * big)
        if c["eyes"] != "shut":
            u, v = x - cx, y - (cy + high + 1.9)
            curve = 1 - (u / smile) ** 2 if is_open else (u / smile) ** 2
            stroke(u, v - curve * smile * 0.42, smile, 0.84, 0.85 * big)
    out[..., :3] = np.clip(out[..., :3], 0, 1) ** (1 / 2.2) * out[..., 3:]
    n = len(x) // 2
    out = out.reshape(n, 2, n, 2, 4).mean((1, 3))
    alpha = out[..., 3:]
    out[..., :3] = np.where(alpha > 0, out[..., :3] / np.maximum(alpha, 1e-6), 0)
    if state == "gone":
        out[..., 3] *= 0.62
    return Image.fromarray((np.clip(out, 0, 1) * 255 + 0.5).astype("uint8"), "RGBA")


def draw(name):
    def save(image, as_name, quality):
        image.save(Path(__file__).parent / f"{as_name}.webp", quality=quality, method=6)

    if name == "hero":  # The first one, for the places that show it large.
        save(picture("idle", 0, *body("idle", 0, 840)), name, 90)
    elif name == "drop":  # The little ball that goes round it.
        save(picture("drop", 2, *body("drop", 2, 240)), name, 90)
    else:
        character, state = name.split("-")
        lit = body(state, int(character), 480)
        save(picture(state, int(character), *lit), name, 88)
        # For 26 px on the page, at three times the pixels: a face a third larger, or it is lost.
        small = picture(state, int(character), *lit, big=1.34).resize((78, 78), Image.LANCZOS)
        save(small, f"{name}-small", 92)


if __name__ == "__main__":
    names = [f"{character}-{state}" for character in range(len(ARMS)) for state in STATES] + ["hero", "drop"]
    with Pool() as pool:
        pool.map(draw, [name for name in names if name.startswith(tuple(sys.argv[1:] or [""]))], 1)
