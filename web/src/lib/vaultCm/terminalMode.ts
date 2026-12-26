import { StreamLanguage, type StreamParser } from '@codemirror/language';
import { tags } from '@lezer/highlight';

/**
 * `terminal` 围栏语言：面向从 Linux 终端复制出来的会话转录。
 *
 * 只识别三类 token，其余内容（命令输出、空行等）一律保持正文默认色：
 * - 提示符：行首的 `[root@yyygj-SBC ~]#`、`user@host:path$`、`(venv) ...`、`$ `
 * - 命令行：提示符之后同一行的剩余内容
 * - 注释行：行首 `#`（允许前导空格）到行尾
 *
 * 通过自定义 `tokenTable` 复用现有样式体系，不新增 CSS：
 * prompt → `tags.keyword`（蓝粗）、command → `tags.standard(tags.variableName)`（青）、
 * comment → `tags.lineComment`（灰斜体）。编辑视图 `vaultCodeHighlight` 与阅读视图
 * `vaultCodeRender.ts` 均已覆盖这些标签，因此本文件不需要任何样式改动。
 */

type TerminalPhase = 'line-start' | 'after-prompt' | 'done';

interface TerminalState {
  phase: TerminalPhase;
}

/** 提示符模式（均限定行首，且 `#` / `$` 后必须是空白或行尾，避免误伤普通输出）。 */
const PROMPT_PATTERNS: readonly RegExp[] = [
  // [root@yyygj-SBC ~]#   /   [user@host dir]$
  /^\[[^\]\r\n]{1,80}\][#$](?=[ \t]|$)/,
  // root@host:~#   /   ubuntu@host:/opt/app$
  /^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+(?::[^\s$#]*)?[#$](?=[ \t]|$)/,
  // 普通用户简化提示符：行首 "$ "
  /^\$(?=[ \t])/,
];

/** 虚拟环境 / 容器名前缀，如 `(venv) [root@host ~]#`。 */
const ENV_PREFIX = /^\([^)\r\n]{1,40}\)[ \t]+/;

/** 从行首起匹配提示符，返回其长度；不匹配返回 0。 */
export function matchPromptLength(text: string): number {
  const env = ENV_PREFIX.exec(text);
  if (env) {
    const rest = text.slice(env[0].length);
    for (const re of PROMPT_PATTERNS) {
      const match = re.exec(rest);
      if (match) return env[0].length + match[0].length;
    }
  }
  for (const re of PROMPT_PATTERNS) {
    const match = re.exec(text);
    if (match) return match[0].length;
  }
  return 0;
}

const terminalParser: StreamParser<TerminalState> = {
  name: 'terminal',
  startState: () => ({ phase: 'line-start' }),
  copyState: (state) => ({ ...state }),
  tokenTable: {
    prompt: tags.keyword,
    command: tags.standard(tags.variableName),
    comment: tags.lineComment,
  },
  token(stream, state) {
    if (stream.sol()) state.phase = 'line-start';

    // 行首阶段：判定注释行 / 提示符行 / 普通输出行
    if (state.phase === 'line-start') {
      // 前导空白不参与着色：吃掉后先返回 null，下一轮再从首个非空字符判定
      if (stream.eatWhile(/[ \t]/)) return null;
      if (stream.eol()) return null;

      // 行首 #（允许前导空格）→ 整行注释；单独一行的 "# " 也不再当作 root 提示符
      if (stream.peek() === '#') {
        stream.skipToEnd();
        state.phase = 'done';
        return 'comment';
      }

      const len = matchPromptLength(stream.string.slice(stream.pos));
      if (len > 0) {
        stream.pos += len;
        state.phase = 'after-prompt';
        return 'prompt';
      }

      // 其余行按命令输出处理，不着色
      stream.skipToEnd();
      state.phase = 'done';
      return null;
    }

    // 提示符之后：跳过空白，剩余整段为命令行
    if (state.phase === 'after-prompt') {
      if (stream.eatWhile(/[ \t]/)) {
        // 空白不着色：先返回 null，下一轮从命令首字符开始取 token
        if (stream.eol()) state.phase = 'done';
        return null;
      }
      if (stream.eol()) {
        state.phase = 'done';
        return null;
      }
      stream.skipToEnd();
      state.phase = 'done';
      return 'command';
    }

    stream.skipToEnd();
    return null;
  },
};

export const terminalLanguage = StreamLanguage.define(terminalParser);
