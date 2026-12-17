# -*- coding: utf-8 -*-
"""用 Word 更新目录/页码域并保存回 docx，让打开即见正确目录"""
import os
import win32com.client as win32
import pythoncom

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOCX = os.path.join(ROOT, "WBS工作台-用户使用说明书.docx")
PDF  = os.path.join(ROOT, "WBS工作台-用户使用说明书.pdf")

pythoncom.CoInitialize()
w = None
try:
    w = win32.DispatchEx("Word.Application")
    w.Visible = False
    w.DisplayAlerts = 0
    d = w.Documents.Open(DOCX, ReadOnly=False)
    d.Repaginate()
    for toc in d.TablesOfContents:
        toc.Update()
    d.Fields.Update()
    d.Save()                      # 把更新后的域缓存写回 docx
    pages = d.ComputeStatistics(2)
    d.ExportAsFixedFormat(PDF, 17)
    d.Close(True)
    print("SAVED_AND_EXPORTED pages=", pages)
finally:
    if w is not None:
        w.Quit()
    pythoncom.CoUninitialize()
