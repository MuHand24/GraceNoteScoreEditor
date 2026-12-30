// The text layer of a PDF page in page-image pixels. Takes a pdf.js page, so the evaluation tool can use it too.

/** -> [{ str, x0, y0, x1, y1 }] */
export async function pageText(page, viewport) {
  const { items } = await page.getTextContent();
  const [a, b, c, d, e, f] = viewport.transform;
  return items.filter(i => i.str?.trim()).map(item => {
    const [, , tc, td, tx, ty] = item.transform;
    const x = a * tx + c * ty + e, y = b * tx + d * ty + f;
    const size = Math.hypot(a * tc + c * td, b * tc + d * td), width = item.width * viewport.scale;
    return { str: item.str, x0: x, y0: y - size * .85, x1: x + width, y1: y + size * .12 };
  });
}
