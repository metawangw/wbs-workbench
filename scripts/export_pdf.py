# -*- coding: utf-8 -*-
import os, sys, time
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
    d = w.Documents.Open(DOCX, ReadOnly=True)
    # 更新目录域
    try:
        for toc in d.TablesOfContents:
            toc.Update()
    except Exception:
        pass
    d.Fields.Update()
    pages = d.ComputeStatistics(2)  # wdStatisticPages
    d.Repaginate()
    pages = d.ComputeStatistics(2)
    # 17 = wdExportFormatPDF
    d.ExportAsFixedFormat(PDF, 17)
    d.Close(False)
    print("PAGES=", pages)
    print("PDF_EXISTS=", os.path.exists(PDF), os.path.getsize(PDF) if os.path.exists(PDF) else 0)
finally:
    if w is not None:
        w.Quit()
    pythoncom.CoUninitialize()
