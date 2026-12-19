# medguide-tts · 按需语音代理

用药说明站点是纯静态 GitHub Pages，不能放 BreezeBlue 的 API Key。这个 Worker 就是其他 App 常用的那套做法：

1. 前端点“听语音播报” → 把这条药的播报稿按句切成 ≤800 字的段；
2. 浏览器请求 `GET /tts?text=...&v=v1.31.25`；
3. Worker 用服务端 Secret `BREEZE_API_KEY` 调 BreezeBlue 流式接口（小鲸鱼音色 `voc_8yud7hz7c9q2`）；
4. BreezeBlue 一边合成，Worker 一边把 MP3 流回浏览器，首包约 3 秒就能开口；
5. 同时按文本哈希写入 Cloudflare 边缘缓存与浏览器缓存，第二次任何人听同一条都是秒开、不再扣积分。

不用为 8783 条药品批量预生成音频，只有真正被点击的药品才会调用一次合成。

## 部署

实际线上使用 **Cloudflare Pages Functions**（`worker/pages/_worker.js`，项目 `medguide-tts-pages`）：

```powershell
cd D:\软件\实用工具\AI\Doubao\数据\用药说明-站点仓库\worker
npx wrangler login
npx wrangler pages secret put BREEZE_API_KEY --project-name=medguide-tts-pages
npx wrangler pages deploy pages --project-name=medguide-tts-pages --branch=main --commit-dirty=true
```

线上地址是 `https://medguide-tts-pages.pages.dev`，已写在 `app.js` 的 `TTS_API_BASE`。
原因：`*.workers.dev` 在国内会被 DNS 污染直连失败，而 `*.pages.dev` 实测可直连。

同逻辑的 Worker 版本也保留在 `worker/src/index.js`，部署命令为 `npx wrangler deploy`（生成 `https://medguide-tts.hangxi12.workers.dev`，国内访问需自定义域名）。

## 本地联调

```powershell
# worker/.dev.vars 写入（不要提交到 git）
# BREEZE_API_KEY=brz_xxx
npx wrangler dev --port 8787
```

然后浏览器打开 `http://127.0.0.1:8787/health` 应返回 `{"ok":true,"configured":true,...}`。

## 接口

- `GET /health`：返回是否已配置密钥。
- `GET /tts?text=<≤1000字>&v=<版本>`：返回 `audio/mpeg` 流；命中缓存时响应头带 `X-TTS-Cache: HIT`，否则 `MISS`。
- 仅允许来自 `https://hangxi-12.github.io`、本地 localhost 或没有 Origin/Referer 的自测请求。