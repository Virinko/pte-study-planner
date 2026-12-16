# PTE 备考进度调度器

一个记录 PTE 备考进度、计算每日任务的应用。生产环境的云端进度是唯一权威；浏览器保留运行中的计时、待确认操作和供人工核对的历史草稿。

## 功能

- Vue 3 + TypeScript + Vite 单页应用
- 本地开发使用 localStorage 保存测试进度，生产环境从 Cloudflare D1 拉取进度
- Cloudflare Pages Functions 按云端修订号保存每次修改，过期页面无法覆盖较新的云端进度
- 访问密码由 Cloudflare Pages Secret `APP_PASSWORD` 提供，前端不写死密码
- 使用单一备考总计划，可安排多个模考日
- 数量型任务可手动开启错题轮刷，背诵型任务继续按篇目与熟悉度记录
- 自动计算当前任务或当前轮的今日建议量和整体进度

## 本地开发

```bash
npm install
npm run dev
```

## 构建

```bash
npm run build
```

## Cloudflare Pages 部署

Cloudflare Pages 连接 GitHub `main` 分支后自动部署。项目使用根路径部署，`vite.config.ts` 中保持 `base: '/'` 或不设置 `base`。

Cloudflare Pages 项目需要配置：

- D1 database：`pte_progress_db`，binding name：`PROGRESS_DB`
- KV namespace：`PTE_PROGRESS`，binding name：`PROGRESS_KV`，仅供迁移校验和旧数据备份
- Secret：`APP_PASSWORD`
- Text variable：`MIGRATION_SHA256`，切换前从最终 KV 导出文件计算 SHA-256；只有 KV 原始内容与此值完全一致时才导入 D1

Pages Functions 接口位于 `functions/api/progress.js`，前端只通过 `/api/progress` 读写进度。旧版页面提交的整份进度会被拒绝。首次迁移后保留 KV 不再写入。

## 后台同步

- 操作先写入浏览器本地暂存区，IndexedDB 事务提交后清理对应暂存项。点击同步状态可查看记录、重试或下载备份。清除网站数据会删除尚未同步的操作。
- 题量加减停点 800 毫秒后成批提交，各次点击保留独立编号。计时、番茄钟、答案和其他编辑按顺序后台提交。临时网络失败按 1、3、10、30 秒退避，之后每 30 秒重试。页面关闭时暂停。
- 刷新或重连后先读取 D1 数据及操作回执。已确认的操作不会重放。只自动处理当日且仍适用的操作，跨日期、任务重置或内容冲突的记录保留在同步详情中，人工核对后才能移除。旧版整份草稿只用于人工恢复。
- 前端和 Pages Functions 需一起发布。沿用现有 D1 表及绑定。使用 Node.js 22.18 或更新的 22.x 执行 `npm test`，同步测试通过模拟 IndexedDB 和内存 SQLite 运行，不访问生产数据。
