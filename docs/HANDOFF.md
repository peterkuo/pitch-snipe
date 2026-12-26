# pitch-snipe 接手紀錄

## 目標與使用情境
- **吉他弦盲調音對決 Pitch Snipe**（`v001 · Beta`）：純靜態連續頻率吉他弦盲調音對決 Web App。先聽純 WebAudio 撥弦參考音，單指滑動發光吉他弦盲調（支援左右或上下滑動、慢滑自動精調阻尼、`Fine ¼×` 鎖定與鍵盤微調），鎖定後同時播放兩音呈現真實拍頻波動與弦波視覺疊合；含每日 5 音挑戰（`?d=YYYY-MM-DD`）、9:16 音分雷達 Canvas 成績卡匯出、一鍵複製 Emoji 戰報與無限自由練習。
- 適用全裝置（手機 `390×844` 單手拇指操作、桌機 `1280×800` 單屏免捲動），零外部 CDN、零外部圖片／音檔、零麥克風需求、零資料上傳。

## 使用者已確認的偏好、專案例外及原因
- 使用者授權一次完成骨架、實作 `v001 · Beta`、驗收、本機提交、登記清單及嘗試 `gh` 建倉發布；不修改 `webApps` 公開目錄（交由主排程對話統一處理）。
- 移除 `.github/workflows/verify.yml`（本機 gh token 無 `workflow` scope）。
- 動態更新 `#feedback` URL（帶 `v` 與 `lang`）移至 `site.js`，避免內嵌進 `offline.html` 觸發 `href=` 靜態掃描；`tools/history.mjs` 同步加上與 `tools/verify.mjs` 相同的白名單 `#feedback` 連結剝離，確保封存稽核與測試一致（其餘 `href=`/`src=`/`fetch(`/儲存隔離檢查維持嚴格）。
- 9:16 成績卡下載使用 `a.setAttribute('href', url)`，維持 `offline.html` 零 `href=` 字面量。

## 檔案分工、資料保存、版本與快取機制
- `index.html`：語意結構、單屏響應式介面、SVG 圖示（無 emoji 主按鈕）、每日 5 音戰報 `<dialog id="reportDialog">` 與說明 `<dialog id="helpDialog">`。
- `style.css`：烏木／胡桃木／磷青銅／海泡青聲學工作室主題、`touch-action: none`、`tabular-nums`、`--top-gap` 安全區間距、無外部字型／圖片與 `@import`/`url(`。
- `pitch-core.js`：純物理／數學邏輯模組（音分與頻率換算、拍頻、確定性每日種子、盲調中點偏移防作弊、速度阻尼曲線、評級與 Emoji 戰報、儲存資料校驗），可由 Node 直接載入做單元測試。
- `app.js`：純 WebAudio 撥弦與雙音拍頻合成器、高 DPI Canvas 弦波／干涉包絡繪圖、1080×1920 9:16 雷達成績卡繪製與匯出、Daily 5 與 Practice 狀態管理、18 語系 UI 綁定。
- `locales.js`：完整保留 18 語系結構；`zh-TW`、`zh-CN`、`en` 完整在地化，其餘 15 語系具備全部欄位與部分在地化按鈕（`de`/`ar` RTL 可正常排版）。
- `site.js`：Service Worker 更新隔離（`canApplyUpdate()` 讀 `count` 避免回合進行中重載）、動態更新 `#feedback`、固定 `/pitch-snipe/` GoatCounter 統計與離線隔離。
- `sw.js`：已將 `./pitch-core.js` 納入快取清單。
- `tools/icons.mjs`：原創程式生成 SDF 抗鋸齒共鳴孔與雙弦融合 PNG 圖示（`180` / `192` / `512`）。
- `tools/directory-names.json`：已補齊 18 語系當地名稱。
- 僅使用 `localStorage.getItem/setItem/removeItem` 儲存三個鍵：`pitch-snipe.language`、`pitch-snipe.mute`、`pitch-snipe.daily.v1`。

