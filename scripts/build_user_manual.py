# -*- coding: utf-8 -*-
"""
WBS 工作台 - 用户使用说明书 生成器
基于 python-docx，采用经设计原则验证的排版参数：
  - 主色 #1F3864（深蓝），强调色 #4472C4
  - 正文 微软雅黑 10.5pt / 1.35 行距；CJK 两端对齐
  - 标题 1.25 模块比例：H1 18pt / H2 14pt / H3 12pt
  - 图片统一居中 + 图注（9pt 斜体灰）
"""
import os, sys
from docx import Document
from docx.shared import Pt, Cm, RGBColor, Inches, Emu
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_LINE_SPACING, WD_BREAK
from docx.enum.table import WD_TABLE_ALIGNMENT, WD_ALIGN_VERTICAL
from docx.enum.section import WD_SECTION
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
IMG = os.path.join(ROOT, "docs")
OUT = os.path.join(ROOT, "WBS工作台-用户使用说明书.docx")

NAVY   = RGBColor(0x1F, 0x38, 0x64)
BLUE   = RGBColor(0x44, 0x72, 0xC4)
GRAY   = RGBColor(0x40, 0x40, 0x40)
LGRAY  = RGBColor(0x66, 0x66, 0x66)
WHITE  = RGBColor(0xFF, 0xFF, 0xFF)
FONT   = "微软雅黑"
SHADE  = "EAF0FA"       # 表格标题行浅蓝底
SHADE2 = "F5F8FD"       # 斑马纹浅底
NAVYHEX= "1F3864"

doc = Document()

# ---------------- 基础样式 ----------------
def set_run(run, size=10.5, bold=False, color=GRAY, font=FONT, italic=False):
    run.font.name = font
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.italic = italic
    run.font.color.rgb = color
    rpr = run._element.get_or_add_rPr()
    rfonts = rpr.find(qn('w:rFonts'))
    if rfonts is None:
        rfonts = OxmlElement('w:rFonts'); rpr.append(rfonts)
    for slot in ('w:ascii','w:hAnsi','w:eastAsia','w:cs'):
        rfonts.set(qn(slot), font)
    return run

def style_normal(style):
    style.font.name = FONT
    style.font.size = Pt(10.5)
    style.font.color.rgb = GRAY
    rpr = style.element.get_or_add_rPr()
    rfonts = rpr.find(qn('w:rFonts'))
    if rfonts is None:
        rfonts = OxmlElement('w:rFonts'); rpr.append(rfonts)
    for slot in ('w:ascii','w:hAnsi','w:eastAsia','w:cs'):
        rfonts.set(qn(slot), FONT)
    pf = style.paragraph_format
    pf.line_spacing_rule = WD_LINE_SPACING.MULTIPLE
    pf.line_spacing = 1.35
    pf.space_after = Pt(6)
    pf.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY

normal = doc.styles['Normal']
style_normal(normal)

def setup_heading(name, size, color=NAVY, before=16, after=6, outline=None):
    st = doc.styles[name]
    st.font.name = FONT
    st.font.size = Pt(size)
    st.font.bold = True
    st.font.color.rgb = color
    rpr = st.element.get_or_add_rPr()
    rfonts = rpr.find(qn('w:rFonts'))
    if rfonts is None:
        rfonts = OxmlElement('w:rFonts'); rpr.append(rfonts)
    for slot in ('w:ascii','w:hAnsi','w:eastAsia','w:cs'):
        rfonts.set(qn(slot), FONT)
    pf = st.paragraph_format
    pf.space_before = Pt(before)
    pf.space_after = Pt(after)
    pf.keep_with_next = True
    pf.keep_together = True
    pf.line_spacing_rule = WD_LINE_SPACING.MULTIPLE
    pf.line_spacing = 1.15
    if outline is not None:
        ppr = st.element.get_or_add_pPr()
        ol = OxmlElement('w:outlineLvl'); ol.set(qn('w:val'), str(outline))
        ppr.append(ol)
    return st

setup_heading('Heading 1', 18, NAVY, 20, 8, 0)
setup_heading('Heading 2', 14, NAVY, 14, 6, 1)
setup_heading('Heading 3', 12, BLUE, 10, 4, 2)

# ---------------- 页面设置 ----------------
for sec in doc.sections:
    sec.page_width  = Cm(21.0)
    sec.page_height = Cm(29.7)
    sec.top_margin    = Cm(2.3)
    sec.bottom_margin = Cm(2.1)
    sec.left_margin   = Cm(2.5)
    sec.right_margin  = Cm(2.5)
    sec.header_distance = Cm(1.2)
    sec.footer_distance = Cm(1.2)

