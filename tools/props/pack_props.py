"""Fetch Poly Haven models (CC0) and pack each as one small .glb for the immersive table.

Usage, from the repo root::

    python tools/props/pack_props.py [name ...]

With no names, every model in ``MODELS`` is packed. Each lands in
``frontend/public/engine/models/<name>.glb``: geometry meshopt-compressed, textures WebP. Keep
each under the repo's 500 KB limit for an added file. The packing is done by ``gltf-transform``
from ``tools/figures/node_modules`` (run ``npm install`` there once). Nothing here is part of the
app build.

Poly Haven serves a model as a ``.gltf`` plus the files it names; the list of both comes from
their public API. No account and no licence step: the assets are CC0.
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "frontend" / "public" / "engine" / "models"
GLTF_TRANSFORM = (
    ROOT / "tools" / "figures" / "node_modules" / "@gltf-transform" / "cli" / "bin" / "cli.js"
)
AGENT = {"User-Agent": "asset-fetch/1.0"}

# name -> (the share of its triangles to keep, the longest side of its textures in pixels).
MODELS: dict[str, tuple[float, int]] = {
    "wine_barrel_01": (1.0, 1024),
    "wooden_crate_01": (1.0, 1024),
    "treasure_chest": (0.1, 768),
    "wooden_stool_02": (1.0, 1024),
    "round_wooden_table_01": (1.0, 1024),
    "WoodenTable_01": (1.0, 1024),
}


def fetch(url: str, to: Path) -> None:
    """Download one file, making its folder."""
    to.parent.mkdir(parents=True, exist_ok=True)
    request = urllib.request.Request(url, headers=AGENT)  # noqa: S310 - fixed https host
    with urllib.request.urlopen(request, timeout=120) as got:  # noqa: S310
        to.write_bytes(got.read())


def pack(name: str, keep: float, size: int) -> Path:
    """Download one model at 1k and pack it. Returns the .glb written."""
    request = urllib.request.Request(
        f"https://api.polyhaven.com/files/{name}", headers=AGENT
    )  # noqa: S310
    with urllib.request.urlopen(request, timeout=60) as got:  # noqa: S310
        files = json.load(got)
    entry = files["gltf"]["1k"]["gltf"]
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        source = folder / f"{name}.gltf"
        fetch(entry["url"], source)
        for relative, item in entry.get("include", {}).items():
            fetch(item["url"], folder / relative)
        OUT.mkdir(parents=True, exist_ok=True)
        target = OUT / f"{name}.glb"
        command = [
            "node",
            str(GLTF_TRANSFORM),
            "optimize",
            str(source),
            str(target),
            "--compress",
            "meshopt",
            "--texture-compress",
            "webp",
            "--texture-size",
            str(size),
            "--simplify",
            "true" if keep < 1 else "false",
            "--simplify-ratio",
            str(keep),
            "--simplify-error",
            "0.002",
        ]
        subprocess.run(command, check=True)  # noqa: S603 - fixed program, our own arguments
    return target


def main(names: list[str]) -> int:
    """Pack the named models, or all of them."""
    wanted = names or list(MODELS)
    for name in wanted:
        if name not in MODELS:
            print(f"not in MODELS: {name}")
            return 1
        made = pack(name, *MODELS[name])
        print(f"{name}: {made.stat().st_size / 1024:.0f} KB")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
