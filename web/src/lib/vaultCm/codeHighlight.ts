import {
  javascriptLanguage,
  jsxLanguage,
  tsxLanguage,
  typescriptLanguage,
} from '@codemirror/lang-javascript';
import {
  StreamLanguage,
  type Language,
  type StreamParser,
  type TagStyle,
} from '@codemirror/language';
import { css } from '@codemirror/legacy-modes/mode/css';
import { dockerFile } from '@codemirror/legacy-modes/mode/dockerfile';
import { html } from '@codemirror/legacy-modes/mode/xml';
import { python } from '@codemirror/legacy-modes/mode/python';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { standardSQL } from '@codemirror/legacy-modes/mode/sql';
import { yaml } from '@codemirror/legacy-modes/mode/yaml';
import { tags } from '@lezer/highlight';
import { terminalLanguage } from './terminalMode';

/**
 * 方案 A：安全堡垒编辑器代码块语法着色（CodeMirror / Lezer 原生解析）。
 *
 * 编辑视图与源码视图共用 `@codemirror/lang-markdown` 的围栏代码块语言解析：
 * 这里只负责按 ` ```语言 ` 的信息串挑选语法，以及提供统一的 token 配色规则。
 * 阅读视图（vaultCodeRender.ts）同样调用本模块的 vaultCodeLanguage 选择语法，
 * 因此同一份语言声明在编辑 / 源码 / 阅读三视图保持一致。
 */

// @codemirror/legacy-modes 的类型仍引用独立的 @codemirror/streamparser 包，而
// @codemirror/language 6.11 起内置了同名 StreamParser/StringStream 声明（结构一致但私有字段
// 会被 TS 判为不兼容）；运行时完全兼容，这里统一断言一次，避免每个语言单独报错。
const defineStream = (mode: unknown): Language =>
  StreamLanguage.define(mode as StreamParser<unknown>);

const shellLanguage = defineStream(shell);
const pythonLanguage = defineStream(python);
const yamlLanguage = defineStream(yaml);
const dockerLanguage = defineStream(dockerFile);
const sqlLanguage = defineStream(standardSQL);
const cssLanguage = defineStream(css);
const htmlLanguage = defineStream(html);

/** 常见围栏语言信息串（含别名）→ 已接入的语法实例。 */
const CODE_LANGUAGES: Record<string, Language> = {
  bash: shellLanguage,
  sh: shellLanguage,
  shell: shellLanguage,
  zsh: shellLanguage,
  shellscript: shellLanguage,
  // 终端会话转录：仅标注提示符、命令行与行首 # 注释
  terminal: terminalLanguage,
  python: pythonLanguage,
  py: pythonLanguage,
  python3: pythonLanguage,
  javascript: javascriptLanguage,
  js: javascriptLanguage,
  mjs: javascriptLanguage,
  cjs: javascriptLanguage,
  node: javascriptLanguage,
  jsx: jsxLanguage,
  typescript: typescriptLanguage,
  ts: typescriptLanguage,
  tsx: tsxLanguage,
  yaml: yamlLanguage,
  yml: yamlLanguage,
  dockerfile: dockerLanguage,
  docker: dockerLanguage,
  sql: sqlLanguage,
  css: cssLanguage,
  html: htmlLanguage,
  xml: htmlLanguage,
  svg: htmlLanguage,
};

/**
 * 围栏代码块声明的语言 → CodeMirror 语法；未声明或未接入的语言返回 null（保持普通文本）。
 * 只取语言名（忽略 `bash title=...` 这类附加信息）。
 */
export function vaultCodeLanguage(info: string): Language | null {
  const name = (info || '').trim().toLowerCase().split(/\s+/)[0];
  if (!name) return null;
  return CODE_LANGUAGES[name] ?? null;
}

/**
 * 代码块 token 配色（浅色卡片 #eef2f6 为底，与设计方案 A 的浅色系一致）。
 *
 * 注意：
 * - 不写 `tags.meta` / `tags.processingInstruction`：Markdown 的 `#`、`**`、围栏 ``` 都用
 *   processingInstruction，写了会把 Markdown 标记染成代码配色。
 * - 不写 `tags.literal`：URL、正则等都是 literal 子标签，会误染链接地址。
 * - `tags.atom` 单独设回 inherit：任务清单 `[ ]` 的 TaskMarker 标为 atom（keyword 子标签），
 *   设回继承色后源码视图里的 `[ ]` 不会被染成关键字蓝。
 */
export const vaultCodeHighlight: TagStyle[] = [
  {
    tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment],
    color: 'var(--vlp-code-comment)',
    fontStyle: 'italic',
  },
  {
    tag: [
      tags.keyword,
      tags.controlKeyword,
      tags.definitionKeyword,
      tags.moduleKeyword,
      tags.operatorKeyword,
      tags.self,
      tags.null,
      tags.bool,
    ],
    color: 'var(--vlp-code-keyword)',
    fontWeight: '600',
  },
  { tag: tags.atom, color: 'inherit' },
  {
    tag: [
      tags.string,
      tags.special(tags.string),
      tags.regexp,
      tags.character,
      tags.escape,
      tags.docString,
      tags.attributeValue,
    ],
    color: 'var(--vlp-code-string)',
  },
  {
    tag: [tags.variableName, tags.special(tags.variableName), tags.definition(tags.variableName)],
    color: 'var(--vlp-code-variable)',
  },
  {
    tag: [
      tags.standard(tags.variableName),
      tags.function(tags.variableName),
      tags.propertyName,
      tags.attributeName,
      tags.className,
      tags.typeName,
      tags.standard(tags.typeName),
    ],
    color: 'var(--vlp-code-command)',
  },
  {
    tag: [tags.number, tags.integer, tags.float],
    color: 'var(--vlp-code-number)',
  },
  {
    tag: [
      tags.operator,
      tags.punctuation,
      tags.paren,
      tags.bracket,
      tags.brace,
      tags.separator,
      tags.derefOperator,
      tags.angleBracket,
      tags.squareBracket,
    ],
    color: 'var(--vlp-code-operator)',
  },
];
