"""Convert everything in samples/ to grayscale PGM files in .cache/pgm (needs Pillow and PyMuPDF)."""
from pathlib import Path
import pymupdf
from PIL import Image, ImageOps
root = Path(__file__).resolve().parent.parent
src, out = root / 'samples', root / '.cache' / 'pgm'
out.mkdir(parents=True, exist_ok=True)
for f in sorted(p for p in src.rglob('*') if p.is_file()):
    name = '__'.join(f.relative_to(src).with_suffix('').parts)
    if f.suffix.lower() == '.pdf':
        for i, page in enumerate(pymupdf.open(f), 1):
            pix = page.get_pixmap(dpi=200, colorspace=pymupdf.csGRAY)
            Image.frombytes('L', (pix.width, pix.height), pix.samples).save(out / f'{name}_p{i}.pgm')
    elif f.suffix.lower() in ('.png', '.jpg', '.jpeg'):
        ImageOps.exif_transpose(Image.open(f)).convert('L').save(out / f'{name}.pgm')
print(len(list(out.glob('*.pgm'))), 'images in', out)
