# TDQT · TalkDuo Quantitative Trading

TDQT 是一个本地运行的股票、场外基金行情分析与交易记录管理工具，提供行情图表、自选管理、模拟交易、真实交易记录导入导出、AI 图表问答与提醒等功能。

> 本项目仅用于学习与个人记录，所有信息仅供参考，不构成任何投资建议。

## 实例图

### 行情与 K 线图

![行情与 K 线图](docs/screenshots/market.png)

### 真实交易：图片/文档导入、持仓与历史

![真实交易](docs/screenshots/trading-real.png)

### 模拟交易

![模拟交易](docs/screenshots/trading-sim.png)

### 场外基金净值与买入标记

![场外基金](docs/screenshots/fund-chart.png)

## 功能特性

- **行情分析**：支持 A 股、港股、场外基金自选；分时、五日、日 K、周 K、月 K；MA、成交量、MACD 等指标与盘口展示。
- **场外基金**：基金净值走势、区间统计、历史回撤、基金检索与自选；净值曲线支持买入标记。
- **模拟交易**：股票与场外基金独立模拟账户；股票挂单随机撮合与集合竞价、佣金规则；基金 T+1 净值确认、FIFO 阶梯赎回费。
- **真实交易记录**：
  - 股票/基金成交截图统一上传，AI 自动判断类型并识别——先预览、可手动修正，确认后锁定写入；
  - 支持 Excel 导入导出（全部导出或勾选导出），导入同样走预览确认流程；
  - 基金按 15:00 规则匹配确认日净值、内扣申购费估算份额，C 类份额默认 0 申购费；
  - 导入订单自动加入自选，并在行情图表标记买入时间与确认时间；
  - 支持持仓删除，历史交易记录与持仓同栏切换。
- **图表与提醒**：K 线/分时/基金净值图买卖点标记、价格预警、AI 图表分析会话。
- **设置与数据源**：行情源优先级与启停、刷新频率、AI 接口配置；模拟与真实交易数据完全隔离存储。

## 技术栈

- 前端：React 19 + TypeScript + Vite + lightweight-charts
- 后端：Fastify + TypeScript + Node.js 内置 `node:sqlite`
- 数据：AkShare Python Worker（场外基金数据）
- 桌面端：Electron

## 本地运行

要求 Node.js 22+（支持 `node:sqlite`）与 Python 3（用于 AkShare）。

```bash
npm install
npm run dev:server   # 默认监听 3000，可通过 PORT 指定
npm run dev:web      # 默认 http://127.0.0.1:5173
```

生产构建：

```bash
npm run build
PORT=3010 node server/dist/index.js
```

访问 `http://127.0.0.1:3010`。

需要配置图像识别 AI 模型时，在应用「设置」页填写支持视觉的 OpenAI 兼容接口地址、API Key 与模型名称。

## Windows 安装包

Windows x64 安装包可在 GitHub Releases 下载：

- [下载最新版 TDQT 安装包](https://github.com/talkduo/tdqt/releases/latest)

## 目录结构

```text
server/                Fastify 服务端、SQLite 迁移、基金 Python Worker
web/                   React 前端与图表、交易页面
docs/screenshots/      README 实例图
```

## 开源项目声明

感谢以下开源项目（本项目使用了它们的代码、库或运行时）：

| 开源项目 | 用途 | 许可证 |
| --- | --- | --- |
| [React](https://github.com/facebook/react) / [React DOM](https://github.com/facebook/react) | 前端界面框架 | MIT |
| [Vite](https://github.com/vitejs/vite) | 前端构建与开发服务器 | MIT |
| [TypeScript](https://github.com/microsoft/TypeScript) | 前后端类型系统 | Apache-2.0 |
| [lightweight-charts](https://github.com/tradingview/lightweight-charts) | K 线、分时与基金净值图表 | Apache-2.0 |
| [marked](https://github.com/markedjs/marked) | Markdown 渲染（AI 回复） | MIT |
| [DOMPurify](https://github.com/cure53/DOMPurify) | HTML 内容安全过滤 | MPL-2.0 OR Apache-2.0 |
| [SheetJS xlsx](https://github.com/SheetJS/sheetjs) | 交易记录 Excel 导入导出 | Apache-2.0 |
| [Fastify](https://github.com/fastify/fastify) / [@fastify/static](https://github.com/fastify/fastify-static) | 后端 HTTP 服务与静态资源托管 | MIT |
| [Nodemailer](https://github.com/nodemailer/nodemailer) | 邮件提醒发送 | MIT-0 |
| [stock-api](https://github.com/1zilc/stock-api) | 股票与行情数据接口 | MIT |
| [tsx](https://github.com/privatenumber/tsx) | TypeScript 运行与开发监听 | MIT |
| [Electron](https://github.com/electron/electron) | 桌面端运行时 | MIT |
| [electron-builder](https://github.com/electron-userland/electron-builder) | 桌面端安装包构建 | MIT |
| [Node.js](https://github.com/nodejs/node) | 服务端运行时与内置 SQLite | MIT |
| [Python](https://github.com/python/cpython) | 基金数据 Worker 运行时 | PSF-2.0 |
| [AkShare](https://github.com/akfamily/akshare) | 场外基金公开数据获取 | MIT |

各依赖的完整许可证文本随其源码仓库或发布包提供；使用、分发本项目时请同时遵守上述开源项目的许可证要求。

## 许可证

本项目基于 [MIT License](LICENSE) 开源。

## 免责声明

本项目与任何券商、基金销售平台无关，不提供真实交易接口。真实交易数据由用户手动记录或从截图/表格识别导入，仅保存在本地数据库中；行情数据来自公开接口，可能存在延迟或缺失。