# ---------------- 辅助函数 ----------------
def add_para(text="", size=10.5, bold=False, color=GRAY, align=None,
             before=0, after=6, indent=True, line=1.35, italic=False):
    p = doc.add_paragraph()
    pf = p.paragraph_format
    pf.space_before = Pt(before); pf.space_after = Pt(after)
    pf.line_spacing_rule = WD_LINE_SPACING.MULTIPLE; pf.line_spacing = line
    if align is not None: p.alignment = align
    if indent and align is None:
        pf.first_line_indent = Pt(21)  # 2 字符
    if text:
        set_run(p.add_run(text), size, bold, color, italic=italic)
    return p

def add_rich(parts, align=None, indent=True, after=6, line=1.35):
    """parts: list of (text, bold, color) """
    p = doc.add_paragraph()
    pf = p.paragraph_format
    pf.space_after = Pt(after)
    pf.line_spacing_rule = WD_LINE_SPACING.MULTIPLE; pf.line_spacing = line
    if align is not None: p.alignment = align
    if indent and align is None: pf.first_line_indent = Pt(21)
    for text, bold, color in parts:
        set_run(p.add_run(text), 10.5, bold, color)
    return p

def h1(text):
    return doc.add_paragraph(text, style='Heading 1')

def h2(text):
    return doc.add_paragraph(text, style='Heading 2')

def h3(text):
    return doc.add_paragraph(text, style='Heading 3')

def bullet(text, bold_prefix=None):
    p = doc.add_paragraph(style='List Bullet')
    p.paragraph_format.space_after = Pt(3)
    p.paragraph_format.line_spacing = 1.3
    if bold_prefix:
        set_run(p.add_run(bold_prefix), 10.5, True, NAVY)
    set_run(p.add_run(text), 10.5, False, GRAY)
    return p

def shade_cell(cell, fill):
    tcPr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement('w:shd')
    shd.set(qn('w:val'), 'clear'); shd.set(qn('w:color'), 'auto')
    shd.set(qn('w:fill'), fill)
    tcPr.append(shd)

def set_cell_text(cell, text, size=9.5, bold=False, color=GRAY, align=None):
    cell.text = ''
    p = cell.paragraphs[0]
    p.paragraph_format.space_after = Pt(0)
    p.paragraph_format.space_before = Pt(0)
    p.paragraph_format.line_spacing = 1.2
    if align is not None: p.alignment = align
    set_run(p.add_run(text), size, bold, color)
    cell.vertical_alignment = WD_ALIGN_VERTICAL.CENTER

def add_table(headers, rows, widths=None, caption=None):
    if caption:
        cap = doc.add_paragraph()
        cap.paragraph_format.space_before = Pt(6)
        cap.paragraph_format.space_after = Pt(3)
        cap.paragraph_format.keep_with_next = True
        set_run(cap.add_run(caption), 10, True, NAVY)
    t = doc.add_table(rows=1, cols=len(headers))
    t.style = 'Table Grid'
    t.alignment = WD_TABLE_ALIGNMENT.CENTER
    t.autofit = False
    for i, hd in enumerate(headers):
        c = t.rows[0].cells[i]
        set_cell_text(c, hd, 9.5, True, WHITE, WD_ALIGN_PARAGRAPH.CENTER)
        shade_cell(c, NAVYHEX)
    for ri, row in enumerate(rows):
        cells = t.add_row().cells
        for i, val in enumerate(row):
            al = WD_ALIGN_PARAGRAPH.LEFT
            set_cell_text(cells[i], str(val), 9.5, False, GRAY, al)
            if ri % 2 == 1:
                shade_cell(cells[i], SHADE2)
    if widths:
        for row in t.rows:
            for i, w in enumerate(widths):
                row.cells[i].width = Cm(w)
    doc.add_paragraph().paragraph_format.space_after = Pt(2)
    return t

def add_image(name, caption, width_cm=15.5):
    path = os.path.join(IMG, name)
    if not os.path.exists(path):
        add_para(f"[图片缺失: {name}]", color=LGRAY, indent=False)
        return
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_before = Pt(4)
    p.paragraph_format.space_after = Pt(2)
    p.paragraph_format.keep_with_next = True
    run = p.add_run()
    run.add_picture(path, width=Cm(width_cm))
    cap = doc.add_paragraph()
    cap.alignment = WD_ALIGN_PARAGRAPH.CENTER
    cap.paragraph_format.space_after = Pt(10)
    set_run(cap.add_run(caption), 9, False, LGRAY, italic=True)

def add_tip(label, text):
    """带底色的提示框（单元格底色实现）"""
    t = doc.add_table(rows=1, cols=1)
    t.style = 'Table Grid'
    t.autofit = False
    c = t.rows[0].cells[0]
    shade_cell(c, SHADE)
    c.text = ''
    p = c.paragraphs[0]
    p.paragraph_format.space_after = Pt(0)
    p.paragraph_format.line_spacing = 1.3
    set_run(p.add_run(label + '  '), 10, True, BLUE)
    set_run(p.add_run(text), 10, False, GRAY)
    doc.add_paragraph().paragraph_format.space_after = Pt(2)

