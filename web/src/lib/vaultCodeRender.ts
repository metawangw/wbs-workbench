import { EditorState } from '@codemirror/state';
import { ensureSyntaxTree, syntaxTree, type Language } from '@codemirror/language';
import { highlightTree, tagHighlighter, tags } from '@lezer/highlight';
import { vaultCodeLanguage } from './vaultCm/codeHighlight';

/**
 * 阅读视图代码块着色（与编辑器同一套 Lezer 语法解析与 --vlp-code-* 配色）。
 *
 * marked 只输出 `<pre><code class="language-xxx">`；这里按语言名用与方案 A 相同的
 * CodeMirror 语言解析器重新解析代码文本，生成带 `vlt-*` 类的 span，再交给 DOMPurify。
 * 未声明或未接入的语言保持原样。
 */

const renderHighlighter = tagHighlighter([
  {
    tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment],
    class: 'vlt-comment',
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
    class: 'vlt-keyword',
  },
  { tag: tags.atom, class: 'vlt-atom' },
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
    class: 'vlt-string',
  },
  {
    tag: [tags.variableName, tags.special(tags.variableName), tags.definition(tags.variableName)],
    class: 'vlt-variable',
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
    class: 'vlt-command',
  },
  { tag: [tags.number, tags.integer, tags.float], class: 'vlt-number' },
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
    class: 'vlt-operator',
  },
]);

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00A0',
};

/** 还原 marked 在代码块中做过的 HTML 转义（&amp; / &lt; / &#39; 等）。 */
function decodeEntities(html: string): string {
  return html.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    const lower = body.toLowerCase();
    if (lower.startsWith('#x')) {
      const code = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    if (lower.startsWith('#')) {
      const code = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[lower] ?? whole;
  });
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 用 Lezer 解析一段代码并生成带 `vlt-*` 类的 HTML。 */
function highlightCode(code: string, language: Language, budgetMs = 120): string {
  const state = EditorState.create({ doc: code, extensions: [language] });
  const tree = ensureSyntaxTree(state, code.length, budgetMs) ?? syntaxTree(state);
  let out = '';
  let pos = 0;
  highlightTree(tree, renderHighlighter, (from, to, classes) => {
    if (from > pos) out += escapeHtml(code.slice(pos, from));
    out += `<span class="${classes}">${escapeHtml(code.slice(from, to))}</span>`;
    pos = to;
  });
  out += escapeHtml(code.slice(pos));
  return out;
}

/**
 * 给单段代码着色（供阅读视图增量/空闲时替换 DOM 内代码块使用）。
 * 未接入的语言返回 null，调用方保持原始文本即可。
 */
export function highlightCodeSnippet(
  code: string,
  lang: string,
  budgetMs = 120,
): string | null {
  const language = vaultCodeLanguage(lang.trim().toLowerCase());
  if (!language) return null;
  return highlightCode(code, language, budgetMs);
}

/** 给 HTML 中所有已接入语言的围栏代码块着色；无法识别或未接入的语言原样返回。 */
export function highlightHtmlCodeBlocks(html: string): string {
  return html.replace(
    /<pre><code class="language-([^"\s]+)">([\s\S]*?)<\/code><\/pre>/g,
    (whole, rawLang: string, body: string) => {
      const lang = rawLang.trim().toLowerCase();
      const language = vaultCodeLanguage(lang);
      if (!language) return whole;
      return `<pre><code class="language-${lang}">${highlightCode(decodeEntities(body), language)}</code></pre>`;
    },
  );
}
