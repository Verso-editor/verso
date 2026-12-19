"""Build static/fonts/*.woff2 (all six typefaces + the code font; every look can use any of them) from the OFL sources in concepts/fonts-src (needs fonttools + brotli).
Sources are not in git: download each family's .ttf files + OFL.txt from
https://github.com/google/fonts/tree/main/ofl/<dir> (dirs listed in FONTS) into concepts/fonts-src/<dir>/.
Keeps Latin (incl. Vietnamese) + punctuation, all OpenType layout features; pins unused width axes and trims Newsreader to the weights Manuscript uses (400-700)."""
import io, os, shutil, sys
from pathlib import Path
from fontTools.ttLib import TTFont
from fontTools.subset import Subsetter, Options
from fontTools.varLib import instancer

ROOT = Path(__file__).resolve().parent.parent
SRC, OUT = ROOT / "concepts/fonts-src", ROOT / "static/fonts"
RANGES = os.environ.get("VERSO_FONT_RANGES") or "U+0000-024F,U+0259,U+02BB-02BC,U+02C6-02DD,U+0300-036F,U+1E00-1EFF,U+2000-206F,U+20A0-20CF,U+2100-2152,U+2190-2199,U+2212,U+2215,U+2260-2265,U+FEFF,U+FFFD"
FONTS = [  # out name, source file, axes to pin
    ("nunito", "nunito/Nunito[wght].ttf", {}), ("nunito-italic", "nunito/Nunito-Italic[wght].ttf", {}),
    ("caveat", "caveat/Caveat[wght].ttf", {}),
    ("lexend", "lexend/Lexend[wght].ttf", {}),
    ("newsreader", "newsreader/Newsreader[opsz,wght].ttf", {"wght": (400, 700), "opsz": (12, 72)}), ("newsreader-italic", "newsreader/Newsreader-Italic[opsz,wght].ttf", {"wght": (400, 700), "opsz": (12, 72)}),
    ("crimsonpro", "crimsonpro/CrimsonPro[wght].ttf", {}), ("crimsonpro-italic", "crimsonpro/CrimsonPro-Italic[wght].ttf", {}),
    ("bricolage", "bricolagegrotesque/BricolageGrotesque[opsz,wdth,wght].ttf", {"wdth": 100}),
    ("anton", "anton/Anton-Regular.ttf", {}),
    ("archivo", "archivo/Archivo[wdth,wght].ttf", {"wdth": 100}), ("archivo-italic", "archivo/Archivo-Italic[wdth,wght].ttf", {"wdth": 100}),
    ("jetbrainsmono", "jetbrainsmono/JetBrainsMono[wght].ttf", {}), ("jetbrainsmono-italic", "jetbrainsmono/JetBrainsMono-Italic[wght].ttf", {}),
]

def unicodes(spec):
    out = []
    for part in spec.split(","):
        a, _, b = part[2:].partition("-")
        out += range(int(a, 16), int(b or a, 16) + 1)
    return out

def main():
    OUT.mkdir(exist_ok=True)
    total = 0
    for name, rel, pin in FONTS:
        font = TTFont(SRC / rel)
        if pin:
            font = instancer.instantiateVariableFont(font, pin)
            buf = io.BytesIO(); font.save(buf); buf.seek(0); font = TTFont(buf)  # reload: avoids a lazy-gvar KeyError
        opts = Options(); opts.flavor = "woff2"; opts.layout_features = ["*"]; opts.name_IDs = ["*"]
        opts.notdef_outline = True; opts.drop_tables += ["DSIG"]
        sub = Subsetter(opts); sub.populate(unicodes=unicodes(RANGES)); sub.subset(font)
        dest = OUT / f"{name}.woff2"
        font.flavor = "woff2"; font.save(dest)
        total += dest.stat().st_size
        print(f"{dest.name:28} {dest.stat().st_size / 1024:6.1f} KB")
    for d in sorted({rel.split('/')[0] for _, rel, _ in FONTS}):
        shutil.copy(SRC / d / "OFL.txt", OUT / f"{d}-OFL.txt")
    print(f"total {total / 1024:.0f} KB; RANGES={RANGES}")

if __name__ == "__main__":
    sys.exit(main())
