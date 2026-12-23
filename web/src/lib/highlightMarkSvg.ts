/**
 * 今日关注「着重标记」图形的纯字符串 SVG 版本。
 *
 * 与组件 `components/HighlightMark.tsx` 的图形一一对应，供导出 / 打印文档
 * （纯 HTML 字符串，无法渲染 React 组件）复用，保证导出的票根图钉与页面一致。
 */
import type { HighlightShape } from '@wbs/shared';

const RUYI_HEAD_PATH =
  'M17.2 10.8 C15.6 10.4 14.4 9.6 14 8.2 C13.6 6.8 14.2 5.4 13.2 4.5 C12 3.4 10.2 4 10 5.8 C9.8 7.2 10.4 8.4 11 9.2 C8.6 8.8 6.2 9.8 5.4 11.8 C4.4 14.2 5.8 16.8 8.2 17 C8.8 17 9.4 16.8 10 16.4 C9.6 18.6 10.4 20.8 12 21.4 C13.8 22 15.2 20.2 14.6 18.2 C14.3 17.2 13.7 16.4 13 16 C14.8 15.4 16.2 14.4 17 13.6 Z';
const RUYI_SWIRL_PATH =
  'M11.8 13.6 C12 11.9 10.7 10.9 9.3 11.2 C8.1 11.5 7.7 12.7 8.1 13.8';
const RUYI_TOP_SWIRL_PATH =
  'M12.8 6.8 C13.2 5.6 12.6 4.7 11.7 4.9 C10.9 5.1 10.6 6.1 11.2 6.8';

/**
 * 生成着重标记 SVG 字符串。
 * @param uid 同页多个图钉时的唯一后缀，用于 ruyi 形状的 mask id 去重。
 */