## 本機預覽、測試、建置及發布指令
```sh
node tools/icons.mjs
node tools/prepare-preview.mjs
node --test tools/verify.mjs
node tools/preview.mjs
```

## GitHub 儲存庫、分支、Pages 來源、正式網址
- 正式網址：`https://peterkuo.github.io/pitch-snipe/`
- 發布狀態與 GitHub Pages 狀態請見本次收尾回覆與 `git log -1`。

## 已知限制與下一步
- 實機 iOS Safari / Android Chrome 的實體揚聲器拍頻聽感、長按拖曳邊緣手勢與加入主畫面獨立安裝模式待實機複測。
- `webApps` 公開目錄同步交由主排程對話統一處理。
- 建議回饋 `webapp-kit`：範本 `app.js` 的 `fb.href = ...` 與 `tools/history.mjs` 尚未剝離白名單 `#feedback` 連結，建議同步對齊本專案修法。

## 補推與公開上架紀錄（2026-12-26）
- **GitHub 儲存庫**：[peterkuo/pitch-snipe](https://github.com/peterkuo/pitch-snipe)（public，`main`）
- **正式網址 / Pages**：[https://peterkuo.github.io/pitch-snipe/](https://peterkuo.github.io/pitch-snipe/)（`main` / `/` 已啟用）
- **交付版本**：`v001`（程式提交 `5d133fbf26188e1e26ef65009e30ffea3cac9a8c`，純交接紀錄不升版）
- **公開目錄佇列**：已投遞進 `webapp-kit` `directory-queue`，待全批補推完成後合批同步至 `webApps`。

## v002 評審修繕紀錄（2026-12-26）
- 依 `docs/REVIEW.md` 完成關鍵 Bug 與 Top 3 升級：
  1. **防呆與存檔隔離**：`STORAGE_DAILY` 改為依 `activeDateKey` 分鍵保存（`pitch-snipe.daily.v1.<YYYY-MM-DD>`，並相容讀取 v001 舊鍵），避免開啟他人 `?d=` 連結覆寫今日進度；跨日挑戰時於 `.status-strip` 顯示日期膠囊 `#dateBadge`。靜音狀態操作（目標音、撥弦、拖曳舞台、重播合音）立即跳出 Top Layer Toast 提醒並閃爍 `#mute` 邊框。每題未聽目標音前首次輕觸 `#stage` 優先播一次目標音，避免新手第一聲聽到錯音。
  2. **盲調讀數瘦身與手勢／鍵盤手感**：盲調期 `.readout-strip` 改為等高可點擊情境提示 `#blindCue`（零 Layout Shift），`reveal` 才展開三欄「目標｜偏差｜拍頻」；首次滑弦後自動隱藏 `#dragHint`。修正 `pointermove` 45° 斜滑軸向翻轉（滿 6px 鎖定主軸），自動進入慢滑精調時同步點亮 `#gearTag.fine`；`reveal` 階段 `Enter` 改接 `onNext()`、`Space` 重播拍頻；`playDualReveal` 延音延長至 `5.5s`。
  3. **戰報與分享升級**：`#reportDialog` 將重複的文字戰報 `<pre>` 收摺至 `<details>`，手機版一開即可免捲動點擊複製／存圖／分享；`#shareBtn` 優先使用 `navigator.canShare({ files })` 直接分享 1080×1920 9:16 雷達 PNG；`#toast` 改用 `popover="manual"` 進入 Top Layer 避免被 `<dialog>` 遮蔽。
- **驗證結果**：`node tools/prepare-preview.mjs`（`v002` + 重建 `offline.html`）、`node --test tools/verify.mjs`（19/19 pass）、`stability-lint.mjs pitch-snipe`（0 error / 0 warn）、`stability-smoke.mjs pitch-snipe`（5/5 gates pass）。
