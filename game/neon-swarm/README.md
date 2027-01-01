# Neon Swarm / 公开首页小游戏

本目录基于 [Aadarsha Thapa Magar 的 Neon Swarm](https://github.com/077bei002aadarsha-blip/neon-swarm/tree/0bc3ddf6a15008bc64dc06a469342d5ed2f1e955)，固定提交 `0bc3ddf6a15008bc64dc06a469342d5ed2f1e955`。[MIT 许可证](LICENSE)随源码和实际发送的 HTML 分发。没有第三方引擎、音乐、媒体文件、在线字体或 SDK。

- 打开首页后点击开始，选颜色，再进入战场。桌面使用 WASD、方向键或鼠标拖动；手机单指拖动，松手停止。自动攻击，击败怪物、收集掉落、应对首领。P 或右上角按钮暂停。
- 相比上游：移除广告/平台 SDK、网络字体、音频和持久化；外观、最高分仅保留在本次打开的页面内。改进虚拟摇杆的鼠标与触屏支持，增加中文操作提示，移动端适配安全区域。
- `npm run build:ui` 同时从本地源打包独立的游戏 HTML，并将实际 JS/CSS 的 SHA-256 写入**仅游戏使用的** CSP。根页面不载入脚本，没有后台链接。子文档由 iframe 与 HTTP CSP 双重限制为不透明来源；即使直接打开游戏子路径也无法获得该站的数据访问权。没有外部请求、数据上报或数据库写入。
- `npm test` 测试 HTTP 边界；`AAG_BROWSER=/path/to/chromium node --test test/public-game.e2e.mjs` 在 Chromium 中以桌面、390px 和 320px 真实指针/触屏验证开局、走位、自动攻击、连击、掉落、首领、暂停和重新开始、沙箱与网络隔离。已明确请求的独立 Cloudflare 预览也实际运行同一测试，不连接正式域名。自动战斗验收仅在测试浏览器内固定随机源、提高生命值并缩短收集掉落的距离，实际游戏逻辑与这些测试夹具无关。
