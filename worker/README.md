# medguide-tts · 按需语音代理（免费 Edge TTS 版）

用药说明站点是纯静态 GitHub Pages，不能把任何 API Key 放在前端。按需播报现在改用**免费的微软 Edge 在线朗读（Edge TTS）**，不再消耗 BreezeBlue 积分：

1. 前端点“听语音播报” → 按这条药/保健食品的实际说明文字（去掉固定开场与结尾）切成 ≤200 字的段；
2. 浏览器播放顺序：**原版小鲸鱼开场一句**（`audio/voice/open.mp3`）→ **Edge TTS 晓伊活泼女声**（`zh-CN-XiaoyiNeural`）逐段播报正文 → **原版小鲸鱼结尾**（药品 `audio/voice/end-drug.mp3` / 保健食品 `audio/voice/end-supplement.mp3`）；
3. 每段正文请求 `GET /tts?text=...&v=v1.31.26`；
4. Pages Function 用 Sec-MS-GEC v2 令牌连接微软 Edge 朗读 WebSocket（协议移植自开源 `node-edge-tts` 1.2.12），一边收音频帧一边流回浏览器；
5. 当前段播放时提前预取下一段，浏览器缓存 30 天；Edge TTS 暂时失败时前端自动回退到浏览器自带中文语音（优先选“晓伊”）。

不用为 8783 条药品批量预生成音频，只有真正被点击的药品才会实时合成，全程免费、不限条数。Edge TTS 是微软 Edge 浏览器“朗读”功能的在线接口，非官方开放 API，可能限流或变更，因此保留了浏览器朗读兜底。

## 部署

线上使用 **Cloudflare Pages Functions**（`worker/pages/_worker.js`，项目 `medguide-tts-pages`），不需要任何 Secret：

```powershell
cd D:\软件\实用工具\AI\Doubao\数据\用药说明-站点仓库\worker
npx wrangler pages deploy pages --project-name=medguide-tts-pages --branch=main --commit-dirty=true
```

线上地址是 `https://medguide-tts-pages.pages.dev`，已写在 `app.js` 的 `TTS_API_BASE`。
原因：`*.workers.dev` 在国内会被 DNS 污染直连失败，而 `*.pages.dev` 实测可直连。

`worker/src/index.js` 是 v1.31.25 的旧 BreezeBlue 代理版本，仅作历史备份，不再部署。

## 本地联调

`app.js` 在 localhost 下把 `TTS_API_BASE` 指向 `http://127.0.0.1:8787`；可以本地起一个同路径的代理/模拟服务，或直接把请求转发到线上 `https://medguide-tts-pages.pages.dev/tts`。

## 接口

- `GET /health`：返回 `{"ok":true,"engine":"edge-tts","voice":"zh-CN-XiaoyiNeural",...}`。
- `GET /tts?text=<≤1000字>&v=<版本>[&voice=...][&rate=+0%][&pitch=+0Hz]`：返回 `audio/mpeg` 流；响应头带 `X-TTS-Engine: edge-xiaoyi-v1`、`X-TTS-Voice`、`X-TTS-Cache: HIT|MISS`。
- 仅允许来自 `https://hangxi-12.github.io`、jsDelivr、本地 localhost 或没有 Origin/Referer 的自测请求。