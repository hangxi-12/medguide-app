# 用药说明 · GitHub Pages 版

这是患者端静态版，不依赖电脑、不需要填服务地址。
网页和数据都放在 GitHub 仓库里，药师批准新记录后更新 `data/drugs.json`，重新发布即可。

## 当前版本

v1.5：补上药盒实拍图和多品牌展示，详情页先看包装，再看说明书。
v1.6：朗读可随时停止，改用系统自然女声；有预生成语音时优先播放（可接大肥鱼音色）。

- 查药名：全名优先，支持品牌名、核心药名和国药准字。
- 说症状：按“症状 + 人群 + 持续时间”给出轻重判断、护理建议、药物类别和就医时机。
- 症状分诊不是诊断，也不开处方；儿童、孕妇、哺乳期、老人和急症信号会单独提示。
- 药库仍然只展示 `approved` 且 `demo=false` 的记录。
- 药盒图只显示记录里的 `image_front`；没有图就明确写“暂无药盒实拍图”，不用网图凑数。
- 同一个通用名有多个品牌时，结果页按品牌、厂家、规格、剂型逐条列出，并显示对应缩略图。

## 目录

```text
index.html
styles.css
app.js
manifest.webmanifest
sw.js
data/drugs.json
audio/drugs/
icons/
```

## 药库更新流程

1. 在项目里把药品记录状态改为 `approved`，并填写真实审核人、审核日期。
2. 运行导出脚本，只导出 `approved` 且非演示的记录：
   ```powershell
   node scripts\export-public-data.mjs
   ```
3. 把生成的 `data/drugs.json` 复制到本目录。
4. 药盒正面图放到 `images/drugs/<drug_id>/front.jpg`，并在记录里写 `image_front`：
   ```json
   "image_front": "images/drugs/DRUG001/front.jpg",
   "image_source": "药师实拍"
   ```
   没有真实图就留空，页面会显示“暂无药盒实拍图”，不要用网图或 AI 图代替。
5. 如果要让这条药使用预生成语音（例如大肥鱼音色），把音频放到
   `audio/drugs/<drug_id>.mp3`，并在记录里写：
   ```json
   "speech_audio": "audio/drugs/DRUG001.mp3"
   ```
   有 `speech_audio` 时页面优先播放它；没有时才用浏览器自然女声朗读。
   预生成语音必须基于已审核的说明书文本，不能改动文字内容。
6. 提交并推送，GitHub Pages 会自动更新。
7. 手机重新打开网页，或下拉刷新。

## 边界

- 只展示 `status=approved` 且 `demo=false` 的记录。
- `pending_review`、`rejected`、`expired` 不进入患者端。
- 急症、孕妇、儿童、加量减量、停药换药、药物同吃等问题先转人工或就医。
- 症状分诊是按规则做的安全分诊，不是 AI 诊断；不推荐处方药，不给剂量。
- 自动 OCR 还没接入；拍照后需要手动核对药名。
- 当前药库没有已审核记录，真实药品查询会返回“暂时没有可靠说明”；症状分诊不受药库条数影响。