def add_field(paragraph, instr):
    run = paragraph.add_run()
    fld = OxmlElement('w:fldChar'); fld.set(qn('w:fldCharType'), 'begin')
    it = OxmlElement('w:instrText'); it.set(qn('xml:space'), 'preserve'); it.text = instr
    sep = OxmlElement('w:fldChar'); sep.set(qn('w:fldCharType'), 'separate')
    txt = OxmlElement('w:t'); txt.text = '请在 Word 中右键“更新域”显示页码/目录'
    end = OxmlElement('w:fldChar'); end.set(qn('w:fldCharType'), 'end')
    for e in (fld, it, sep, txt, end):
        run._r.append(e)
    return run

# ---------------- 页眉页脚 ----------------
for sec in doc.sections:
    hp = sec.header.paragraphs[0]
    hp.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    set_run(hp.add_run('WBS 工作台 · 用户使用说明书'), 8.5, False, LGRAY)
    fp = sec.footer.paragraphs[0]
    fp.alignment = WD_ALIGN_PARAGRAPH.CENTER
    set_run(fp.add_run('第 '), 9, False, LGRAY)
    add_field(fp, 'PAGE')
    set_run(fp.add_run(' 页 / 共 '), 9, False, LGRAY)
    add_field(fp, 'NUMPAGES')
    set_run(fp.add_run(' 页'), 9, False, LGRAY)

# ================= 封面 =================
for _ in range(3):
    doc.add_paragraph()
p = doc.add_paragraph(); p.alignment = WD_ALIGN_PARAGRAPH.CENTER
set_run(p.add_run('WBS 工作台'), 32, True, NAVY)
p = doc.add_paragraph(); p.alignment = WD_ALIGN_PARAGRAPH.CENTER
p.paragraph_format.space_after = Pt(10)
set_run(p.add_run('用户使用说明书'), 22, True, BLUE)
p = doc.add_paragraph(); p.alignment = WD_ALIGN_PARAGRAPH.CENTER
p.paragraph_format.space_after = Pt(40)
set_run(p.add_run('本地运行 · 浏览器访问 · Markdown 文件驱动的项目跟进工具'), 11, False, LGRAY)

# 装饰分隔线
pline = doc.add_paragraph(); pline.alignment = WD_ALIGN_PARAGRAPH.CENTER
set_run(pline.add_run('━━━━━━━━━━━━━━━━━━━━━━━━'), 10, False, BLUE)

for _ in range(2):
    doc.add_paragraph()
info = [
    ('适用版本', '迁移包内置版本（前端构建时间以“设置 → 常规”显示为准）'),
    ('运行环境', 'Windows 7 / 10 / 11（x64 或 x86）· 无需安装 Node.js · 无需数据库'),
    ('访问方式', '双击启动脚本后，浏览器打开 http://127.0.0.1:<端口>'),
    ('文档日期', '2026 年 12 月'),
]
t = doc.add_table(rows=0, cols=2); t.style = 'Table Grid'; t.alignment = WD_TABLE_ALIGNMENT.CENTER
t.autofit = False
for k, v in info:
    cells = t.add_row().cells
    set_cell_text(cells[0], k, 10, True, NAVY, WD_ALIGN_PARAGRAPH.CENTER)
    shade_cell(cells[0], SHADE)
    set_cell_text(cells[1], v, 9.5, False, GRAY)
    cells[0].width = Cm(3.5); cells[1].width = Cm(11.5)

doc.add_page_break()

# ================= 目录 =================
p = doc.add_paragraph()
p.alignment = WD_ALIGN_PARAGRAPH.CENTER
set_run(p.add_run('目  录'), 18, True, NAVY)
p = doc.add_paragraph()
add_field(p, 'TOC \\o "1-3" \\h \\z \\u')
add_para('（提示：用 Word 打开后，右键目录选择“更新域 → 更新整个目录”即可生成页码。）',
         size=9, color=LGRAY, indent=False, italic=True)
doc.add_page_break()

# ================= 第一章 认识它 =================
h1('第一章  认识 WBS 工作台')
add_para('WBS 工作台是一个装在你自己电脑上的项目跟进工具。它的特点可以概括成三句话：')
bullet('所有项目数据都是普通的 Markdown（.md）文件，看得见、改得动、带得走。', '数据是自己的。')
bullet('不需要数据库、不需要联网账号，双击一个脚本就能用。', '安装极简单。')
bullet('项目总览、看板、列表、甘特图、里程碑/风险/成本等页面一应俱全。', '功能够专业。')