export function highlightMarkSvg(
  shape: HighlightShape,
  uid: string,
  extraClass = '',
): string {
  const cls = `highlight-mark highlight-mark-${shape}${extraClass ? ` ${extraClass}` : ''}`;
  const open = (viewBox: string) =>
    `<svg class="${cls}" viewBox="${viewBox}" aria-hidden="true" focusable="false">`;

  switch (shape) {
    case 'bow':
      return `${open('0 0 48 28')}<path fill-rule="evenodd" fill="currentColor" d="M26.6 9.8 C29.2 6.8 34.8 3.4 39.8 3.6 C43.4 3.8 45.2 6.2 45 9.2 C44.8 12 44.6 14.2 43.2 16.4 C41.6 18.8 38.2 19.8 35.2 18.6 C32.4 17.4 29.2 15 26.6 13.4 Z M28 11.6 C30.4 9.4 34.8 6.6 38.6 5.8 C41 5.4 41.8 7 41.8 9.2 C41.8 11.4 41.6 13.6 40.4 15.2 C39.2 16.8 36.8 17.2 34.6 16.2 C32.4 15.2 30 13.4 28 11.6 Z"/><path fill-rule="evenodd" fill="currentColor" d="M21.4 9.8 C18.8 6.8 13.2 3.4 8.2 3.6 C4.6 3.8 2.8 6.2 3 9.2 C3.2 12 3.4 14.2 4.8 16.4 C6.4 18.8 9.8 19.8 12.8 18.6 C15.6 17.4 18.8 15 21.4 13.4 Z M20 11.6 C17.6 9.4 13.2 6.6 9.4 5.8 C7 5.4 6.2 7 6.2 9.2 C6.2 11.4 6.4 13.6 7.6 15.2 C8.8 16.8 11.2 17.2 13.4 16.2 C15.6 15.2 18 13.4 20 11.6 Z"/><path fill="currentColor" d="M21.8 16.8 L17 26.4 L20.4 25.2 L22.2 27.6 L23.6 17.2 Z"/><path fill="currentColor" d="M26.2 16.8 L31 26.4 L27.6 25.2 L25.8 27.6 L24.4 17.2 Z"/><rect x="20.1" y="8.2" width="7.8" height="9.8" rx="2.6" fill="currentColor"/></svg>`;
    case 'knot':
      return `${open('0 0 44 26')}<g fill="none" stroke="currentColor" stroke-linejoin="round"><path d="M22 3.6 L31.4 13 L22 22.4 L12.6 13 Z" stroke-width="2"/><path d="M22 7.8 L27.2 13 L22 18.2 L16.8 13 Z" stroke-width="1.9"/><g stroke-width="2.1"><circle cx="22" cy="3.3" r="2.5"/><circle cx="11.7" cy="13" r="2.5"/><circle cx="32.3" cy="13" r="2.5"/><circle cx="22" cy="22.5" r="2.2"/></g><path d="M20.8 24.2 L19.2 25.8 M23.2 24.2 L24.8 25.8 M22 24.6 V 26" stroke-width="1.7" stroke-linecap="round"/></g><path d="M22 11.2 L23.8 13 L22 14.8 L20.2 13 Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
    case 'fret':
      return `${open('0 0 44 26')}<g fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="miter" stroke-linecap="butt"><path d="M2 19 H14 V7 H6 V15 H11 V11"/><path d="M42 19 H30 V7 H38 V15 H33 V11"/><path d="M14 19 H30"/></g></svg>`;
    case 'band':
      return `${open('0 0 56 14')}<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="miter" stroke-linecap="square"><path d="M2 2 H16 V12 H6 V6 H12 V9"/><path d="M20 2 H34 V12 H24 V6 H30 V9"/><path d="M38 2 H52 V12 H42 V6 H48 V9"/><path d="M2 2 H52"/></g></svg>`;
    case 'fangsheng':
      return `${open('0 0 46 20')}<g fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M14 2 L26 10 L14 18 L2 10 Z"/><path d="M32 2 L44 10 L32 18 L20 10 Z"/></g><path d="M14 6 L19 10 L14 14 L9 10 Z" fill="currentColor"/><path d="M32 6 L37 10 L32 14 L27 10 Z" fill="currentColor"/></svg>`;
    case 'ruyi-a': {
      const maskId = `hl-ruyi-a-${uid}`;
      return `${open('0 0 48 26')}<defs><mask id="${maskId}"><rect width="48" height="26" fill="#fff"/><g fill="none" stroke="#000" stroke-linecap="round"><path d="${RUYI_SWIRL_PATH}" stroke-width="1.9"/><path d="${RUYI_TOP_SWIRL_PATH}" stroke-width="1.5"/></g></mask></defs><g mask="url(#${maskId})" fill="currentColor"><path d="${RUYI_HEAD_PATH}"/></g><path d="M16.2 12.8 C20.2 12.6 21.8 10 25.4 11 C28.4 11.8 29.8 15 33.2 14.4 C36.6 13.8 38.4 12.4 41.4 13.4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="43.2" cy="13.6" r="1.9" fill="currentColor"/></svg>`;
    }
    case 'ruyi-b': {
      const maskId = `hl-ruyi-b-${uid}`;
      const mirror = 'translate(48.5 0.4) scale(-0.94 0.94)';
      return `${open('0 0 48 26')}<defs><mask id="${maskId}"><rect width="48" height="26" fill="#fff"/><g fill="none" stroke="#000" stroke-linecap="round"><path d="${RUYI_SWIRL_PATH}" stroke-width="1.9"/><path d="${RUYI_TOP_SWIRL_PATH}" stroke-width="1.5"/><g transform="${mirror}"><path d="${RUYI_SWIRL_PATH}" stroke-width="1.9"/><path d="${RUYI_TOP_SWIRL_PATH}" stroke-width="1.5"/></g></g></mask></defs><g mask="url(#${maskId})" fill="currentColor"><path d="${RUYI_HEAD_PATH}"/><g transform="${mirror}"><path d="${RUYI_HEAD_PATH}"/></g></g><path d="M16.4 12.9 C19.8 13.1 21.4 10.6 24 11.4 C26.6 12.2 27.6 14.8 30.6 13.4 C31.8 12.8 32.6 12.8 33.6 12.9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`;
    }
    case 'ruyi-d':
      return `${open('0 0 48 26')}<g fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M16.2 12.6 C16.2 7.8 19.6 5 24 5 C28.4 5 31.8 7.8 31.8 12.6"/><path d="M16.2 12.6 L24 22.4 L31.8 12.6"/><path d="M24 17.6 V 21.6"/><path d="M14.4 12.8 H16.2 M31.8 12.6 H33.6"/><path d="M14.4 12.8 C12.4 9.2 8.2 8.8 6.2 11.2 C4.4 13.4 5.4 16.6 7.8 17.2 C9.6 17.6 11.2 16.2 11 14.4 C10.8 13 9.4 12.6 8.6 13.4"/><path d="M33.6 12.8 C35.6 9.2 39.8 8.8 41.8 11.2 C43.6 13.4 42.6 16.6 40.2 17.2 C38.4 17.6 36.8 16.2 37 14.4 C37.2 13 38.6 12.6 39.4 13.4"/></g></svg>`;
    default:
      return `${open('0 0 38 19')}<g fill="currentColor"><polygon points="1.4,2.8 13.8,8.1 13.8,10.9 1.4,16.2"/><rect x="14.5" y="5.2" width="9" height="8.6" rx="0.9"/><polygon points="36.6,2.8 24.2,8.1 24.2,10.9 36.6,16.2"/></g></svg>`;
  }
}
