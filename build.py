#!/usr/bin/env python3
"""
Buduje jednopplikową stronę index.html z plików źródłowych w src/.

Po co jeden plik? GitHub Pages serwuje go od razu, a strona działa też
po zapisaniu na iPhonie (bez internetu, bez CDN). Biblioteka JSZip
(licencja MIT) jest osadzana lokalnie w pliku wynikowym.

Użycie:
    python3 build.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).parent
SRC = ROOT / "src"
JSZIP = ROOT / "vendor" / "jszip.min.js"


def read(path: pathlib.Path) -> str:
    if not path.exists():
        sys.exit(f"Brak pliku: {path}")
    return path.read_text(encoding="utf-8")


def main() -> None:
    html = read(SRC / "template.html")
    css = read(SRC / "styles.css")
    jszip = read(JSZIP)
    slicer = read(SRC / "slicer.js")
    app = read(SRC / "app.js")

    html = html.replace("/*__CSS__*/", css)
    html = html.replace("/*__JSZIP__*/", jszip)
    html = html.replace("/*__SLICER__*/", slicer)
    html = html.replace("/*__APP__*/", app)

    out = ROOT / "index.html"
    out.write_text(html, encoding="utf-8")
    print(f"Zbudowano {out} ({out.stat().st_size/1024:.0f} KB)")


if __name__ == "__main__":
    main()