h2('1.1  它适合谁、用来做什么')
add_para('它特别适合项目经理、实施负责人、运维负责人这类需要“把一堆事情拆成 WBS、盯进度、写进展、出汇报”的场景。'
         '你可以用它管理一个项目的启动、采购、联调、验收全过程，也可以把它当成一个轻量的任务看板。')

h2('1.2  一图看懂整体界面')
add_para('下面这张图是打开后的“今日关注”总览：顶部是全局统计卡片，中间是把各项目里标记了图钉的任务以贴纸形式汇集起来的看板，左侧是项目导航。')
add_image('manual/01-overview.png', '图 1-1  项目总览（今日关注）')

h2('1.3  三个核心概念')
add_table(
    ['概念', '一句话说明', '对应界面'],
    [
        ['项目', '一个 .md 文件就是一个项目，文件里写着项目信息和全部任务。', '左侧项目列表 / 项目总览'],
        ['任务', '以“- [ ]”写的一行，支持无限级子任务，形成 WBS 编号。', '看板 / 列表 / 甘特图'],
        ['页面', '简介、里程碑、风险、成本、相关方五张独立的 Markdown 页。', '顶部页面入口'],
    ],
    [2.5, 9.0, 4.0],
    caption='表 1-1  三个核心概念'
)
add_tip('小提示', '“唯一事实源”是 Markdown 文件：界面上的所有勾选、改字段、写进展，最终都会写回 .md 文件；你用记事本、VS Code、Obsidian 直接改文件，界面也会自动刷新。')

# ================= 第二章 快速开始 =================
h1('第二章  快速开始')
h2('2.1  第一次启动（Windows）')
add_para('迁移包里已经内置了 Node.js 运行环境和全部依赖，拿到目录后不用安装任何东西。解压后，在项目根目录会看到三个启动脚本，按需双击即可：')
add_table(
    ['脚本', '用途', '关掉窗口后'],
    [
        ['frontground_start.bat', '前台运行，能看到运行日志，适合临时用、排错用。', '服务随之停止'],
        ['background_start.bat', '后台运行，全程无窗口；右下角托盘会出现图标。', '服务继续运行'],
        ['background_stop.bat', '结束后台运行，并清理运行记录与托盘图标。', '—'],
    ],
    [5.0, 8.0, 2.5],
    caption='表 2-1  三个启动脚本'
)
add_para('服务就绪后会自动打开浏览器。默认只监听本机（127.0.0.1），端口默认是 5178；若被其他程序占用，脚本会自动改用一个空闲端口，并把实际地址记在 .wbs-runtime.json 里。')

h2('2.2  从源码运行（可选）')
add_para('如果你要改前端源码，需要本机装有 Node.js 20 或更高版本，然后执行：')
add_para('开发模式：npm install → npm run dev → 打开 http://127.0.0.1:5173', indent=False, color=NAVY)
add_para('生产模式：npm run build → npm start → 打开 http://127.0.0.1:5178', indent=False, color=NAVY)

h2('2.3  把工作台搬到另一台电脑')
add_para('整个过程就是“拷贝 + 双击”，不需要联网：')
bullet('解压整个目录，保持 runtime/、node_modules/、web/dist/ 与源码在同一层。')
bullet('双击 frontground_start.bat 或 background_start.bat；脚本会按系统架构自动选 32 位或 64 位内置运行时。')
bullet('包内已含运行依赖和前端构建产物，正常使用不需要 npm，也不需要联网。')
add_tip('注意', '“设置 → 常规 → 数据目录”默认指向仓库内的 data 目录；如果迁移后想接着用原来的项目文件，请把项目 .md 文件一起拷过去，并在设置里把数据目录指向它们所在的文件夹。')

h2('2.4  托盘图标（仅后台启动时出现）')
add_para('用 background_start.bat 启动时，桌面右下角通知区域会出现一个图标：鼠标悬停看服务状态和端口；左键双击打开工作台；右键菜单可以打开工作台、复制访问地址、退出服务。不想要托盘图标时，可设置环境变量 WBS_NO_TRAY=1 再启动。')

# ================= 第三章 项目总览 =================
h1('第三章  项目总览')
add_para('启动后首先进入的就是“项目总览”。这里有两个标签页：今日关注、历史快讯。顶部还有四个统计卡片，随手掌握全局。')

h2('3.1  顶部四个统计卡片')
add_table(
    ['卡片', '含义'],
    [
        ['项目', '当前数据目录里识别到的项目文件数量'],
        ['总任务', '所有项目任务总数，副标题显示已完成数量'],
        ['未完成', '尚未勾选完成的任务数，副标题显示整体完成率'],
        ['已超时', '截止日期已过且未完成的任务数，副标题显示今天到期数'],
    ],
    [3.5, 12.0],
    caption='表 3-1  统计卡片说明'
)

