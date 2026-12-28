// 맥에 들어 있는 PDFKit으로 PDF 한 쪽을 통째로 그리고, 근거 문장이 있는 자리를 찾는다.
// 부르는 법: osascript -l JavaScript pdf-pages.jxa.js <pdf 경로> <[{page, quote}] JSON>
ObjC.import("PDFKit");
ObjC.import("AppKit");

const CROP_BOX = 1;
const JPEG = 3;
const WIDTH = 1400;

function run([path, jobsJson]) {
  const doc = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(path));
  return JSON.stringify(JSON.parse(jobsJson).map(({ page, quote }) => {
    const pdfPage = doc.pageAtIndex(page - 1);
    return { image: draw(pdfPage), boxes: find(pdfPage, quote) };
  }));
}

function draw(page) {
  const { size } = page.boundsForBox(CROP_BOX);
  const turned = Number(page.rotation) % 180 !== 0;
  const [w, h] = turned ? [size.height, size.width] : [size.width, size.height];
  // 화면 배율과 상관없이 늘 같은 픽셀 크기로 그린다.
  const pixels = [WIDTH, Math.round(WIDTH * h / w)];
  const rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(
    null, pixels[0], pixels[1], 8, 4, true, false, $.NSCalibratedRGBColorSpace, 0, 0);
  const area = $.NSMakeRect(0, 0, pixels[0], pixels[1]);
  const image = page.thumbnailOfSizeForBox($.NSMakeSize(pixels[0], pixels[1]), CROP_BOX);
  $.NSGraphicsContext.saveGraphicsState;
  $.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep));
  $.NSColor.whiteColor.set;
  $.NSRectFill(area);
  image.drawInRect(area);
  $.NSGraphicsContext.restoreGraphicsState;
  const options = $.NSDictionary.dictionaryWithObjectForKey($(0.8), $.NSImageCompressionFactor);
  return rep.representationUsingTypeProperties(JPEG, options).base64EncodedStringWithOptions(0).js;
}

// 줄마다 상자 하나. 좌표는 왼쪽 위가 0, 오른쪽 아래가 1이다. 못 찾으면 빈 배열.
function find(page, quote) {
  if (Number(page.rotation) % 360 !== 0) return [];
  const text = page.string.js ?? "";
  let letters = "";
  const at = [];
  for (let i = 0; i < text.length; i += 1) {
    const kept = lettersOnly(text[i]);
    for (const letter of kept) { letters += letter; at.push(i); }
  }
  const wanted = lettersOnly(quote);
  const from = letters.indexOf(wanted);
  if (!wanted || from < 0) return [];
  const start = at[from];
  const end = at[from + wanted.length - 1] + 1;

  const frame = page.boundsForBox(CROP_BOX);
  const lines = page.selectionForRange($.NSMakeRange(start, end - start)).selectionsByLine;
  const boxes = [];
  for (let i = 0; i < Number(lines.count); i += 1) {
    const { origin, size } = lines.objectAtIndex(i).boundsForPage(page);
    if (size.width < 1 || size.height < 1) continue;
    boxes.push({
      x: (origin.x - frame.origin.x) / frame.size.width,
      y: 1 - (origin.y - frame.origin.y + size.height) / frame.size.height,
      w: size.width / frame.size.width,
      h: size.height / frame.size.height
    });
  }
  return boxes;
}

function lettersOnly(text) {
  return text.normalize("NFKC").replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
}
