#!/usr/bin/env python3
"""Split each A3 landscape, two-column sheet into two A4 portrait pages.

The script consumes a PDF plus one rendered preview image per PDF page.  The
previews are only used to find the whitespace between the two columns and the
ink bounds of each logical page.  The output PDF is rebuilt from the original
vector page, so text and illustrations are not rasterised or reflowed.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from pypdf import PageObject, PdfReader, PdfWriter, Transformation


class SplitError(Exception):
    """User-facing splitting error."""


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True, type=Path, help="Source A3 PDF")
    parser.add_argument("--output", required=True, type=Path, help="Output A4 PDF")
    parser.add_argument(
        "--previews",
        required=True,
        type=Path,
        help="Folder with one rendered PNG per source page, in page order",
    )
    parser.add_argument(
        "--title",
        default=None,
        help="Optional title stem written to the output PDF metadata",
    )
    parser.add_argument(
        "--margin-mm",
        type=float,
        default=5.0,
        help="Minimum horizontal/vertical margin for automatic scaling",
    )
    parser.add_argument(
        "--scale",
        type=float,
        default=None,
        help="Override automatic uniform scale (for example 0.92)",
    )
    return parser.parse_args()


def find_column_gap(ink: np.ndarray) -> tuple[int, int, np.ndarray]:
    """Return inclusive pixel range of the gap between the two columns.

    A Word column-rule line can sit inside that gap.  Columns that are tall and
    very thin are ignored for segmentation, but remain available for bounds.
    """
    height, width = ink.shape
    counts = ink.sum(axis=0).astype(np.int32)
    rule_cols = np.zeros(width, dtype=bool)

    tall = counts > height * 0.55
    i = 0
    max_rule_width = max(6, round(width * 0.008))
    while i < width:
        if not tall[i]:
            i += 1
            continue
        j = i
        while j + 1 < width and tall[j + 1]:
            j += 1
        if j - i + 1 <= max_rule_width:
            # Only rules sufficiently far from the trim edges are candidates.
            center = (i + j) / 2 / width
            if 0.20 < center < 0.80:
                rule_cols[i : j + 1] = True
        i = j + 1

    searchable = counts.copy()
    searchable[rule_cols] = 0
    empty = searchable == 0
    candidates: list[tuple[int, int]] = []
    i = 0
    while i < width:
        if not empty[i]:
            i += 1
            continue
        j = i
        while j + 1 < width and empty[j + 1]:
            j += 1
        center = (i + j) / 2 / width
        if 0.32 <= center <= 0.68 and j - i + 1 >= max(4, round(width * 0.003)):
            candidates.append((i, j))
        i = j + 1

    if not candidates:
        raise SplitError("未能在页面中间找到两栏之间的空白列；这不像是可自动拆分的双栏 A3 版面。")

    # The gutter between the two logical pages is the widest central gap.
    gap_start, gap_end = max(candidates, key=lambda pair: pair[1] - pair[0])

    # Both sides must contain real content rather than a stray rule or border.
    min_ink = max(50, int(ink.size * 0.0005))
    if ink[:, :gap_start].sum() < min_ink or ink[:, gap_end + 1 :].sum() < min_ink:
        raise SplitError("检测到的空白列两侧没有足够内容，无法确认两栏版面。")
    if gap_end - gap_start + 1 < max(4, round(width * 0.003)):
        raise SplitError("两栏之间没有足够宽的空白，无法安全拆分。")
    return gap_start, gap_end, rule_cols


def analyze_page(image_path: Path, page_width: float, page_height: float) -> dict:
    image = Image.open(image_path).convert("RGB")
    pixels = np.asarray(image)
    img_h, img_w = pixels.shape[:2]
    if img_w < 200 or img_h < 200:
        raise SplitError(f"版面预览图过小：{image_path.name}")

    # Nearly-white background is the paper.  A low threshold catches
    # anti-aliased edges and light illustrations without treating paper as ink.
    ink = pixels.min(axis=2) < 245
    gap_start, gap_end, rule_cols = find_column_gap(ink)

    sx = page_width / img_w
    sy = page_height / img_h
    regions = []
    for side, x0, x1 in (
        ("left", 0, gap_start),
        ("right", gap_end + 1, img_w),
    ):
        region = ink[:, x0:x1]
        ys, xs = np.nonzero(region)
        if not len(xs):
            raise SplitError(f"页面 {side} 一侧没有可识别的内容。")
        px_min = int(xs.min()) + x0
        px_max = int(xs.max()) + x0
        py_min = int(ys.min())
        py_max = int(ys.max())
        # Convert pixel boxes to PDF points (origin bottom-left, edges at pixel bounds).
        bbox = (
            px_min * sx,
            (px_max + 1) * sx,
            (img_h - (py_max + 1)) * sy,
            (img_h - py_min) * sy,
        )
        regions.append({"side": side, "bbox": bbox, "px_bbox": [px_min, px_max, py_min, py_max]})

    # Boundaries for erasing the other column.  The rule and any gap pixels
    # are excluded from the retained regions; a left page masks from gap_start
    # onward, while a right page masks everything before gap_end + 1.
    boundary_left = gap_start * sx
    boundary_right = (gap_end + 1) * sx
    return {
        "preview": image_path.name,
        "preview_size": [img_w, img_h],
        "gap_px": [gap_start, gap_end],
        "rule_cols": [int(v) for v in np.flatnonzero(rule_cols)[:20]],
        "boundary_left": boundary_left,
        "boundary_right": boundary_right,
        "regions": regions,
    }


def add_white_mask(page: PageObject, x0: float, x1: float, height: float) -> None:
    """Paint an opaque white mask over a horizontal range of a page."""
    contents = page.raw_get("/Contents")
    if hasattr(contents, "get_object"):
        contents = contents.get_object()
    payload = (
        f"\nq\n1 1 1 rg\n{x0:.4f} 0 {x1 - x0:.4f} {height:.4f} re\nf\nQ\n"
    ).encode("ascii")
    contents.set_data(contents.get_data() + payload)


def main() -> int:
    args = parse_args()
    source = args.input.resolve()
    output = args.output.resolve()
    previews_dir = args.previews.resolve()

    try:
        if not source.is_file():
            raise SplitError(f"找不到输入的 PDF：{source}")
        reader = PdfReader(str(source))
        if len(reader.pages) == 0:
            raise SplitError("输入 PDF 没有页面。")
        if args.scale is not None and not (0.5 <= args.scale <= 1.5):
            raise SplitError("--scale 须在 0.5 到 1.5 之间。")
        if not (0 <= args.margin_mm <= 30):
            raise SplitError("边距须在 0 到 30 毫米之间。")

        preview_paths = sorted(
            p for p in previews_dir.glob("*.png") if p.is_file()
        )
        if len(preview_paths) != len(reader.pages):
            raise SplitError(
                f"预览图数量（{len(preview_paths)}）与 PDF 页数（{len(reader.pages)}）不一致，无法可靠分析版面。"
            )

        page_layouts: list[dict] = []
        for sheet_index, (page, preview) in enumerate(zip(reader.pages, preview_paths), 1):
            width = float(page.mediabox.width)
            height = float(page.mediabox.height)
            ratio = width / height
            if ratio < 1.25:
                raise SplitError(
                    f"第 {sheet_index} 页为 {width / 72 * 25.4:.1f} × {height / 72 * 25.4:.1f} 毫米，不是 A3 横向页面。"
                )
            if not (0.38 <= width / 2 / height <= 0.86):
                raise SplitError(f"第 {sheet_index} 页的宽高比不像 A3 横向双栏试卷。")
            info = analyze_page(preview, width, height)
            info.update({"sheet": sheet_index, "page_width": width, "page_height": height})
            page_layouts.append(info)

        all_regions = [r for page in page_layouts for r in page["regions"]]
        max_width = max(r["bbox"][1] - r["bbox"][0] for r in all_regions)
        max_height = max(r["bbox"][3] - r["bbox"][2] for r in all_regions)
        margin = args.margin_mm * 72 / 25.4
        a4_width = page_layouts[0]["page_width"] / 2
        a4_height = page_layouts[0]["page_height"]
        fit_scale = min(
            1.0,
            (a4_width - 2 * margin) / max_width,
            (a4_height - 2 * margin) / max_height,
        )
        if fit_scale <= 0:
            raise SplitError("页边距过大，没有足够的空间放置内容。")
        scale = float(args.scale) if args.scale is not None else fit_scale

        # Validate that every logical page fits, including when a caller forces a scale.
        for region in all_regions:
            xmin, xmax, ymin, ymax = region["bbox"]
            if scale * (xmax - xmin) > a4_width + 1e-6 or scale * (ymax - ymin) > a4_height + 1e-6:
                raise SplitError(
                    "指定的缩放比例过大：有内容无法完整放入 A4，请减小 scale 或让工具自动计算。"
                )

        writer = PdfWriter()
        produced = []
        for layout in page_layouts:
            source_page = reader.pages[layout["sheet"] - 1]
            width = layout["page_width"]
            height = layout["page_height"]
            for region in layout["regions"]:
                xmin, xmax, ymin, ymax = region["bbox"]
                tx = (a4_width - scale * (xmin + xmax)) / 2
                ty = (a4_height - scale * (ymin + ymax)) / 2
                target = PageObject.create_blank_page(width=a4_width, height=a4_height)
                target.merge_transformed_page(
                    source_page, Transformation().scale(scale).translate(tx, ty)
                )
                target.pop("/Annots", None)

                boundary = (
                    layout["boundary_left"]
                    if region["side"] == "left"
                    else layout["boundary_right"]
                )
                clipped_x = scale * boundary + tx
                # Keep a few extra points between the content bounds and the
                # mask.  The gap is blank so this removes only whitespace/rule.
                if region["side"] == "left":
                    mask_start = min(a4_width, clipped_x)
                    if mask_start < a4_width:
                        add_white_mask(target, mask_start, a4_width, a4_height)
                else:
                    mask_end = max(0.0, clipped_x)
                    if mask_end > 0:
                        add_white_mask(target, 0, mask_end, a4_height)

                writer.add_page(target)
                mapped = [
                    scale * xmin + tx,
                    scale * xmax + tx,
                    scale * ymin + ty,
                    scale * ymax + ty,
                ]
                produced.append(
                    {
                        "sheet": layout["sheet"],
                        "column": region["side"],
                        "bboxPt": [round(v, 2) for v in mapped],
                        "marginsMm": {
                            "left": round(mapped[0] / 72 * 25.4, 1),
                            "right": round((a4_width - mapped[1]) / 72 * 25.4, 1),
                            "top": round((a4_height - mapped[3]) / 72 * 25.4, 1),
                            "bottom": round(mapped[2] / 72 * 25.4, 1),
                        },
                    }
                )

        title_stem = args.title.strip() if args.title and args.title.strip() else output.stem
        writer.add_metadata({"/Title": f"{title_stem}（A4竖版拆分打印）"})
        output.parent.mkdir(parents=True, exist_ok=True)
        with output.open("wb") as stream:
            writer.write(stream)

        result = {
            "ok": True,
            "output": str(output),
            "sourceSheets": len(reader.pages),
            "outputPages": len(produced),
            "scale": round(scale, 4),
            "scaleAuto": args.scale is None,
            "marginMm": args.margin_mm,
            "pageWidthMm": round(a4_width / 72 * 25.4, 1),
            "pageHeightMm": round(a4_height / 72 * 25.4, 1),
            "pages": produced,
        }
        print(json.dumps(result, ensure_ascii=False))
        return 0
    except SplitError as error:
        print(f"A3 拆 A4 失败：{error}", file=sys.stderr)
        return 2
    except Exception as error:  # keep CLI failures readable to the host plugin
        print(f"A3 拆 A4 失败：{type(error).__name__}: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
