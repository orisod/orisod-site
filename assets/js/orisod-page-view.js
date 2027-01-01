// Page view: orisodPageView(page) says how a viewer shows a pdf-lib page, and turns a place on the page as shown
// into the place pdf-lib has to draw at. Pages can be turned (/Rotate), cropped (/CropBox) or start away from 0,0,
// and pdf-lib draws on the page as it is stored, so anything placed by what the person sees goes through here.
//
// orisodPageView(page) returns { width, height, rotation, at, box, matrix }: the size in points of the page as shown, its turn
// (0, 90, 180 or 270, clockwise), and at(x, y, angle), where x and y are points from the bottom left corner of the
// page as shown (y goes up) and angle turns what is drawn there (0 is upright, counterclockwise). at() returns
// { x, y, rotate } for pdf-lib's drawText, drawImage, drawRectangle and drawLine. On a page with no turn and no
// crop that starts at 0,0, at(x, y) is { x, y } unchanged. It only reads the page: never its turn or its boxes.
//
// box and matrix put a whole page on another one as it's shown, upright and without what its crop hides:
// embedPages([page], [view.box], [view.matrix]) gives a picture of view.width x view.height. Draw it with xScale and
// yScale (pdf-lib's width and height options count from the page as stored). box is the part that shows, as stored:
// { left, bottom, right, top }. matrix takes a stored point to the page as shown, the other way round from at().
//
// It reads the page exactly as PDF.js does, so the sizes are those of getViewport({ scale: 1 }): both boxes and the
// turn can come from the page's parents, corners can be in any order, the crop is cut to the media box, a crop
// that can't be read or lies outside is ignored, and a turn that isn't a multiple of 90 counts as none.
function orisodPageView(page) {
  const read = (name) => {
    try {
      const { x, y, width, height } = page.node[name]().asRectangle();
      return width && height ? [Math.min(x, x + width), Math.min(y, y + height), Math.max(x, x + width), Math.max(y, y + height)] : null;
    } catch (err) {
      return null; // missing, or not four numbers
    }
  };
  const media = read("MediaBox") || [0, 0, 612, 792];
  const crop = read("CropBox") || media;
  let box = [Math.max(media[0], crop[0]), Math.max(media[1], crop[1]), Math.min(media[2], crop[2]), Math.min(media[3], crop[3])];
  if (!(box[2] > box[0] && box[3] > box[1])) box = media;
  const [left, bottom, right, top] = box;

  let turn = 0;
  try { turn = page.node.Rotate().asNumber(); } catch (err) { /* none */ }
  turn = turn % 90 ? 0 : ((turn % 360) + 360) % 360;

  const sideways = turn === 90 || turn === 270;
  return {
    width: sideways ? top - bottom : right - left,
    height: sideways ? right - left : top - bottom,
    rotation: turn,
    at(x, y, angle = 0) {
      const place = turn === 90 ? { x: right - y, y: bottom + x }
        : turn === 180 ? { x: right - x, y: top - y }
        : turn === 270 ? { x: left + y, y: top - x }
        : { x: left + x, y: bottom + y };
      return { ...place, rotate: { type: "degrees", angle: turn + angle } };
    },
    box: { left, bottom, right, top },
    matrix: turn === 90 ? [0, -1, 1, 0, -bottom, right]
      : turn === 180 ? [-1, 0, 0, -1, right, top]
      : turn === 270 ? [0, 1, -1, 0, top, -left]
      : [1, 0, 0, 1, -left, -bottom]
  };
}
