"""Russian and Ukrainian for the family: Onest (SIL OFL 1.1), cut to the Cyrillic letters and matched to Stack Sans.

Stack Sans has no Cyrillic, so in a Russian or Ukrainian interface the Cyrillic letters come from the next font in
family.css's list, set right beside Stack Sans' Latin and numbers. Onest's lowercase is smaller and its strokes are
thinner than Stack Sans' at the same size and weight, so this copy is changed to sit next to it:
  - size: the em is made smaller (unitsPerEm 1000 -> 952), which draws every letter 5% larger. Onest's x-height then
    matches Stack Sans' (527 / 952 vs 560 / 1000); its capitals come out a little taller, the closer match overall.
    The outlines are not touched;
  - line height: ascent and descent are set to Stack Sans' (1.0 and 0.3 em), so a Cyrillic letter never makes a line
    taller or moves its baseline;
  - weight: the weight axis is cut to Onest's 480-655 and relabelled 400-700, so the weights the interface asks for
    (400, 500, 600, 700) draw strokes as thick as Stack Sans' at that weight (measured across the stem of n / п at
    mid x-height, then 3% lighter, because Cyrillic words are denser than Latin ones);
  - letters: Cyrillic and Cyrillic Supplement, the numero sign and nothing else (Latin, numbers and punctuation stay
    Stack Sans).
The family is renamed "Onest DotAny", so an Onest someone has installed is never shadowed by this changed copy (the OFL
allows a changed copy under a new name; Onest reserves none).

    python -I shared/scripts/subset-cyrillic.py <Onest[wght].ttf> <out folder>
"""
import sys
from pathlib import Path
from fontTools.ttLib import TTFont, newTable
from fontTools.varLib import instancer
from fontTools import subset

src, out = Path(sys.argv[1]), Path(sys.argv[2])
NAME = 'Onest DotAny'
SCALE = 1.05
# Stack Sans weight -> Onest weight drawing the same stroke at SCALE
WEIGHTS = {400: 480, 500: 565, 600: 610, 700: 655}

font = TTFont(src)
lo, hi = WEIGHTS[400], WEIGHTS[700]
font = instancer.instantiateVariableFont(font, {'wght': (lo, lo, hi)})

chars = set(range(0x0400, 0x0530)) | {0x2116}
opts = subset.Options()
opts.layout_features = ['*']
opts.name_IDs = ['*']
opts.name_languages = ['*']
opts.notdef_outline = True
opts.glyph_names = False
sub = subset.Subsetter(opts)
sub.populate(unicodes=chars)
sub.subset(font)

# the axis now runs 480-655 with 480 as default; label it 400-700 and map 500 and 600 onto their measured weights
axis = font['fvar'].axes[0]
axis.minValue, axis.defaultValue, axis.maxValue = 400.0, 400.0, 700.0
font['fvar'].instances = []
avar = newTable('avar')
norm = lambda d: (d - lo) / (hi - lo)
avar.segments = {'wght': {-1.0: -1.0, 0.0: 0.0,
                          **{(u - 400) / 300: norm(d) for u, d in WEIGHTS.items() if u not in (400, 700)},
                          1.0: 1.0}}
font['avar'] = avar
for t in ('STAT',):
    if t in font:
        del font[t]

upm = round(font['head'].unitsPerEm / SCALE)
font['head'].unitsPerEm = upm
asc, desc = round(1.0 * upm), -round(0.3 * upm)
font['hhea'].ascent, font['hhea'].descent, font['hhea'].lineGap = asc, desc, 0
os2 = font['OS/2']
os2.sTypoAscender, os2.sTypoDescender, os2.sTypoLineGap = asc, desc, 0
os2.usWinAscent, os2.usWinDescent = asc, -desc
os2.fsSelection |= 1 << 7  # USE_TYPO_METRICS
os2.usWeightClass = 400
if 'MVAR' in font:  # the metrics are fixed now; let no weight move them
    del font['MVAR']

version = font['name'].getDebugName(5) or ''
for rec in list(font['name'].names):
    if rec.nameID in (1, 16):
        rec.string = NAME
    elif rec.nameID in (2, 17):
        rec.string = 'Regular'
    elif rec.nameID == 4:
        rec.string = NAME
    elif rec.nameID == 6:
        rec.string = 'OnestDotAny-Regular'
    elif rec.nameID == 3:
        rec.string = f'{version};DotAny;OnestDotAny'
    elif rec.nameID == 25:
        rec.string = 'OnestDotAny'

path = out / 'OnestDotAny-wght.ttf'
font.save(path)
print(path, round(path.stat().st_size / 1024), 'KB', len(font.getBestCmap()), 'characters')
