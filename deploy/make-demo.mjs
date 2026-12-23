// 生成「只读演示版」发布目录 deploy/demo/。
// 用途：把工作台以单端口 Node 服务的形式发布到线上，供别人打开链接看界面。
// 与本地正式版的区别只有三点：数据换成虚构示例、每次启动重播种、强制监听 0.0.0.0。
// 重新生成：node deploy/make-demo.mjs
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const OUT = path.join(HERE, 'demo');

const ROOT_FILES = ['package.json', 'package-lock.json'];

const PACKAGES = [
  ['shared', ['package.json', 'src']],
  ['server', ['package.json', 'tsconfig.json', 'src']],
  ['web', ['package.json', 'index.html', 'tsconfig.json', 'vite.config.ts', 'src', 'public']],
];

const DEMO_CONFIG = {
  settings: {
    appearance: {
      pageStyle: 'light',
      fontSize: 'normal',
      compact: true,
      titleColor: '#2563eb',
      createdColor: '#2563eb',
      versionColor: '#3538cd',
      p0Color: '#d92d20',
      p1Color: '#b54708',
      p2Color: '#475467',
      impHighColor: '#d92d20',
      impMidColor: '#b54708',
      impLowColor: '#475467',
      showQuickBar: true,
      showCheckbox: false,
      listProgressDetail: 'full',
      listProgressAlign: 'left',
      focusCardWidth: 232,
    },
    brand: { show: true, title: 'Take it easy', subtitle: '', icon: 'R', iconColor: '#2563eb', iconRadius: 7 },
    statuses: [
      { name: '规划中', color: '#7a5af8', icon: 'clock' },
      { name: '进行中', color: '#2563eb', icon: 'half' },
      { name: '待验收', color: '#2563eb', icon: 'threeQuarter' },
      { name: '稳定运营', color: '#0e9384', icon: 'ringDot' },
      { name: '已暂停', color: '#d92d20', icon: 'pause' },
      { name: '已终止', color: '#d92d20', icon: 'slash' },
      { name: '已归档', color: '#667085', icon: 'check' },
    ],
  },
  folderOrder: ['项目归档'],
};

const STORES = `---
wbs: 1
project: "门店巡检数字化"
code: "OPS-2026-006"
status: "待验收"
owner: 李哲
tags: [运维, 移动端]
updated: "2026-11-27T09:20:00+08:00"
pageOrder: [intro, milestone, risk, cost]
---

<!-- description:start -->
把纸质巡检表换成手机端扫码巡检：巡检项可配置、异常自动派单、周报自动汇总。
本文件是演示数据，随便改，重启后恢复原样。
<!-- description:end -->

<!-- page:milestone:start -->
| 里程碑 | 计划日期 | 联系人 | 状态 | 验收标准 |
| --- | --- | --- | --- | --- |
| 调研与选型 | 2026-10-30 | 李哲 | 已完成 | 三家方案对比通过评审 |
| 试点门店上线 | 2026-11-20 | 周敏 | 已完成 | 试点 8 家门店连续两周无异常 |
| 全区推广 | 2026-12-10 | 李哲 | 进行中 | 覆盖率 100% |
| 验收交付 | 2026-12-20 | 陈曦 | 未开始 | 验收报告签字 |
<!-- page:milestone:end -->

<!-- page:risk:start -->
| 风险 | 等级 | 影响 | 应对措施 | 联系人 |
| --- | --- | --- | --- | --- |
| 门店网络信号差 | 高 | 巡检提交失败 | 支持离线暂存与断点续传 | 周敏 |
| 店长使用意愿低 | 中 | 数据不完整 | 试点期驻场培训 | 陈曦 |
| 后端并发不足 | 低 | 早高峰卡顿 | 增加实例与限流 | 李哲 |
<!-- page:risk:end -->

<!-- page:cost:start -->
| 项目 | 预算（万元） | 已发生（万元） | 说明 |
| --- | --- | --- | --- |
| 移动端开发 | 30.00 | 28.00 | 双端小程序 |
| 后端与存储 | 12.00 | 11.00 | 云主机与对象存储 |
| 实施培训 | 8.00 | 5.00 | 试点驻场 |
| 合计 | 50.00 | 44.00 | 预算结余 6.00 |
<!-- page:cost:end -->

# 门店巡检数字化

## 调研与选型 <!-- desc:已完成，方案存档在共享盘 -->

- [x] 三家供应商方案对比 [owner::李哲] [priority::P1] [importance::高] [due::2026-10-28] [cycle::10月] [created::2026-10-12] <!-- id:t_demo2001 -->
  - 2026-10-28 17:20 [by::李哲] 选定自研 + 现成巡检引擎的组合方案。
- [x] 巡检项清单定稿 [owner::周敏] [priority::P2] [due::2026-10-30] [created::2026-10-15] <!-- id:t_demo2002 -->

## 试点门店 <!-- desc:8 家门店已跑通，问题集中在网络与培训 -->

- [x] 试点门店扫码巡检跑通 [owner::周敏] [priority::P0] [importance::高] [due::2026-11-20] [cycle::11月] [created::2026-11-02] <!-- id:t_demo2003 -->
  - 2026-11-20 19:05 [by::周敏] 8 家门店连续两周数据完整率 96%。
- [ ] 离线暂存与断点续传上线 [owner::李哲] [priority::P0] [importance::高] [due::2026-11-25] [created::2026-11-06] [focus::1] [focusColor::#FFEFE3] <!-- id:t_demo2004 -->
  - 2026-11-26 10:10 [by::李哲] 已完成弱网场景压测，等待发版窗口。
- [ ] 店长操作视频录制 [owner::陈曦] [priority::P2] [created::2026-11-10] [deps::t_demo2003] <!-- id:t_demo2005 -->

## 全区推广

- [ ] 全区 126 家门店排期上线 [owner::李哲] [priority::P1] [importance::中] [due::2026-12-10] [created::2026-11-21] [focus::1] [focusColor::#E3EEFF] <!-- id:t_demo2006 -->
  - 2026-11-26 16:40 [by::李哲] 已排完 9 个片区，本周先上 3 个片区。
- [ ] 巡检周报自动推送 [owner::周敏] [priority::P2] [due::2026-12-05] [created::2026-11-22] <!-- id:t_demo2007 -->
- [ ] 试点版本补丁 1.0.2 [priority::P2] [isVersion::1] [created::2026-11-24] <!-- id:t_demo2100 -->
  - [ ] BUG：地下二层门店扫码后偶现白屏 [importance::高] [version::t_demo2100] [created::2026-11-24] <!-- id:t_demo2101 -->
    - 2026-11-25 14:02 [by::李哲] 定位为弱网下图片上传超时未降级，已加兜底。
  - [ ] BUG：巡检项顺序与配置不一致 [importance::中] [version::t_demo2100] [created::2026-11-25] <!-- id:t_demo2102 -->
`;