h2('3.2  今日关注：把重要的事钉在墙上')
add_para('在列表视图里，鼠标悬停某条任务，点一下编号后面的图钉，这条任务就会以“贴纸”形式出现在总览的今日关注看板里。它像一个实体看板墙：')
bullet('按项目分列展示，每列顶部是项目名；任务显示为带颜色的贴纸，含编号、标题、优先级、联系人、到期和最新进展。')
bullet('贴纸右上角的小桶图标可以改底色（预设颜色或自定义），“×”可把它从今日关注移除（不影响任务本身）。')
bullet('贴纸顶部的胶带是“着重标记”，点亮后贴纸会带醒目的描边和图形；样式可在设置里调整。')
bullet('列太多时，把鼠标移到看板左右边缘会出现滚动箭头；点击箭头可切换常速/快速滚动。')
add_image('manual/10-focus-board.png', '图 3-1  今日关注贴纸看板')
add_tip('小技巧', '“最新进展”里写了 ![[2.1]] 这样的标记时，会引用对应 WBS 任务；点贴纸会直接打开该任务的详情。')

h2('3.3  历史快讯：所有项目一屏看完')
add_para('切到“历史快讯”标签，是一个可排序、可调列宽的项目清单：每行显示项目名、标签、状态、进度条，以及未完成/P0/P1/P2/超时数量。')
add_image('manual/11-project-list.png', '图 3-2  项目清单视图')
bullet('点项目名 → 打开“项目信息”弹窗；点行内任意空白处 → 进入该项目。')
bullet('“标签”格可以直接输入或选择标签（多个用逗号/空格分隔），会写进项目文件。')
bullet('拖动表头分隔线可调整列宽，双击恢复默认；列宽比例会自动铺满面板。')

# ================= 第四章 项目与任务 =================
h1('第四章  项目与任务的基本操作')
h2('4.1  新建项目与文件夹')
bullet('左侧“项目列表”标题右侧的“＋”图标：分别是新建项目、新建文件夹。')
bullet('新建项目只需填名称、编号、状态；默认保存在设置里指定的项目目录。在某个文件夹旁点新建，则保存到该文件夹。')
bullet('新建文件夹支持多级路径，例如“客户项目/2027”。空文件夹会立刻出现在导航里。')
bullet('文件名不能重名；重名时会自动生成“名称-2.md”。')

h2('4.2  左侧导航能做的更多事')
add_image('docs/preview.png', '图 4-1  左侧项目导航 + 看板视图')
bullet('搜索框：按项目名、编号或路径快速筛选。')
bullet('拖动项目：在同层内调整顺序；拖到另一个文件夹上，则把项目移动过去。')
bullet('文件夹：可新建项目、重命名、删除（删除文件夹只会把里面的项目移回根目录，不删项目文件）、折叠/展开。')
bullet('底部两个按钮：打开“设置”、重新扫描项目。')

h2('4.3  修改项目信息')
add_para('项目标题右侧的铅笔图标用于修改名称、编号、状态；点击项目名称本身则打开“项目信息”弹窗，一页看完简介、里程碑、风险、成本、相关方等所有已填写内容。')
add_image('manual/14-project-detail.png', '图 4-2  项目信息弹窗（多板块合页展示）')
add_tip('说明', '改项目名不会重命名 .md 文件，以免破坏已有链接和项目 ID。')

h2('4.4  新建任务')
add_para('在项目页按快捷键 N，或点顶部“更多 → 新建任务”，打开新建窗口。名称必填，其余选填：')
add_image('manual/12-new-task.png', '图 4-3  新建任务窗口')
add_table(
    ['字段', '说明'],
    [
        ['任务名称', '必填，最多 300 字；输入后按回车即可快速创建。'],
        ['父任务', '不选则创建为根任务；选了就挂到对应任务下，形成子任务。'],
        ['联系人 / 优先级 / 重要性', '联系人可多个（顿号分隔）；优先级 P0/P1/P2；重要性可选高/中/低。'],
        ['开始日期 / 截止日期', '用于甘特图排期与到期提醒。'],
        ['所属版本', '关联版本任务后，截止日期自动跟随版本，不能手改。'],
        ['周期 / 确认人 / 创建日期', '辅助信息与筛选维度。'],
        ['标题类型 / 版本类型', '两种特殊任务类型，见第六章。'],
    ],
    [4.5, 11.0],
    caption='表 4-1  新建任务字段'
)
add_tip('小技巧', '在任务行上悬停时点“＋”，可以直接为它添加子任务；子任务默认继承父任务的优先级。')

