"""Rasterised display sheets (T141, D233, D242): a heavy vector composite as a one-page image PDF.

PDFKit draws every path of a vector page on each zoom step, so a composite of two million paths
(the Level 03 sheet) loads slowly and lags while panning, where the 155,000-path 06M composite
passed TP-6. A display sheet whose page draws more than `RASTER_MIN_OBJECTS` page objects is
therefore stored, as the blob the iPad opens, as a PDF whose page is the same sheet rendered at
`RASTER_DPI` in JPEG tiles: the same MediaBox (the original's CropBox), CropBox and /Rotate, so
sheet coordinates, pins, ink and the grid are untouched and the viewer stays PDFKit. The vector
original stays on the server (`features.raster.vector_blob`) for the text pass, `retag` and the
floor PDF's crops — `vector_blob()` is how the server finds it.

Tiles rather than one image: PDFKit renders the page tile by tile at each zoom level, and an image
XObject outside a tile's clip is skipped, so panning at high zoom decodes only the few tiles in
view. Each tile carries one extra pixel row and column of its neighbour, so no hairline seam shows
where two tiles meet at a fractional device position.

A composite is many source sheets placed on one page, each in its own `q … Q` group of the page's
content (the Level 01 composite of IAH: 55 placed sheets, 5.84 million page objects). pdfium keeps
every object of a page it has loaded, about 300 bytes each, so that page whole is 1.8 GB before a
pixel is drawn. `PageParts` therefore reads the page **one group at a time** (T230): the same PDF
with one extra page per group (same boxes, same resources), counted, measured and rendered in
their order onto the same band, so what is in memory is one source sheet, never the composite. A
page that draws anything outside a top-level group is read whole, as before.

Pure functions over PDF bytes (pypdfium2 renders, Pillow encodes, the PDF is written by hand);
memory stays at one band of `BAND_PX` rows, the part being drawn and the encoded tiles.
"""

from __future__ import annotations

import io
import math
import re
from dataclasses import dataclass
from typing import Any

import pypdfium2 as pdfium
import pypdfium2.raw as pdfium_c
from pypdf import PdfReader, PdfWriter
from pypdf.generic import DecodedStreamObject, NameObject

RASTER_MIN_OBJECTS = 400_000
"""Page objects (paths, text runs, images, shadings, in form XObjects too) above which a display
sheet is rasterised: 2.5 × the 06M composite (155,627 paths, smooth on the iPad in TP-6). The
Level 03 composite draws 1,999,744 and Level 02 1,375,078."""

RASTER_DPI = 200.0
"""Pixels per inch of the sheet: the 5.5 pt device labels are ~15 px tall."""

RASTER_MAX_PIXELS = 250_000_000
"""A larger sheet is rendered at the dpi that fits this many pixels (Level 02, 120 × 82 in, at
~159 dpi): ~1 GB decoded on the iPad if PDFKit holds every tile at once."""

TILE_PX = 512
BAND_PX = 2048
"""Rows rendered at once; a band of the Level 03 sheet at 200 dpi is ~90 MB."""

JPEG_QUALITY = 75

MAX_PARTS = 256
"""A page of more top-level groups than this is read in this many runs of consecutive groups."""

PART_MARGIN_PT = 8.0
"""A part is drawn on every band within this distance of its objects' bounds (stroke widths)."""


@dataclass
class Raster:
    pdf: bytes
    dpi: float
    width_px: int
    height_px: int
    tiles: int


_TOKEN = re.compile(
    rb"\s+|%[^\r\n]*"  # white space, a comment
    rb"|\((?:\\.|[^\\()]|\((?:\\.|[^\\()])*\))*\)"  # a string, one level of nested parentheses
    rb"|<<|>>|<[0-9A-Fa-f\s]*>|\[|\]"
    rb"|/[^\s/<>\[\]()%]*|[^\s/<>\[\]()%]+",
    re.S,
)


def content_groups(raw: bytes) -> list[tuple[int, int]] | None:
    """The byte ranges of a content stream's top-level `q … Q` groups, when the stream is nothing
    else: each then starts from the default graphics state and can be drawn by itself. None when
    anything stands outside a group (a colour or a clip set there would carry into what
    follows), when the groups do not balance, or on an inline image (its bytes are not tokens)."""
    out: list[tuple[int, int]] = []
    depth, start = 0, 0
    for m in _TOKEN.finditer(raw):
        t = m.group()
        if t[:1].isspace() or t[:1] == b"%":
            continue
        if t == b"q":
            if depth == 0:
                start = m.start()
            depth += 1
        elif t == b"Q":
            depth -= 1
            if depth < 0:
                return None
            if depth == 0:
                out.append((start, m.end()))
        elif depth == 0 or t == b"BI":
            return None
    return out if depth == 0 else None


