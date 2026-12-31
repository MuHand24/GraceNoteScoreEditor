// The text layer of a PDF page in page-image pixels. Takes a pdf.js page, so the evaluation tool can use it too.

// a box reaches this far of the font size above and below the baseline
const ABOVE = .85, BELOW = .12;
/** How far down its box the baseline of an item lies. */
export const BASELINE = ABOVE / (ABOVE + BELOW);

/** -> [{ str, x0, y0, x1, y1, turned? }]  turned: the item does not run level; its box starts at its left end. */
export async function pageText(page, viewport) {
  const { items } = await page.getTextContent();
  const [a, b, c, d, e, f] = viewport.transform;
  return items.filter(i => i.str?.trim()).map(item => {
    const [ta, tb, tc, td, tx, ty] = item.transform;
    const x = a * tx + c * ty + e, y = b * tx + d * ty + f;
    const size = Math.hypot(a * tc + c * td, b * tc + d * td), width = item.width * viewport.scale;
    const turned = Math.abs(Math.atan2(b * ta + d * tb, a * ta + c * tb)) > .005;
    return { str: item.str, x0: x, y0: y - size * ABOVE, x1: x + width, y1: y + size * BELOW, ...turned && { turned } };
  });
}