h2('4.5  任务详情抽屉：改字段、写进展')
add_para('点击任意任务行，右侧滑出“任务详情”抽屉。顶部可切换完成状态、直接改标题；“任务属性”区可展开编辑所有字段，改完点“保存字段”。')
add_image('manual/05-task-detail.png', '图 4-4  任务详情抽屉')
add_para('下半部分是“最新进展”：')
bullet('写下今天做了什么，支持多行和 Markdown（加粗、代码、链接、列表、表格），可点“Markdown 预览”先看效果。')
bullet('填好记录人，点“追加进展”或按 Ctrl/⌘+Enter 提交，会自动带上时间戳写进文件。')
bullet('历史进展以时间线展示，每条都能“修改”（保留原记录时间）、悬停看完整内容。')
bullet('删除任务会把原文件备份到隐藏目录 .wbs-trash/，不会真的丢数据。')

# ================= 第五章 三种视图 =================
h1('第五章  三种任务视图')
add_para('顶部“看板 / 列表 / 甘特图”可以随时切换，筛选条件在三视图间共用、互相保持；WBS 编号始终按文件行序生成，不会因为切换视图而变号。')

h2('5.1  看板视图：按优先级分组')
add_para('看板按 P0 / P1 / P2（以及未设置）分组，组内按 WBS 序号排列，已完成的任务置灰加删除线。鼠标停在一条任务上，它的前置任务与所属版本任务会整行点亮，方便看依赖。')
add_image('docs/preview.png', '图 5-1  看板视图')

h2('5.2  列表视图：信息最全、可分组可拖动')
add_para('列表是信息密度最高的视图，也是“今日关注图钉”和“分组管理”的所在地。')
add_image('manual/03-list.png', '图 5-2  列表视图')
bullet('分组：按 Markdown 的“## 分组标题”分类展示，每组独立表格。分组头可以折叠、重命名、删除，也能新建分组或在分组内新建任务；标题右侧的“添加描述”可给分组写一句说明。')
bullet('拖动排序：把任务拖到另一行或分组头即可移动归类，整棵子树跟着走，序号自动重排并写回文件。')
bullet('列设置：点筛选条上的“列”，可勾选显示联系人、优先级、重要性、截止、周期、状态等列；“任务”列固定显示。')
bullet('悬浮提示：鼠标停在“最新进展”上会跟随指针显示完整内容；移动端可在详情里查看。')

h2('5.3  甘特图：排期与依赖一目了然')
add_para('甘特图用横条表示每个任务的起止日期，颜色区分“已完成 / 进行中 / 未开始 / 已超时”，版本任务用靛蓝色。')
add_image('manual/04-gantt.png', '图 5-3  甘特图视图')
add_table(
    ['工具', '作用'],
    [
        ['日 / 周 / 月', '切换时间刻度；越往左时间粒度越细。'],
        ['今天', '一键把视图定位到今天。'],
        ['依赖线', '显示/隐藏前置任务到后续任务的箭头连线。'],
        ['显示行 N/M', '勾选哪些任务行参与甘特图展示；隐藏会连同子树一起。'],
        ['拖动分隔条', '调整左侧任务栏宽度，双击恢复默认。'],
    ],
    [4.0, 11.5],
    caption='表 5-1  甘特图工具条'
)
add_para('小圆点表示只有截止日期的任务；横条内会显示天数、超时天数或完成百分比。任务详情里填了“进度百分比”后，横条会按比例填充。甘特图还能“另存为 Excel”。')

h2('5.4  筛选与搜索')
add_para('筛选条在第二行：搜索框支持全文检索（标题、字段、进展都能搜）；联系人、到期、状态、任务类型四类筛选都是“点开浮层多选”，默认全部勾选显示“全部”。')
add_table(
    ['筛选项', '可选项'],
    [
        ['联系人', '多选，命中任意一个即保留'],
        ['到期', '已超时 / 今天到期 / 3 天内 / 无截止'],
        ['状态', '未完成 / 已完成'],
        ['类型', '普通任务 / 标题类型 / 版本类型 / 版本子任务'],
    ],
    [3.5, 12.0],
    caption='表 5-2  筛选维度'
)

# ================= 第六章 项目页面与特殊任务 =================
h1('第六章  项目页面与特殊任务')
h2('6.1  五张独立页面')
add_para('顶部有五个页面入口：简介、里程碑、风险、成本、相关方。点开是一页可直接编辑的 Markdown 内容，支持表格、列表、链接、图片。')
add_image('manual/09-intro-page.png', '图 6-1  独立页面（简介页示例）')
bullet('点“编辑”进入编辑态，Ctrl/⌘+S 或点“保存”写回项目文件。')
bullet('空白页进入编辑时会预填一份表格示例（里程碑/风险/成本/相关方），直接在示例上改即可；一字未改就保存，这一页按空页面处理。')
bullet('五张页面的顺序可以在顶部按钮之间拖动调整，也可以在“项目信息”弹窗里拖动板块标题；顺序会写进项目文件，换电脑也不变。')