def split_page(data: bytes, page_index: int = 0) -> tuple[bytes, list[int]] | None:
    """The PDF with the page's top-level groups as pages of their own, appended after its pages
    (each the same page with one run of groups as its content), and their indices in drawing
    order. None when the page does not split (`content_groups`) or is a single group."""
    reader = PdfReader(io.BytesIO(data))
    page = reader.pages[page_index]
    contents = page.get("/Contents")
    if contents is None:
        return None
    contents = contents.get_object()
    streams = contents if isinstance(contents, list) else [contents]
    raw = b"\n".join(s.get_object().get_data() for s in streams)
    groups = content_groups(raw)
    if groups is None or len(groups) < 2:
        return None
    per = math.ceil(len(groups) / MAX_PARTS)
    runs = [groups[i : i + per] for i in range(0, len(groups), per)]
    writer = PdfWriter(clone_from=reader)
    first = len(writer.pages)
    for run in runs:
        part = writer.add_page(page)  # a new page each time; its resources are cloned once
        stream = DecodedStreamObject()
        stream.set_data(raw[run[0][0] : run[-1][1]])
        part[NameObject("/Contents")] = writer._add_object(stream)  # noqa: SLF001
        if "/Annots" in part:
            del part["/Annots"]
    buf = io.BytesIO()
    writer.write(buf)
    return buf.getvalue(), list(range(first, first + len(runs)))


class PageParts:
    """One page as pdfium is given it: part by part where it splits (`split_page`), else whole.
    `measure()` counts the page objects and notes where each part draws; `rasterise` then loads a
    part only for the bands it reaches."""

    def __init__(self, data: bytes, page_index: int = 0):
        try:
            split = split_page(data, page_index)
        except Exception:  # noqa: BLE001 - a page pypdf cannot take apart is read whole
            split = None
        self.data, self.pages = split if split else (data, [page_index])
        self.split = split is not None
        self.objects: int | None = None
        self.spans: list[tuple[float, float] | None] = [None] * len(self.pages)
        """Per part, the lowest and highest y (PDF user space) of its objects; None = unknown."""

    def measure(self) -> int:
        """Every page object PDFKit would draw on the page, form XObjects' contents included."""
        if self.objects is None:
            doc = pdfium.PdfDocument(self.data)
            try:
                total = 0
                for k, index in enumerate(self.pages):
                    page = doc[index]
                    lo, hi, n = math.inf, -math.inf, 0
                    for obj in page.get_objects(max_depth=32):
                        n += 1
                        if obj.level == 0:
                            _, bottom, _, top = obj.get_bounds()
                            lo, hi = min(lo, bottom), max(hi, top)
                    page.close()
                    total += n
                    if self.split:  # a part that draws nothing is never loaded again
                        self.spans[k] = (lo, hi)
                self.objects = total
            finally:
                doc.close()
        return self.objects

    def reaching(self, y_low: float, y_high: float) -> list[int]:
        """The parts (page indices, drawing order) that may draw between two heights of the page."""
        out = []
        for index, span in zip(self.pages, self.spans, strict=True):
            if span is None or (
                span[0] - PART_MARGIN_PT <= y_high and span[1] + PART_MARGIN_PT >= y_low
            ):
                out.append(index)
        return out


def page_objects(data: bytes, page_index: int = 0) -> int:
    """Every page object PDFKit would draw on the page, form XObjects' contents included."""
    return PageParts(data, page_index).measure()


def vector_blob(blob: str | None, features: dict[str, Any] | None) -> str | None:
    """The sheet's vector PDF: the original kept beside a rasterised display sheet, else the
    sheet's own blob."""
    raster = (features or {}).get("raster") or {}
    return raster.get("vector_blob") or blob


def _num(v: float) -> str:
    return f"{v:.4f}".rstrip("0").rstrip(".")


def _boxes(data: bytes, page_index: int) -> tuple[list[float], int]:
    """The page's CropBox (as written in the file) and its /Rotate."""
    page = PdfReader(io.BytesIO(data)).pages[page_index]
    box = [float(v) for v in page.cropbox]
    return [min(box[0], box[2]), min(box[1], box[3]), max(box[0], box[2]), max(box[1], box[3])], (
        int(page.rotation) % 360
    )