const LEGACY = `---
wbs: 1
project: "旧客服系统下线"
code: "OPS-2025-011"
status: "已归档"
owner: 王伟
tags: [退役]
updated: "2026-11-18T15:00:00+08:00"
pageOrder: [intro, milestone]
---

<!-- description:start -->
老客服系统已完成数据迁移与域名切换，进入归档状态。
归档项目的任务与进展只读，只能修改项目信息——这条正好用来演示只读态。
<!-- description:end -->

# 旧客服系统下线

## 下线准备

- [x] 历史工单数据全量迁移 [owner::王伟] [priority::P0] [due::2026-10-31] [created::2026-10-08] <!-- id:t_demo3001 -->
  - 2026-10-31 22:15 [by::王伟] 迁移 412 万条工单，抽样校验一致。
- [x] 域名与证书切换 [owner::李哲] [priority::P1] [due::2026-11-10] [created::2026-10-20] <!-- id:t_demo3002 -->
- [x] 旧系统只读保留 30 天 [owner::王伟] [priority::P2] [due::2026-11-18] [created::2026-11-02] <!-- id:t_demo3003 -->
`;

const START = `// 演示站启动器：播种示例数据 → 确保前端产物 → 以单端口对外启动。
// 平台会注入 PORT，并把请求反代到 0.0.0.0:$PORT，所以这里强制绑 0.0.0.0。
import { cp, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SEED = path.join(ROOT, 'seed-data');
const DATA = path.join(ROOT, '.demo-data');

async function main() {
  // 每次启动重建数据：演示站不承诺持久化，刷新即回初始状态。
  await rm(DATA, { recursive: true, force: true });
  await mkdir(DATA, { recursive: true });
  await cp(SEED, DATA, { recursive: true });

  if (!existsSync(path.join(ROOT, '.wbs-config.json'))) {
    await cp(path.join(ROOT, 'demo-config.json'), path.join(ROOT, '.wbs-config.json'));
  }

  if (!existsSync(path.join(ROOT, 'web', 'dist', 'index.html'))) {
    console.log('[demo] 未找到前端产物，开始构建…');
    await run('npm', ['run', 'build']);
  }

  const child = spawn('npm', ['start'], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, HOST: '0.0.0.0', WBS_DATA_DIR: '.demo-data' },
    shell: process.platform === 'win32',
  });
  child.on('exit', (code) => process.exit(code ?? 0));
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: ROOT,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(cmd + ' 退出码 ' + code))));
  });
}

main().catch((error) => {
  console.error('[demo] 启动失败:', error);
  process.exit(1);
});
`;

const DEMO_IGNORE = `node_modules/
dist/
data/
.demo-data/
.wbs-config.json
*.log
`;

async function main() {
  if (existsSync(OUT)) await rm(OUT, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });

  for (const file of ROOT_FILES) {
    await cp(path.join(ROOT, file), path.join(OUT, file));
  }
  for (const [pkg, items] of PACKAGES) {
    await mkdir(path.join(OUT, pkg), { recursive: true });
    for (const item of items) {
      const from = path.join(ROOT, pkg, item);
      if (!existsSync(from)) continue;
      await cp(from, path.join(OUT, pkg, item), {
        recursive: true,
        filter: (src) => !src.includes(`${path.sep}node_modules`) && !src.includes(`${path.sep}dist`),
      });
    }
  }

  // 种子数据：复用仓库内置示例 + 两个虚构项目，绝不带真实项目。
  const seed = path.join(OUT, 'seed-data');
  await mkdir(path.join(seed, '项目归档'), { recursive: true });
  await cp(
    path.join(ROOT, 'examples', '语音系统建设项目.md'),
    path.join(seed, '语音系统建设项目.md'),
  );
  await writeFile(path.join(seed, '门店巡检数字化.md'), STORES, 'utf8');
  await writeFile(path.join(seed, '项目归档', '旧客服系统下线.md'), LEGACY, 'utf8');

  await writeFile(path.join(OUT, 'demo-config.json'), JSON.stringify(DEMO_CONFIG, null, 2) + '\n', 'utf8');
  await writeFile(path.join(OUT, 'start-demo.mjs'), START, 'utf8');
  await writeFile(path.join(OUT, '.gitignore'), DEMO_IGNORE, 'utf8');

  console.log('演示站已生成：' + path.relative(ROOT, OUT));
  console.log('本地自测：node deploy/demo/start-demo.mjs');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
