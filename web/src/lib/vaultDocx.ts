/**
 * 安全堡垒资料另存为 Word（.docx）：
 * 用 marked 把 Markdown 解析成 token，再映射为 docx 的段落/标题/列表/表格/图片等元素。
 * 图片仍以 data URL 内嵌在 Word 中；不支持的格式会尽量转成 PNG，失败时回退为占位文本。
 */
import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  HeadingLevel,
  ImageRun,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableRow,
  TableCell,
  TextRun,
  UnderlineType,
  WidthType,
  type IImageOptions,
  type IRunOptions,
  type ParagraphChild,
} from 'docx';
import { Marked, type Token, type Tokens } from 'marked';
import { parseImageAlt } from './markdownImage';
import { stripVaultImageAliases } from './vaultImages';
import { vaultExportFilename } from './vaultExport';
import { highlightExtension } from './markdownHighlight';

const FONT = 'Microsoft YaHei';
const MONO = 'Consolas';
/** Word A4 正文可用宽度（约 600px @96dpi）。 */
const CONTENT_WIDTH_PX = 600;

const docxMarkdown = new Marked({ gfm: true, breaks: true, extensions: [highlightExtension] });

type DocxBlock = Paragraph | Table;

interface BlockStyle {
  indentLeft?: number;
  quote?: boolean;
  color?: string;
}

interface InlineStyle {
  bold?: boolean;
  italics?: boolean;
  strike?: boolean;
  color?: string;
  size?: number;
  font?: string;
}

interface DocxContext {
  imageIndex: number;
}

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function stripHtml(value: string): string {
  return decodeEntities(
    value
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]*>/g, ''),
  ).trim();
}

function makeRun(text: string, style: InlineStyle = {}): TextRun {
  const options: IRunOptions = {
    text,
    font: style.font ?? FONT,
    size: style.size ?? 21,
    ...(style.color ? { color: style.color } : {}),
    ...(style.bold ? { bold: true } : {}),
    ...(style.italics ? { italics: true } : {}),
    ...(style.strike ? { strike: true } : {}),
  };
  return new TextRun(options);
}

function headingFor(depth: number) {
  switch (depth) {
    case 1:
      return HeadingLevel.HEADING_1;
    case 2:
      return HeadingLevel.HEADING_2;
    case 3:
      return HeadingLevel.HEADING_3;
    case 4:
      return HeadingLevel.HEADING_4;
    case 5:
      return HeadingLevel.HEADING_5;
    default:
      return HeadingLevel.HEADING_6;
  }
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('无法读取图片'));
    image.src = src;
  });
}

interface PreparedDocxImage {
  dataUrl: string;
  type: 'png' | 'jpg' | 'gif' | 'bmp';
  naturalWidth: number;
  naturalHeight: number;
}

function dataUrlMime(src: string): string {
  const match = /^data:image\/([a-zA-Z0-9.+-]+)[;,]/i.exec(src);
  return (match?.[1] ?? '').toLowerCase();
}

async function rasterizeToPng(src: string): Promise<PreparedDocxImage> {
  const image = await loadHtmlImage(src);
  const width = image.naturalWidth || image.width || 640;
  const height = image.naturalHeight || image.height || 360;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('当前浏览器无法转换图片');
  context.drawImage(image, 0, 0, width, height);
  return {
    dataUrl: canvas.toDataURL('image/png'),
    type: 'png',
    naturalWidth: width,
    naturalHeight: height,
  };
}

async function prepareDocxImage(src: string): Promise<PreparedDocxImage> {
  if (!src.startsWith('data:image/')) throw new Error('仅支持内嵌图片');
  const mime = dataUrlMime(src);
  if (mime === 'png' || mime === 'jpeg' || mime === 'jpg' || mime === 'gif' || mime === 'bmp') {
    const type: PreparedDocxImage['type'] = mime === 'jpeg' ? 'jpg' : mime;
    try {
      const image = await loadHtmlImage(src);
      const width = image.naturalWidth || image.width || 0;
      const height = image.naturalHeight || image.height || 0;
      if (width && height) {
        return { dataUrl: src, type, naturalWidth: width, naturalHeight: height };
      }
    } catch {
      /* 回退到栅格化 */
    }
  }
  return rasterizeToPng(src);
}

