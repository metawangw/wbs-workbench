# -*- coding: utf-8 -*-
"""校验生成的 docx 结构完整性"""
import os, zipfile
from xml.etree import ElementTree as ET
from docx import Document

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOCX = os.path.join(ROOT, "WBS工作台-用户使用说明书.docx")
W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'

print("FILE:", DOCX, os.path.getsize(DOCX), "bytes")
# 1) 所有 XML 可解析
with zipfile.ZipFile(DOCX) as z:
    bad = []
    for n in z.namelist():
        if n.endswith('.xml') or n.endswith('.rels'):
            try:
                ET.fromstring(z.read(n))
            except Exception as e:
                bad.append((n, str(e)))
    print("XML parse errors:", bad if bad else "NONE")
    media = [n for n in z.namelist() if n.startswith('word/media/')]
    print("Embedded images:", len(media))

doc = Document(DOCX)
print("Paragraphs:", len(doc.paragraphs), "Tables:", len(doc.tables))

# 2) 标题大纲级别
for name in ['Heading 1','Heading 2','Heading 3']:
    st = doc.styles[name]
    ppr = st.element.find(W+'pPr')
    ol = ppr.find(W+'outlineLvl') if ppr is not None else None
    print(f"{name} outlineLvl:", ol.get(W+'val') if ol is not None else "MISSING")

# 3) 统计标题数
h1 = sum(1 for p in doc.paragraphs if p.style.name=='Heading 1')
h2 = sum(1 for p in doc.paragraphs if p.style.name=='Heading 2')
h3 = sum(1 for p in doc.paragraphs if p.style.name=='Heading 3')
print(f"Headings used: H1={h1} H2={h2} H3={h3}")

# 4) 正文是否有字体污染（非预期字体）
fonts = set()
for run in doc.paragraphs:
    for r in run.runs:
        rf = r._element.find(W+'rPr')
        if rf is not None:
            f = rf.find(W+'rFonts')
            if f is not None:
                for slot in ('ascii','hAnsi','eastAsia'):
                    v = f.get(W+slot)
                    if v: fonts.add(v)
print("Run fonts used:", sorted(fonts))

# 5) 图片引用
from docx.oxml.ns import qn
blips = doc.element.body.findall('.//'+qn('a:blip'))
print("Inline picture refs:", len(blips))

# 6) 页眉页脚域
hdr = doc.sections[0].header.paragraphs[0].text
ftr_xml = doc.sections[0].footer.paragraphs[0]._p.xml
print("Header text:", hdr)
print("Footer has PAGE field:", 'PAGE' in ftr_xml, "NUMPAGES:", 'NUMPAGES' in ftr_xml)
print("TOC field:", 'TOC' in doc.element.body.xml)
print("VALIDATION DONE")
