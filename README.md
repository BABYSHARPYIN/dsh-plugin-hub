# PLUGIN HUB

为 Harness 发现好工具。左侧栏浏览 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 社区目录，搜索、安装与管理插件。

## 产品截图

![PLUGIN HUB 实际界面：搜索、分类筛选、安装状态与紧凑插件卡片](docs/images/plugin-hub-overview.webp)

*DSH 0.3.0-rc.1 中的真实运行截图，拍摄于 2026-12-14；仅裁去私人会话侧栏，未合成界面。目录内容和数量会随更新变化，图中第三方插件不代表本项目背书。*

## 功能

- Apple / App Store 启发的留白、大标题、分段范围选择与圆角卡片网格；不使用 Apple 商标或外部字体。
- 大搜索框、分类／排序／安装状态筛选；「简介 · 中文 / EN」只切换目录简介语言，界面保留原有中文。
- 自适应宿主面板宽度，颜色来自 DSH 明暗主题 token，支持减少动态效果与可见键盘焦点。
- 截图预览、失败回退与原生 modal 查看器；方向键切图、Esc 关闭、焦点返回。
- 加载骨架、错误重试、安装／卸载反馈；卸载确认不可用时安全取消。
- 紧凑卡片：最小列宽 240px、间距 12px，截图最高 112px，简介最多三行。
- **无限滚动**：距离列表底部约 600px 时自动加载下一批，每批最多 100 个，无需手动翻页。请求中避免重复加载；失败后保留已有结果并提供重试，到底时显示完成提示。

## 安装

需要 Node.js >= 22.19。声明支持 DSH `>=0.1.5-rc.1 <0.3.0 || ^0.3.0-rc.1`；当前开发环境为 0.3.0-rc.1，未对全部历史版本逐一验收。

```bash
git clone https://github.com/BABYSHARPYIN/dsh-plugin-hub.git
cd dsh-plugin-hub
```

然后在 DSH 对话中要求安装本地 bundle：

```text
请安装插件包 link:/你的绝对路径/dsh-plugin-hub 并启用。
```

将路径替换为刚刚克隆的目录。插件无第三方运行时依赖，无需单独构建。请由 DSH 插件管理器完成安装，不要手动修改 profile 配置。GitHub Release 同时提供可下载的插件源码包；本项目尚未发布到 npm。

## 使用

左侧栏点「PLUGIN HUB」→ 浏览／搜索／筛选 → 点卡片缩略图查看截图 → 点「安装」。安装完成后点击「重载 profile」；不能热加载的模块仍需重启 DSH。

「目录来源」中可查看目录地址与缓存时间；「刷新目录」跳过缓存重新获取。

安装前请核对插件来源与所需权限。社区目录并不代表官方审计或安全背书。

## 保持兼容

基于 [`@99galaxy/dsh-plugin-market@1.2.2`](https://github.com/99galaxy/dsh-plugin-market) 的界面与安装流程，延续截图 fork 的数据字段和 Host 白名单图片代理。为兼容已有安装，包名仍为 `dsh-plugin-market-shots`，路由和槽位仍为 `dsh-plugin-market`；仓库名不改变这些标识。详见 [说明](docs/DETAIL.md)。本项目为社区派生版本，并非 DSH 官方插件市场。

## 自检

```bash
npm run check
npm test
# 可选：对正在运行且允许访问的 Host 做图片代理检查
node tools/test-image-fetch.mjs http://127.0.0.1:YOUR_PORT
```

测试覆盖源码约束、真实请求回调与滚动观察器生命周期，**不是浏览器视觉验证**。图片检查需要实际 Host 路由可访问；若返回 401，应先正常登录，不要绕过认证。尚未完成当前 GUI 的浏览器滚动、明暗主题和键盘交互验收。长时间浏览会保留已加载卡片，目前未实现虚拟列表。

## 开源许可

[MIT License](LICENSE)。保留上游 `dsh-plugin-market contributors` 版权声明；本项目的改动同样以 MIT 开源。上游与目录来源见 [第三方说明](THIRD_PARTY_NOTICES.md)。目录中的插件、图标和截图归各自作者所有，不因本仓库使用 MIT 而改变授权。