async function buildImageRun(
  token: Tokens.Image,
  ctx: DocxContext,
): Promise<{ run: ImageRun | null; name: string }> {
  const parsed = parseImageAlt(token.text ?? '');
  const index = ctx.imageIndex;
  ctx.imageIndex += 1;
  const name = parsed.alt.trim() || `图片${index + 1}`;
  try {
    const prepared = await prepareDocxImage(token.href ?? '');
    const naturalWidth = prepared.naturalWidth || CONTENT_WIDTH_PX;
    const naturalHeight = prepared.naturalHeight || Math.round(naturalWidth * 0.6);
    const maxWidth = Math.min(
      parsed.width ?? CONTENT_WIDTH_PX,
      CONTENT_WIDTH_PX,
      naturalWidth,
    );
    const targetWidth = Math.max(24, Math.round(maxWidth));
    const targetHeight = Math.max(16, Math.round((naturalHeight * targetWidth) / naturalWidth));
    const options: IImageOptions = {
      type: prepared.type,
      data: prepared.dataUrl,
      transformation: { width: targetWidth, height: targetHeight },
      altText: { name, description: name, title: name },
    };
    return { run: new ImageRun(options), name };
  } catch {
    return { run: null, name };
  }
}

async function inlineChildren(
  tokens: Token[],
  ctx: DocxContext,
  style: InlineStyle = {},
): Promise<ParagraphChild[]> {
  const children: ParagraphChild[] = [];
  for (const token of tokens) {
    switch (token.type) {
      case 'text': {
        const text = token as Tokens.Text;
        if (text.tokens?.length) {
          children.push(...(await inlineChildren(text.tokens, ctx, style)));
        } else {
          children.push(makeRun(decodeEntities(text.text ?? ''), style));
        }
        break;
      }
      case 'escape': {
        children.push(makeRun(decodeEntities(token.text ?? ''), style));
        break;
      }
      case 'strong': {
        children.push(
          ...(await inlineChildren(token.tokens ?? [], ctx, { ...style, bold: true })),
        );
        break;
      }
      case 'em': {
        children.push(
          ...(await inlineChildren(token.tokens ?? [], ctx, { ...style, italics: true })),
        );
        break;
      }
      case 'del': {
        children.push(
          ...(await inlineChildren(token.tokens ?? [], ctx, { ...style, strike: true })),
        );
        break;
      }
      case 'codespan': {
        children.push(
          new TextRun({
            text: token.text ?? '',
            font: MONO,
            size: Math.max(16, (style.size ?? 21) - 2),
            color: 'C7254E',
            shading: { type: ShadingType.CLEAR, fill: 'F2F4F7' },
            ...(style.bold ? { bold: true } : {}),
            ...(style.italics ? { italics: true } : {}),
          }),
        );
        break;
      }
      case 'br': {
        children.push(new TextRun({ text: '', break: 1 }));
        break;
      }
      case 'link': {
        const link = token as Tokens.Link;
        const href = link.href ?? '';
        const label = plainInlineText(link.tokens?.length ? link.tokens : [link])
          .trim() || href;
        if (/^(https?:|mailto:)/i.test(href)) {
          children.push(
            new ExternalHyperlink({
              link: href,
              children: [
                new TextRun({
                  text: label,
                  font: FONT,
                  size: style.size ?? 21,
                  color: '2563EB',
                  underline: { type: UnderlineType.SINGLE },
                }),
              ],
            }),
          );
        } else {
          children.push(makeRun(label, { ...style, color: '2563EB' }));
        }
        break;
      }
      case 'image': {
        const image = await buildImageRun(token as Tokens.Image, ctx);
        if (image.run) {
          children.push(image.run);
        } else {
          children.push(makeRun(`[图片占位符：${image.name}]`, { ...style, color: '98A2B3' }));
        }
        break;
      }
      case 'html': {
        const text = stripHtml(token.text ?? '');
        if (text) children.push(makeRun(text, style));
        break;
      }
      case 'checkbox':
        break;
      default: {
        const generic = token as Tokens.Generic;
        if (generic.tokens?.length) {
          children.push(...(await inlineChildren(generic.tokens, ctx, style)));
        } else if (typeof generic.text === 'string' && generic.text) {
          children.push(makeRun(decodeEntities(generic.text), style));
        }
      }
    }
  }
  return children;
}

