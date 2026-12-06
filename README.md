# 用药说明 · GitHub Pages 版

这是患者端静态版，不依赖电脑、不需要填服务地址。
网页和数据都放在 GitHub 仓库里，药师批准新记录后更新 `data/drugs.json`，重新发布即可。

## 目录

```text
index.html
styles.css
app.js
manifest.webmanifest
sw.js
data/drugs.json
icons/
```

## 药库更新流程

1. 在项目里把药品记录状态改为 `approved`，并填写真实审核人、审核日期。
2. 运行导出脚本，只导出 `approved` 且非演示的记录：
   ```powershell
   node scripts\export-public-data.mjs
   ```
3. 把生成的 `data/drugs.json` 复制到本目录。
4. 提交并推送，GitHub Pages 会自动更新。
5. 手机重新打开网页，或下拉刷新。

## 边界

- 只展示 `status=approved` 且 `demo=false` 的记录。
- `pending_review`、`rejected`、`expired` 不进入患者端。
- 急症、孕妇、儿童、加量减量、停药换药、药物同吃等问题先转人工或就医。
- 自动 OCR 还没接入；拍照后需要手动核对药名。
- 当前药库没有已审核记录，真实查询会返回“暂时没有可靠说明”。