h2('6.2  里程碑里引用任务')
add_para('在里程碑页编辑时点“插入任务”，选择一个或多个任务，会把 ![[2.1]] 这样的引用插入到光标位置：单独成段时渲染成一张完整任务卡片，写进表格单元格时显示为“序号 标题 优先级”的一行文字。点卡片可直接跳到任务。')
add_tip('写法决定长相', '![[2.1]] 优先按 WBS 序号解析任务；找不到同名任务时才当图片文件名处理，因此和 ![[图.png]] 可以混用。')

h2('6.3  标题类型与版本类型任务')
add_table(
    ['类型', '用途', '特别之处'],
    [
        ['标题类型', '作为分组用的“小标题”行', '背景高亮显示；本身不展示最新进展'],
        ['版本类型', '代表一个版本/里程碑交付物', '可挂二级任务；用自己的截止日期作为交付日期'],
    ],
    [3.0, 5.5, 7.0],
    caption='表 6-1  两种特殊任务类型'
)
add_para('普通任务在详情里选“所属版本”后，任务名后会出现可点的“版本”标识，点它跳到版本任务。关联后，截止日期强制等于版本日期且不能手改；版本日期一改，所有关联任务同步更新。在版本任务下新建的子任务会自动归入该版本。')

# ================= 第七章 设置 =================
h1('第七章  个性化设置')
add_para('点左侧底部的齿轮图标打开“设置”，左侧有四个分区：常规、外观、状态、品牌。所有设置会保存到服务端配置文件，换浏览器打开也一致。')
add_image('manual/06-settings-general.png', '图 7-1  设置窗口（常规）')

h2('7.1  常规')
bullet('数据目录：项目 .md 文件所在文件夹，可用“选择”按钮挑目录，点“应用”后重新扫描。')
bullet('关于：显示数据源说明与前端界面构建时间，便于确认是否是最新版本。')

h2('7.2  外观')
add_para('外观分区是设置项最集中的地方，包含：')
add_table(
    ['分组', '可设置内容'],
    [
        ['主题', '页面风格（亮色/暗色）、字号（小/标准/大）、紧凑模式'],
        ['显示开关', '显示快捷设置栏、显示完成复选框、显示总览指标卡'],
        ['侧边栏', '停靠位置（左侧/右侧）'],
        ['今日关注', '贴纸宽度、着重图形、提示颜色、描边线型与粗细'],
        ['列表 · 最新进展', '展示内容（仅标签 / 标签+日期 / 完整内容）、展示位置（靠右 / 紧跟任务描述）'],
        ['任务标记颜色', '标题类型、创建日期、版本类型、P0/P1/P2、重要性高/中/低；一键恢复默认'],
    ],
    [4.0, 11.5],
    caption='表 7-1  外观设置项'
)
add_image('manual/07-settings-appearance.png', '图 7-2  外观设置')
add_tip('视觉一致性', '“任务标记颜色”里的设置会同时作用于看板、列表、甘特图和导出文档，改一处即可全局统一。')

h2('7.3  状态')
add_para('项目状态可自定义：增删改名称（最多 8 个字）、改颜色、选前置图标、调整顺序，最多 12 个。')
add_image('manual/08-settings-status.png', '图 7-3  状态设置')
add_tip('只读状态', '名称里含“归档”或“终止”的项目为只读：除项目信息外，任务、页面、分组、进展都不能改。')

h2('7.4  品牌')
add_para('可以设置侧边栏顶部品牌区的显示/隐藏、主名称、副名称、图标文字（1–2 个字符或 emoji）、图标颜色与圆角；上方有实时预览。后台启动时，托盘图标也取自这里的图标文字、颜色和圆角。')

# ================= 第八章 导出、快捷键、数据规范 =================
h1('第八章  导出、快捷键与数据规范')
h2('8.1  导出')
add_para('顶部“更多”菜单提供多种导出：')
add_table(
    ['菜单项', '产物说明'],
    [
        ['另存为 HTML / PDF（所见即所得）', '把当前看板或列表的完整样子导出成独立文件'],
        ['导出项目完整信息（HTML / PDF）', '包含简介、五张页面（按顺序）与任务清单全部字段'],
        ['另存为 Excel（甘特图）', '仅在甘特图视图出现，导出当前可见行与日期范围'],
    ],
    [7.0, 8.5],
    caption='表 8-1  导出方式'
)

h2('8.2  键盘快捷键')
add_table(
    ['按键', '作用'],
    [
        ['/', '聚焦任务搜索框'],
        ['N', '新建任务（在任务名输入框里按回车即创建）'],
        ['R', '返回项目总览'],
        ['Ctrl/⌘ + Enter', '在进展输入框里提交进展'],
        ['Ctrl/⌘ + S', '在页面编辑态保存页面'],
    ],
    [4.0, 11.5],
    caption='表 8-2  快捷键'
)

