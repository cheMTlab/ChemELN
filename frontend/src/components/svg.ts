/** RDKit SVGs come with a fixed pixel size: make them scale to their container instead of
 * spilling over neighbouring text. */
export function responsiveSvg(svg: string): string {
  return svg
    .replace(/(<svg\b[^>]*?)\swidth=(['"])[^'"]*\2/, '$1 width="100%"')
    .replace(/(<svg\b[^>]*?)\sheight=(['"])[^'"]*\2/, '$1 style="height:auto;max-width:100%"')
}