def rasterise(
    data: bytes,
    page_index: int = 0,
    *,
    dpi: float = RASTER_DPI,
    max_pixels: int = RASTER_MAX_PIXELS,
    tile: int = TILE_PX,
    quality: int = JPEG_QUALITY,
    parts: PageParts | None = None,
) -> Raster:
    """The page rendered as a one-page PDF of JPEG tiles with the same CropBox and /Rotate.
    `parts` is the page already taken apart and measured (`PageParts`), else it is made here."""
    (x0, y0, x1, y1), rotate = _boxes(data, page_index)
    wpt, hpt = x1 - x0, y1 - y0
    dpi = min(dpi, math.sqrt(max_pixels / (wpt * hpt / 72 / 72)))
    width, height = max(1, round(wpt * dpi / 72)), max(1, round(hpt * dpi / 72))
    sx, sy = width / wpt, height / hpt  # px per pt, after rounding to whole pixels

    parts = parts or PageParts(data, page_index)
    if parts.split:
        parts.measure()  # where each part draws, so a band loads only the parts that reach it
    doc = pdfium.PdfDocument(parts.data)
    tiles: list[tuple[int, int, int, int, bytes]] = []  # col px, row px, w, h, jpeg
    try:
        whole = None
        if not parts.split:
            whole = doc[parts.pages[0]]
            whole.set_rotation(0)  # render the CropBox upright; the new page keeps the /Rotate
        band = max(tile, BAND_PX - BAND_PX % tile)
        for top in range(0, height, band):
            rows = min(band + 1, height - top)
            bitmap = pdfium.PdfBitmap.new_native(width, rows, pdfium_c.FPDFBitmap_BGR)
            bitmap.fill_rect((255, 255, 255, 255), 0, 0, width, rows)
            if whole is not None:
                pdfium_c.FPDF_RenderPageBitmap(bitmap, whole, 0, -top, width, height, 0, 0)
            else:  # one part at a time, in drawing order, onto the same band
                for index in parts.reaching(y1 - (top + rows) / sy, y1 - top / sy):
                    page = doc[index]
                    page.set_rotation(0)
                    pdfium_c.FPDF_RenderPageBitmap(bitmap, page, 0, -top, width, height, 0, 0)
                    page.close()
            image = bitmap.to_pil()
            for r in range(0, min(band, height - top), tile):
                for c in range(0, width, tile):
                    w, h = min(tile + 1, width - c), min(tile + 1, rows - r)
                    buf = io.BytesIO()
                    image.crop((c, r, c + w, r + h)).save(buf, "JPEG", quality=quality)
                    tiles.append((c, top + r, w, h, buf.getvalue()))
            del image, bitmap
    finally:
        doc.close()

    content = "".join(
        f"q {_num(w / sx)} 0 0 {_num(h / sy)} {_num(x0 + c / sx)} {_num(y1 - (r + h) / sy)} cm "
        f"/T{i} Do Q\n"
        for i, (c, r, w, h, _) in enumerate(tiles)
    ).encode()
    pdf = _write_pdf((x0, y0, x1, y1), rotate, content, tiles)
    return Raster(pdf, dpi, width, height, len(tiles))


def render_parts(data: bytes, scale: float, page_index: int = 0) -> Any:
    """The page as pdfium's `page.render(scale=…)` draws it (a PIL image, /Rotate applied), one
    part at a time: for a reader that needs the vector page of a heavy composite as a picture
    (the floor PDF's plan snapshot) without holding all of it."""
    parts = PageParts(data, page_index)
    doc = pdfium.PdfDocument(parts.data)
    try:
        first = doc[parts.pages[0]]
        wpt, hpt = first.get_size()
        first.close()
        width, height = math.ceil(wpt * scale), math.ceil(hpt * scale)
        bitmap = pdfium.PdfBitmap.new_native(width, height, pdfium_c.FPDFBitmap_BGR)
        bitmap.fill_rect((255, 255, 255, 255), 0, 0, width, height)
        for index in parts.pages:
            page = doc[index]
            pdfium_c.FPDF_RenderPageBitmap(
                bitmap, page, 0, 0, width, height, 0, pdfium_c.FPDF_ANNOT
            )
            page.close()
        return bitmap.to_pil().copy()  # its own pixels: the bitmap goes with this call
    finally:
        doc.close()


def _write_pdf(
    box: tuple[float, float, float, float],
    rotate: int,
    content: bytes,
    tiles: list[tuple[int, int, int, int, bytes]],
) -> bytes:
    """Catalog 1, Pages 2, Page 3, contents 4, tile i = object 5 + i."""
    out = io.BytesIO()
    out.write(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets: list[int] = []

    def obj(body: bytes, stream: bytes | None = None) -> None:
        offsets.append(out.tell())
        out.write(f"{len(offsets)} 0 obj\n".encode() + body)
        if stream is not None:
            out.write(b"\nstream\n" + stream + b"\nendstream")
        out.write(b"\nendobj\n")

    media = " ".join(_num(v) for v in box)
    xobjects = " ".join(f"/T{i} {5 + i} 0 R" for i in range(len(tiles)))
    obj(b"<< /Type /Catalog /Pages 2 0 R >>")
    obj(b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
    obj(
        f"<< /Type /Page /Parent 2 0 R /MediaBox [{media}] /CropBox [{media}] /Rotate {rotate} "
        f"/Resources << /XObject << {xobjects} >> >> /Contents 4 0 R >>".encode()
    )
    obj(f"<< /Length {len(content)} >>".encode(), content)
    for _, _, w, h, jpeg in tiles:
        obj(
            f"<< /Type /XObject /Subtype /Image /Width {w} /Height {h} /ColorSpace /DeviceRGB "
            f"/BitsPerComponent 8 /Filter /DCTDecode /Length {len(jpeg)} >>".encode(),
            jpeg,
        )
    xref = out.tell()
    out.write(f"xref\n0 {len(offsets) + 1}\n0000000000 65535 f \n".encode())
    out.write("".join(f"{o:010d} 00000 n \n" for o in offsets).encode())
    out.write(f"trailer\n<< /Size {len(offsets) + 1} /Root 1 0 R >>\n".encode())
    out.write(f"startxref\n{xref}\n%%EOF\n".encode())
    return out.getvalue()