h2('8.3  Markdown 数据规范（进阶）')
add_para('一个项目对应一个 .md 文件。理解下面的写法，你就能用任何文本编辑器直接维护项目。')
add_para('文件结构示例：', indent=False, bold=True, color=NAVY)
code = (
    '---\n'
    'wbs: 1\n'
    'project: 支付中台重构\n'
    'code: PRJ-2026-001\n'
    'status: 稳定运营\n'
    '---\n'
    '\n'
    '<!-- description:start -->项目简介文字<!-- description:end -->\n'
    '\n'
    '# 支付中台重构\n'
    '\n'
    '## 联调与上线\n'
    '\n'
    '- [ ] 完成登录接口联调 [owner::张三] [priority::P1] [due::2026-11-20] <!-- id:t_7f3a01 -->\n'
    '  - 2026-11-16 17:40 [by::张三] 主流程联调通过，剩余异常分支\n'
)
p = doc.add_paragraph()
p.paragraph_format.left_indent = Cm(0.5)
p.paragraph_format.space_after = Pt(8)
shd = OxmlElement('w:shd'); shd.set(qn('w:val'),'clear'); shd.set(qn('w:fill'),'F2F2F2')
p._p.get_or_add_pPr().append(shd)
set_run(p.add_run(code), 8.5, False, GRAY, font='Consolas')

add_table(
    ['写法', '含义'],
    [
        ['前面空 2 格 = 一层', '缩进代表 WBS 层级，界面写回统一为 2 格'],
        ['- [ ] / - [x]', '未完成 / 已完成'],
        ['[owner::张三] 等', '行内字段：[key::value]，支持联系人、优先级、重要性、截止、周期、确认人等'],
        ['- 2026-11-16 17:40 [by::张三] …', '进展记录：比任务缩进更深、以日期开头的普通列表项'],
        ['<!-- id:t_xxx -->', '稳定 ID，手工任务首次在界面编辑时自动补上'],
        ['## 标题', '分组；之前的任务归入“未分组”'],
        ['<!-- page:xxx:start/end -->', '简介/里程碑/风险/成本/相关方的内容块'],
    ],
    [6.0, 9.5],
    caption='表 8-3  常用写法'
)
add_tip('兼容性', '解析器只改写被操作的那一行，其余行（包括你的备注、空行、引用、代码块）会逐字节保留。中文别名如“负责人/优先级/截止日期”都能识别。')

# ================= 第九章 FAQ =================
h1('第九章  常见问题与边界')
add_table(
    ['问题 / 场景', '怎么处理'],
    [
        ['双击脚本后浏览器没自动打开', '看 .wbs-runtime.json 里的实际端口，手动在浏览器打开那个地址。'],
        ['提示端口被占用（EADDRINUSE）', '脚本会自动改用后续空闲端口；若仍失败，先运行 background_stop.bat，必要时结束残留的 node 进程再启动。'],
        ['界面改了没生效', '确认看到的是最新界面（改过前端源码需重新构建），按 Ctrl+F5 硬刷新浏览器缓存。'],
        ['外部编辑器改了文件，界面没更新', '文件监听会在保存后自动刷新；也可点左下角“重新扫描项目”。'],
        ['任务怎么“标星”或置顶', '用列表里的图钉把它加到“今日关注”，再点贴纸胶带设着重标记。'],
        ['删除的项目/任务能找回吗', '删除任务会备份到数据目录下隐藏的 .wbs-trash/ 文件夹，可从中取回。'],
        ['能把工作台开放给局域网多人用吗', '默认无鉴权、只建议本机使用；如需开放，请自行增加访问控制。'],
        ['“周期”会自动重置任务吗', '不会。“周期”目前只是展示与筛选用的元数据。'],
    ],
    [6.5, 9.0],
    caption='表 9-1  常见问题'
)

h2('9.1  已知边界')
bullet('面向本地单用户，不做多人协同或内容级合并；外部编辑器与页面同时写同一文件时会冲突重试，极端情况以最后一次重试为准。')
bullet('单条进展上限 2000 字符；多行内容按“首行 + 缩进续行”存储。')
bullet('“重要性”是可选文本标识，界面建议高/中/低，留空不显示，也不影响优先级排序。')
bullet('修改项目名称不会重命名文件；空文件夹的删除请直接在文件系统中操作。')

# 结语
h1('结语')
add_para('这份说明书从“第一次双击启动”讲到“Markdown 数据规范”，覆盖了日常使用的大部分场景。WBS 工作台的设计初衷是让项目管理回归简单：数据是你自己的文件，界面只是帮你更舒服地读写它。')
add_para('如果在工作中发现某个操作不顺手，欢迎反馈；这个工具本身也在持续迭代。祝用得顺手。')

doc.save(OUT)
print('SAVED:', OUT)
print('paragraphs:', len(doc.paragraphs), 'tables:', len(doc.tables))