/** 只取内联文本（给链接标签、占位等场景用）。 */
function plainInlineText(tokens: Token[]): string {
  let out = '';
  for (const token of tokens) {
    const generic = token as Tokens.Generic;
    if (generic.type === 'br') {
      out += ' ';
      continue;
    }
    if (generic.type === 'image') continue;
    if (generic.tokens?.length) {
      out += plainInlineText(generic.tokens);
      continue;
    }
    if (typeof generic.text === 'string') out += decodeEntities(generic.text);
    else if (typeof generic.raw === 'string' && !['html', 'codespan'].includes(generic.type)) {
      out += decodeEntities(generic.raw);
    }
  }
  return out;
}

function paragraphExtras(style: BlockStyle) {
  return {
    ...(style.indentLeft ? { indent: { left: style.indentLeft } } : {}),
    ...(style.quote
      ? {
          border: {
            left: {
              style: BorderStyle.SINGLE,
              size: 12,
              color: 'D0D5DD',
              space: 10,
            },
          },
        }
      : {}),
  };
}

async function renderParagraphLike(
  tokens: Token[],
  ctx: DocxContext,
  style: BlockStyle,
  inline: InlineStyle = {},
): Promise<Paragraph> {
  const merged: InlineStyle = {
    ...inline,
    ...(style.color ? { color: style.color } : {}),
  };
  return new Paragraph({
    children: await inlineChildren(tokens, ctx, merged),
    ...paragraphExtras(style),
  });
}

function renderCodeBlock(token: Tokens.Code): Paragraph {
  const lines = (token.text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const lineRuns = lines.map(
    (line, index) =>
      new TextRun({
        text: line || ' ',
        font: MONO,
        size: 18,
        color: '344054',
        ...(index > 0 ? { break: 1 } : {}),
      }),
  );
  return new Paragraph({
    shading: { type: ShadingType.CLEAR, fill: 'F9FAFB' },
    border: {
      top: { style: BorderStyle.SINGLE, size: 2, color: 'E4E7EC', space: 6 },
      bottom: { style: BorderStyle.SINGLE, size: 2, color: 'E4E7EC', space: 6 },
      left: { style: BorderStyle.SINGLE, size: 2, color: 'E4E7EC', space: 8 },
      right: { style: BorderStyle.SINGLE, size: 2, color: 'E4E7EC', space: 8 },
    },
    spacing: { before: 100, after: 140, line: 260 },
    children: lineRuns.length ? lineRuns : [new TextRun({ text: ' ', font: MONO, size: 18 })],
  });
}

async function renderList(
  token: Tokens.List,
  ctx: DocxContext,
  level: number,
  base: BlockStyle,
): Promise<DocxBlock[]> {
  const out: DocxBlock[] = [];
  const items = token.items ?? [];
  const start = typeof token.start === 'number' ? token.start : 1;
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    const prefix = item.task
      ? item.checked
        ? '☑ '
        : '☐ '
      : token.ordered
        ? `${start + index}. `
        : '• ';
    const indentLeft = (base.indentLeft ?? 0) + 360 * (level + 1);
    let first = true;
    for (const child of item.tokens ?? []) {
      if (child.type === 'list') {
        out.push(...(await renderList(child as Tokens.List, ctx, level + 1, base)));
        continue;
      }
      if (child.type === 'space' || child.type === 'checkbox') continue;
      if (child.type === 'paragraph' || child.type === 'text') {
        const textToken = child as Tokens.Paragraph | Tokens.Text;
        const tokens =
          textToken.tokens?.length
            ? textToken.tokens
            : ([{ type: 'text', raw: textToken.text, text: textToken.text }] as Token[]);
        const children = await inlineChildren(tokens, ctx, {
          ...(base.color ? { color: base.color } : {}),
        });
        if (first) {
          children.unshift(new TextRun({ text: prefix, font: FONT, size: 21 }));
        }
        out.push(
          new Paragraph({
            children,
            indent: {
              left: indentLeft,
              ...(first ? { hanging: 220 } : {}),
            },
            spacing: { after: 50, line: 320 },
          }),
        );
        first = false;
        continue;
      }
      out.push(
        ...(await renderBlocks([child], ctx, {
          ...base,
          indentLeft: indentLeft + 240,
        })),
      );
    }
    if (first) {
      out.push(
        new Paragraph({
          children: [new TextRun({ text: prefix, font: FONT, size: 21 })],
          indent: { left: indentLeft, hanging: 220 },
          spacing: { after: 50 },
        }),
      );
    }
  }
  return out;
}

