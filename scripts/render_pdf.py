# -*- coding: utf-8 -*-
"""把 PDF 逐页渲染为 PNG 供视觉核对"""
import os
import pymupdf as fitz

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PDF = os.path.join(ROOT, "WBS工作台-用户使用说明书.pdf")
OUTDIR = os.path.join(ROOT, "docs", "manual", "preview")
os.makedirs(OUTDIR, exist_ok=True)

doc = fitz.open(PDF)
print("PAGES=", doc.page_count)
for i, page in enumerate(doc):
    pix = page.get_pixmap(matrix=fitz.Matrix(1.4, 1.4), alpha=False)
    p = os.path.join(OUTDIR, f"page-{i+1:02d}.png")
    pix.save(p)
print("Rendered", doc.page_count, "pages to", OUTDIR)
