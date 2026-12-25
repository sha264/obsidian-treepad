# PDF font sources

The optional SC and TC fonts are static Regular (400) instances of Noto Sans SC
and Noto Sans TC from [google/fonts commit ff5f6bca](https://github.com/google/fonts/tree/ff5f6bca9517e1875f133deba6cc680c1212a936/ofl).
SIL OFL 1.1 notices are in the matching `*-OFL.txt` files. The resulting font names
do not use the reserved name “Source”.

Reproduce with FontTools 4.61.1 and GNU gzip. The source-date epochs fix the
internal TTF timestamps; `gzip -9n` omits the gzip filename/time metadata.
The last step aligns each glyph to two bytes so fontkit can write PDF subsets
using short `loca` offsets without truncating odd offsets.

| Family | Upstream path | Input SHA-256 | gzip bytes | gzip SHA-256 |
| --- | --- | --- | ---: | --- |
| SC | `ofl/notosanssc/NotoSansSC[wght].ttf` | `a3041811a78c361b1de50f953c805e0244951c21c5bd412f7232ef0d899af0da` | 6,301,091 | `0bf75c752675fc54f60cafe111de07f81935ea15509dbb2ca4f0538b6c1b7cfb` |
| TC | `ofl/notosanstc/NotoSansTC[wght].ttf` | `864727d210d54f2537bbe23b3a839436c3992af72de9322af5270897246bd44f` | 4,269,491 | `b19af207096d7adab1b1da4c29c73f56863ca0a65e3285518ac673d9afad0d0e` |

```sh
SOURCE_DATE_EPOCH=1797534571 fonttools varLib.instancer 'NotoSansSC[wght].ttf' wght=400 -o NotoSansSC-instance.ttf
SOURCE_DATE_EPOCH=1797534581 fonttools varLib.instancer 'NotoSansTC[wght].ttf' wght=400 -o NotoSansTC-instance.ttf
python - <<'PY'
from fontTools.ttLib import TTFont

for region in ('SC', 'TC'):
    font = TTFont(f'NotoSans{region}-instance.ttf', recalcTimestamp=False)
    font['glyf'].padding = 2
    font.save(f'NotoSans{region}-Regular.ttf')
PY
gzip -9n NotoSansSC-Regular.ttf NotoSansTC-Regular.ttf
```

Web serves both assets from the app origin, outside the PWA's install precache.
The plugin downloads every compressed font from the public repository's `pdf-fonts-…` release, named after the fonts' digests (`pdfFontRelease` in `scripts/plugin-build-options.mjs`); the release workflow publishes it.
