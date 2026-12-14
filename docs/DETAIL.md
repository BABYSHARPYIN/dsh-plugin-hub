# PLUGIN HUB

Apple / App Store 启发的插件发现与管理界面。大标题、分段导航、独立搜索区和响应式卡片，保留原有社区目录与安装流程。包名和 API 标识不变。

本版界面保持原有中文，「简介语言」独立切换中文／英文目录描述。社区插件不代表官方安全审核，安装前请查看来源。

在左侧栏打开一个插件市场页面，浏览 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 维护的社区目录，并一眼看到每个插件长什么样。

## 卡片上的截图

目录内容持续更新，部分插件自带预览图。有图的插件，卡片上方会显示第一张截图：

- 一张 `16:9` 缩略图，`object-fit: cover`，位于卡片上方；卡片网格随宿主面板宽度重排。
- 右下角 `+N` 表示这个插件还有几张。
- 没有截图的插件不创建预览区域，卡片直接展示图标、名称和文字内容。

## 点开看大图

点缩略图进入居中的模态查看器：

- `←` / `→` 键或按钮切换这个插件的全部截图。
- 原生 modal dialog 管理焦点和背景隔离；`Esc`、点弹层留白、或「关闭」退出，焦点回到原触发按钮。截图加载失败时显示文字提示。
- 查看器里带「详情页 ↗」，直接跳到目录站点的插件详情页。

## 图片怎么加载

页面不直接连 `raw.githubusercontent.com`，而是走 Host 的 `/dsh-plugin-market/image?url=` 路由：

- **只允许白名单域名**：`raw.githubusercontent.com`、`github.com`、`camo.githubusercontent.com`，其它一律 400。这个路由不会变成任意 URL 的抓取器。
- **只回图片**：按首字节嗅探类型（PNG/JPEG/GIF/WebP/SVG），不是 `image/*` 就拒绝，所以重定向到 HTML 页面也无法拿来读网页。
- **重定向也受白名单约束**：跟随跳转时会再校验落点主机（额外允许 `cdn.jsdelivr.net`、`fastly.jsdelivr.net`、`objects.githubusercontent.com`），否则一个可达主机就能把路由跳到任意地址。
- **镜像优先**：先把 `raw.githubusercontent.com/<owner>/<repo>/<ref>/<path>` 改写成 jsDelivr 的 `/gh/<owner>/<repo>@<ref>/<path>`，失败才回落到 GitHub 直连。这条网络到 GitHub 常被限速——240 KB 要 30 秒以上——而同一文件走 CDN 约 9 秒。缓存键始终是原始 URL，命中镜像或直连共用一条记录。
- **Host 侧缓存**：最多 240 张、每张 6 小时，命中直接回内存里的字节；失败才记 10 分钟（且只有全部候选都失败才算失败），避免坏链接每次渲染都重试。
- **超时与体积上限**：单次尝试 25 秒、12 MiB。多次尝试按顺序进行、首个成功即停，所以这是上限而非固定等待。

## 目录从哪来

目录文本与截图来自 npm 上的 `dsh-plugin-catalog` 包（22 MB 的 `plugins.json`）。选它而不是站点或 CDN，是因为在构建这个版本所用的网络上，站点要 60 秒、jsDelivr 要 120 秒，而 registry tarball 约 5 秒。抓取失败时会按 站点 → 镜像 → CDN → npm 镜像 的顺序回退，全部失败则继续用本地缓存。

缓存 1 小时；过期后先显示本地内容并在后台刷新，「刷新目录」立即重读。

## 安装

装插件走 `POST /dsh-plugin-market/install`：先向 registry 确认 `latest` 的确切版本再安装，装完核对落盘版本，不会因为范围写法悄悄装成旧版。装完后点「重载 profile」通过 HMR 生效；没有 HMR 的 profile 需要重启。

## 请求防护

三个路由都跑在自己的路径上（不经 `/api` 的会话通道），所以每个请求都自带同源检查：`Sec-Fetch-Site: cross-site` 或 `Origin` 与 `Host` 不符一律 403；安装与重载还要求 `Content-Type: application/json`。
