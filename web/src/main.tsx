import React, { useEffect, useMemo } from 'react';
import ReactDOM from 'react-dom/client';
import {
  App as AntApp,
  ConfigProvider,
  theme as antdTheme,
  type ThemeConfig,
} from 'antd';
import zhCN from 'antd/locale/zh_CN';
import dayjs from 'dayjs';
import 'dayjs/locale/zh-cn';
import App from './App';
import { useStore } from './store';
import {
  BRAND_ACCENT,
  DEFAULT_HIGHLIGHT_COLOR,
  DEFAULT_HIGHLIGHT_LINE_STYLE,
  DEFAULT_HIGHLIGHT_LINE_WIDTH,
  DEFAULT_IMP_HIGH_COLOR,
  DEFAULT_IMP_LOW_COLOR,
  DEFAULT_IMP_MID_COLOR,
  DEFAULT_P0_COLOR,
  DEFAULT_P1_COLOR,
  DEFAULT_P2_COLOR,
  DEFAULT_VERSION_COLOR,
  buildFavicon,
  fontSizeBump,
} from './lib/settings';
import './styles.css';
import './gantt.css';
import './viz.css';

dayjs.locale('zh-cn');

function tint(hex: string, alpha: string): string {
  return /^#[0-9a-fA-F]{6}$/.test(hex) ? `${hex}${alpha}` : hex;
}

function applyDocumentStyles(): void {
  const { appearance, brand } = useStore.getState();
  const root = document.documentElement;
  root.style.setProperty('--fs-bump', `${fontSizeBump(appearance.fontSize)}px`);
  // Brand mark colours are exposed as variables so the sidebar and favicon stay
  // in sync. P0/P1/P2 colours remain the fixed defaults in styles.css.
  root.style.setProperty('--brand-color', brand.iconColor || BRAND_ACCENT);
  root.style.setProperty('--brand-radius', `${brand.iconRadius ?? 7}px`);
  // User-configurable task markers (title rows / creation-date chips).
  const titleColor = appearance.titleColor || BRAND_ACCENT;
  const createdColor = appearance.createdColor || BRAND_ACCENT;
  root.style.setProperty('--title-color', titleColor);
  root.style.setProperty('--title-color-weak', tint(titleColor, '1a'));
  root.style.setProperty('--created-color', createdColor);
  root.style.setProperty('--created-color-weak', tint(createdColor, '14'));
  root.style.setProperty('--created-color-border', tint(createdColor, '40'));
  // 仅提供亮色主题：所有自定义色统一按亮色底计算淡色与描边。
  // 版本类型任务：「版本」标记的文字与底色同样跟着设置走。
  const versionColor = appearance.versionColor || DEFAULT_VERSION_COLOR;
  root.style.setProperty('--version-color', versionColor);
  root.style.setProperty('--version-color-weak', tint(versionColor, '14'));
  root.style.setProperty('--version-color-border', tint(versionColor, '40'));
  // 今日关注着重标记的提示色：票根胶带与卡片描边跟随它，卡片不加淡晕。
  const highlightColor = appearance.highlightColor || DEFAULT_HIGHLIGHT_COLOR;
  root.style.setProperty('--focus-highlight-color', highlightColor);
  root.style.setProperty(
    '--focus-highlight-style',
    appearance.highlightLineStyle || DEFAULT_HIGHLIGHT_LINE_STYLE,
  );
  root.style.setProperty(
    '--focus-highlight-width',
    `${appearance.highlightLineWidth || DEFAULT_HIGHLIGHT_LINE_WIDTH}px`,
  );
  const priorities: Array<[string, string, string]> = [
    ['p0', appearance.p0Color || DEFAULT_P0_COLOR, DEFAULT_P0_COLOR],
    ['p1', appearance.p1Color || DEFAULT_P1_COLOR, DEFAULT_P1_COLOR],
    ['p2', appearance.p2Color || DEFAULT_P2_COLOR, DEFAULT_P2_COLOR],
  ];
  for (const [key, value, fallback] of priorities) {
    const color = /^#[0-9a-fA-F]{6}$/.test(value) ? value : fallback;
    root.style.setProperty(`--${key}`, color);
    root.style.setProperty(`--${key}-weak`, tint(color, '14'));
    root.style.setProperty(`--${key}-text`, color);
  }
  // Importance tones (高 / 中 / 低) follow the same pattern.
  const importances: Array<[string, string, string]> = [
    ['imp-high', appearance.impHighColor || DEFAULT_IMP_HIGH_COLOR, DEFAULT_IMP_HIGH_COLOR],
    ['imp-mid', appearance.impMidColor || DEFAULT_IMP_MID_COLOR, DEFAULT_IMP_MID_COLOR],
    ['imp-low', appearance.impLowColor || DEFAULT_IMP_LOW_COLOR, DEFAULT_IMP_LOW_COLOR],
  ];
  for (const [key, value, fallback] of importances) {
    const color = /^#[0-9a-fA-F]{6}$/.test(value) ? value : fallback;
    root.style.setProperty(`--${key}`, color);
    root.style.setProperty(`--${key}-weak`, tint(color, '14'));
    root.style.setProperty(`--${key}-text`, color);
  }
  document.body.classList.toggle('compact-ui', appearance.compact);
  // 代码块自动换行开关：关闭时在 body 上挂 code-nowrap，阅读视图 pre code 与编辑视图代码行都不再折行。
  document.body.classList.toggle('code-nowrap', appearance.codeBlockWrap === false);

  const favicon = buildFavicon(brand.icon, brand.iconColor, brand.iconRadius);
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) {
    link = document.createElement('link');
    link.rel = 'icon';
    document.head.appendChild(link);
  }
  link.href = favicon;
}

/** Applies persisted appearance/brand to the document and keeps it reactive. */
function Root() {
  const appearance = useStore((state) => state.appearance);
  const brand = useStore((state) => state.brand);

  useEffect(() => {
    applyDocumentStyles();
  }, [appearance, brand]);

  const theme = useMemo<ThemeConfig>(() => {
    return {
      algorithm: antdTheme.defaultAlgorithm,
      token: {
        colorPrimary: BRAND_ACCENT,
        colorInfo: BRAND_ACCENT,
        colorLink: BRAND_ACCENT,
        colorSuccess: '#12b76a',
        colorWarning: '#f79009',
        colorError: '#d92d20',
        borderRadius: 6,
        controlHeight: 30,
        fontSize: 14 + fontSizeBump(appearance.fontSize),
        fontFamily:
          '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Helvetica Neue", Arial, sans-serif',
      },
      components: {
        Button: { primaryShadow: 'none' },
        Segmented: { itemSelectedBg: '#ffffff' },
        Table: { headerBg: '#fafbfc', headerColor: '#667085', cellPaddingBlockSM: 6 },
        Modal: { borderRadiusLG: 12 },
      },
    };
  }, [appearance.fontSize]);

  return (
    <ConfigProvider locale={zhCN} theme={theme}>
      <AntApp>
        <App />
      </AntApp>
    </ConfigProvider>
  );
}

applyDocumentStyles();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);
