"""Download a few FLEURS test clips (CC-BY 4.0) per language for bench_stt.py.

    .venv/bin/python scripts/fetch_fleurs.py --out DIR

The archives are streamed and dropped after the first clips, so this moves a few MB, not gigabytes.
"""

import argparse
import json
import tarfile
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path, PurePosixPath

BASE = "https://huggingface.co/datasets/google/fleurs/resolve/main/data"


def fetch(config: str, out: Path, count: int) -> str:
    folder = out / config
    folder.mkdir(parents=True, exist_ok=True)
    table = urllib.request.urlopen(f"{BASE}/{config}/test.tsv", timeout=30).read().decode()
    refs = {c[1]: (c[3], c[2]) for c in (row.split("\t") for row in table.splitlines())}
    meta = []
    with (
        urllib.request.urlopen(f"{BASE}/{config}/audio/test.tar.gz", timeout=30) as response,
        tarfile.open(fileobj=response, mode="r|gz") as archive,
    ):
        for member in archive:
            name = PurePosixPath(member.name).name
            if not member.isfile() or name not in refs:
                continue
            clip = folder / f"{len(meta):03d}.wav"
            clip.write_bytes(archive.extractfile(member).read())
            meta.append({"file": clip.name, "ref": refs[name][0], "raw": refs[name][1]})
            if len(meta) >= count:
                break
    (folder / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=1))
    return f"{config}: {len(meta)} clips"


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--configs", nargs="+", default=["en_us", "sk_sk", "cs_cz", "de_de"])
    p.add_argument("--count", type=int, default=30)
    a = p.parse_args()
    with ThreadPoolExecutor(4) as pool:
        for line in pool.map(lambda c: fetch(c, a.out, a.count), a.configs):
            print(line)