const TABLE_BORDER = { style: BorderStyle.SINGLE, size: 4, color: 'D0D5DD' } as const;

async function renderTable(token: Tokens.Table, ctx: DocxContext): Promise<Table> {
  const columns = Math.max(
    1,
    token.header?.length ?? 0,
    ...(token.rows ?? []).map((row) => row.length),
  );
  const widthPercent = Math.max(1, Math.floor(100 / columns));
  const cellFor = async (
    cell: Tokens.TableCell | undefined,
    header: boolean,
  ): Promise<TableCell> => {
    const tokens = cell?.tokens?.length
      ? cell.tokens
      : ([{ type: 'text', raw: cell?.text ?? '', text: cell?.text ?? '' }] as Token[]);
    const children = await inlineChildren(tokens, ctx, {
      ...(header ? { bold: true } : {}),
      size: 19,
    });
    return new TableCell({
      children: [
        new Paragraph({
          children: children.length ? children : [new TextRun({ text: '', font: FONT })],
          spacing: { after: 0, line: 280 },
        }),
      ],
      shading: header ? { type: ShadingType.CLEAR, fill: 'F2F4F7' } : undefined,
      width: { size: widthPercent, type: WidthType.PERCENTAGE },
    });
  };

  const rows: TableRow[] = [];
  const headerCells = await Promise.all(
    (token.header ?? []).map((cell) => cellFor(cell, true)),
  );
  if (headerCells.length) {
    rows.push(new TableRow({ tableHeader: true, children: headerCells }));
  }
  for (const row of token.rows ?? []) {
    const cells: TableCell[] = [];
    for (let index = 0; index < columns; index += 1) {
      cells.push(await cellFor(row[index], false));
    }
    rows.push(new TableRow({ children: cells }));
  }
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: {
      top: TABLE_BORDER,
      bottom: TABLE_BORDER,
      left: TABLE_BORDER,
      right: TABLE_BORDER,
      insideHorizontal: TABLE_BORDER,
      insideVertical: TABLE_BORDER,
    },
    rows,
  });
}

