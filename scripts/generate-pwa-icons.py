#!/usr/bin/env python3
"""Generate the PWA icon set from the canonical Harmony brand asset.

The single source of truth for the Harmony mark is the WEBP data URI embedded
in `src/components/brand/harmony-logo-asset.ts` (HARMONY_LOGO_SRC, 512x512).
This script decodes it and derives every install icon the web app manifest,
iOS, and the service-worker precache need:

  public/icons/icon-192.png          192x192, manifest purpose "any"
  public/icons/icon-512.png          512x512, manifest purpose "any"
  public/icons/icon-maskable-512.png 512x512, manifest purpose "maskable"
  public/icons/apple-touch-icon.png  180x180, iOS home screen

The maskable variant scales the artwork to 80% centered on pure black — the
color of the artwork's own outer corners — so the full mark (ring, wordmark,
taglines) stays inside the maskable safe zone with no visible seam.

Requires Pillow (`python3 -c "import PIL"`). No npm dependencies.
Run from the repo root:  python3 scripts/generate-pwa-icons.py
"""

import base64
import io
import re
import sys
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
ASSET = ROOT / "src" / "components" / "brand" / "harmony-logo-asset.ts"
OUT_DIR = ROOT / "public" / "icons"

MASKABLE_BACKGROUND = (0, 0, 0)  # matches the artwork's own outer corners
MASKABLE_SCALE = 0.80  # safe-zone: content within the central 80% circle


def load_logo() -> Image.Image:
    src = ASSET.read_text(encoding="utf-8")
    match = re.search(r"data:image/webp;base64,([A-Za-z0-9+/=]+)", src)
    if not match:
        sys.exit(f"error: no WEBP data URI found in {ASSET}")
    raw = base64.b64decode(match.group(1))
    img = Image.open(io.BytesIO(raw))
    img.load()
    return img.convert("RGB")


def save(img: Image.Image, name: str) -> None:
    path = OUT_DIR / name
    img.save(path, format="PNG", optimize=True)
    print(f"wrote {path.relative_to(ROOT)} ({img.size[0]}x{img.size[1]})")


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    logo = load_logo()
    if logo.size != (512, 512):
        print(f"warning: source logo is {logo.size}, expected (512, 512)")

    save(logo.resize((192, 192), Image.LANCZOS), "icon-192.png")
    save(logo.resize((512, 512), Image.LANCZOS), "icon-512.png")
    save(logo.resize((180, 180), Image.LANCZOS), "apple-touch-icon.png")

    inner = round(512 * MASKABLE_SCALE)
    maskable = Image.new("RGB", (512, 512), MASKABLE_BACKGROUND)
    scaled = logo.resize((inner, inner), Image.LANCZOS)
    offset = (512 - inner) // 2
    maskable.paste(scaled, (offset, offset))
    save(maskable, "icon-maskable-512.png")


if __name__ == "__main__":
    main()