async function renderBlocks(
  tokens: Token[],
  ctx: DocxContext,
  style: BlockStyle = {},
): Promise<DocxBlock[]> {
  const out: DocxBlock[] = [];
  for (const token of tokens) {
    switch (token.type) {
      case 'space':
      case 'def':
        break;
      case 'heading': {
        const heading = token as Tokens.Heading;
        out.push(
          new Paragraph({
            heading: headingFor(heading.depth),
            children: await inlineChildren(heading.tokens ?? [], ctx, {}),
            ...paragraphExtras(style),
          }),
        );
        break;
      }
      case 'paragraph': {
        out.push(await renderParagraphLike(token.tokens ?? [], ctx, style));
        break;
      }
      case 'text': {
        const text = token as Tokens.Text;
        const children = text.tokens?.length ? text.tokens : [text as Token];
        out.push(await renderParagraphLike(children, ctx, style));
        break;
      }
      case 'code': {
        out.push(renderCodeBlock(token as Tokens.Code));
        break;
      }
      case 'blockquote': {
        const quote = token as Tokens.Blockquote;
        out.push(
          ...(await renderBlocks(quote.tokens ?? [], ctx, {
            quote: true,
            indentLeft: (style.indentLeft ?? 0) + 240,
            color: style.color ?? '667085',
          })),
        );
        break;
      }
      case 'list': {
        out.push(...(await renderList(token as Tokens.List, ctx, 0, style)));
        break;
      }
      case 'table': {
        out.push(await renderTable(token as Tokens.Table, ctx));
        break;
      }
      case 'hr': {
        out.push(
          new Paragraph({
            border: {
              bottom: {
                style: BorderStyle.SINGLE,
                size: 6,
                color: 'EAECF0',
                space: 1,
              },
            },
            spacing: { before: 120, after: 160 },
            children: [new TextRun({ text: '', font: FONT })],
          }),
        );
        break;
      }
      case 'html': {
        const text = stripHtml(token.text ?? '');
        if (text) {
          out.push(
            await renderParagraphLike(
              [{ type: 'text', raw: text, text } as Token],
              ctx,
              style,
            ),
          );
        }
        break;
      }
      case 'image': {
        const image = await buildImageRun(token as Tokens.Image, ctx);
        out.push(
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { before: 80, after: 140 },
            children: image.run
              ? [image.run]
              : [makeRun(`[图片占位符：${image.name}]`, { color: '98A2B3' })],
          }),
        );
        break;
      }
      default: {
        const generic = token as Tokens.Generic;
        if (generic.tokens?.length) {
          out.push(await renderParagraphLike(generic.tokens, ctx, style));
        } else if (typeof generic.text === 'string' && generic.text.trim()) {
          out.push(
            await renderParagraphLike(
              [{ type: 'text', raw: generic.text, text: generic.text } as Token],
              ctx,
              style,
            ),
          );
        }
      }
    }
  }
  return out;
}

function buildStyles() {
  const heading = (size: number, before: number, after: number) => ({
    run: { font: FONT, size, bold: true, color: '101828' },
    paragraph: { spacing: { before, after } },
  });
  return {
    default: {
      document: {
        run: { font: FONT, size: 21, color: '344054' },
        paragraph: { spacing: { line: 340, after: 120 } },
      },
      heading1: heading(36, 240, 140),
      heading2: heading(30, 240, 120),
      heading3: heading(26, 200, 100),
      heading4: heading(24, 180, 80),
      heading5: heading(22, 160, 80),
      heading6: heading(21, 160, 80),
    },
  };
}

function formatExportTime(): string {
  return new Date().toLocaleString('zh-CN', { hour12: false });
}

export async function buildVaultNoteDocx(
  title: string,
  content: string,
  brandTitle?: string,
): Promise<{ blob: Blob; name: string }> {
  const safeTitle = title.trim() || '安全堡垒资料';
  const safeBrand = (brandTitle ?? '').trim() || 'WBS 工作台';
  const tokens = docxMarkdown.lexer(stripVaultImageAliases(content)) as Token[];
  const ctx: DocxContext = { imageIndex: 0 };
  const body = await renderBlocks(tokens, ctx);

  const children: DocxBlock[] = [
    new Paragraph({
      heading: HeadingLevel.HEADING_1,
      spacing: { after: 60 },
      children: [new TextRun({ text: safeTitle, font: FONT, size: 36, bold: true, color: '101828' })],
    }),
    new Paragraph({
      spacing: { after: 240 },
      border: {
        bottom: { style: BorderStyle.SINGLE, size: 4, color: 'EAECF0', space: 8 },
      },
      children: [
        new TextRun({
          text: `导出自 ${safeBrand} · 安全堡垒 · ${formatExportTime()}`,
          font: FONT,
          size: 18,
          color: '98A2B3',
        }),
      ],
    }),
    ...body,
  ];

  const doc = new Document({
    creator: safeBrand,
    title: safeTitle,
    description: `导出自 ${safeBrand} · 安全堡垒`,
    styles: buildStyles(),
    sections: [
      {
        properties: {
          page: {
            size: { width: 11906, height: 16838 },
            margin: { top: 1134, right: 1191, bottom: 1134, left: 1191 },
          },
        },
        children,
      },
    ],
  });

  const blob = await Packer.toBlob(doc);
  return { blob, name: vaultExportFilename(safeTitle) };
}
