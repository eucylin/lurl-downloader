# CLAUDE.md — AI 開發筆記

## 專案概述

lurl.cc / myppt.cc 影片下載工具。用 Python 從 lurl.cc 和 myppt.cc 頁面提取並下載影片。兩個網站使用同一套系統，頁面結構幾乎一致。

## 技術堆疊

- Python 3.11+
- requests + BeautifulSoup4（Phase 1 簡單 HTTP）
- Playwright + Chromium（Phase 2/3 瀏覽器自動化）

## 關鍵檔案

- `download.py` — 唯一的程式檔案，包含所有邏輯
- `downloads/` — 影片下載目錄（已 gitignore）

## 頁面結構（lurl.cc / myppt.cc 共用）

- 使用 Video.js 播放器
- 影片 URL 在 `<video>` 標籤內的 `<source>` 元素
- 選擇器優先順序：`.vjs-tech source` > `#video source` > `video source` > `video[src]`
- 部分頁面有年齡驗證對話框 `#Modal_over18years`（確認按鈕 `button#confirmOver18`，文字：「我已年滿18歲」）
- 部分頁面有密碼保護（lurl: `input#password`，myppt: `input#pasahaicsword`）
- myppt.cc 密碼欄位旁有一個誘餌欄位 `input#myppt_fuck`，不要填它
- myppt.cc 有額外影片元素 `#my_video_html5_api`
- 密碼提交按鈕在 `<form>` 內，lurl 文字為「立即解密」，myppt 為「送出」（2026-11 確認）
- 頁面下方「其他資訊」會寫「檔案類型：影片 / 圖片」
- 不存在的短網址會被導到 `/expired.html`；lurl 過期的短網址會先回 200，再由 `<head>` 的 inline script 用 JS 轉到 `/news.html?article=N`（N 隨機）

### 密碼解鎖後轉到 lurlcdn.cc（lurl.cc，2026-11）

- 密碼頁的 inline script 有 `var lurl_d_url = "/d/短碼"`（後台開關沒開或已過期時是空字串）
- 送出密碼是 AJAX `POST /session.php`。成功後依情況二選一：直接把內容塞進 `#unlock_content`（不換頁），或 `location.replace(lurl_d_url)` 換頁
- 換頁流程：`lurl.cc/d/短碼` → 302 → `lurlcdn.cc/d/短碼?k=<token>` → 頁面再用 `history.replaceState` 把網址改成 `lurlcdn.cc/d/短碼`
- 未解鎖時 `lurl.cc/d/短碼` 302 回 `/短碼`，`lurlcdn.cc/d/短碼` 302 回 `https://lurl.cc/短碼`；`lurlcdn.cc` 其他路徑一律 301 回 `lurl.cc`
- `mypptcdn.cc` 也存在（301 回 `myppt.cc`），但 myppt 目前沒有 `/d/` 路徑（`myppt.cc/d/X` 會被當成不存在的短碼）
- 媒體 CDN 接受 `lurlcdn.cc` 的 Referer
- UserScript 的 `@match` 必須包含 `lurlcdn.cc`，否則解鎖後的內容頁不會執行腳本；檔名用的短碼要跳過路徑開頭的 `d`

### 圖片貼文（lurl.cc）

- 圖片不是 `<img>`，而是 `/js/canvas_img.js` 的 `canvas_img('原圖網址', 'canvas_1', '0')` 載入原圖後，縮到最大 1024px 畫在 `<canvas id="canvas_N">` 上
- 原圖網址可從 inline script 的 `canvas_img('...')` 依序取出，`<head>` 的 `<link rel="preload" as="image">` 也有一份
- 原圖放在 `lurl5.lurl.cc`、`lurl6.lurl.cc`、`r2lurls.lurl.cc` 等子網域，解析度約為 canvas 的 3 倍

### 圖片貼文（myppt.cc，2026-12 確認）

- 原圖網址不在 HTML 裡：頁面用 AJAX 取得網址後，以 `new Image()` 載入並畫到 `<canvas>`（`/js/ajax_vi.js`、`/js/img2_view.js`）
- 多張：`mimg_load(網域, token)` → `POST /js/ajax_url2.php` → `{"type":"SUCCESS","urls":[...]}`，畫在 `#mimg_list canvas.mimg_canvas`
- 單張：`ghfjtkjvf_img(網域, token)` → `POST /js/ajax_url.php` → `url`，畫在 `canvas#canvas`（只用模擬頁測過，尚未用實際頁面驗證）
- 原圖放在 `mplimit.myppt.cc`、`mplimit2.myppt.cc`、`mpr9.myppt.cc`、`mpr10.myppt.cc` 等子網域
- UserScript 用 `PerformanceObserver`（resource）取得已載入的原圖網址，不依賴網站混淆過的函式名稱
- 多張圖的 `startTime` 會相同，載入紀錄的順序不可靠，所以再重送一次 `ajax_url2.php` 取得順序（參數名 `yapbjzrlos`、`bvmivporym` 是混淆名稱，網站可能會改；失敗時退回載入順序，仍可下載）

### 右鍵／拖曳封鎖（兩站共用）

- `/js/disable_keys.js` 設定 `document.oncontextmenu`、`document.ondragstart`，並攔截 F12、Ctrl+Shift+I/J、Ctrl+U；GTM 另外用 `addEventListener` 再擋一次
- `/js/debugger-min.js` 是防開發者工具的 debugger 陷阱
- UserScript 在 `window` 的 capture 階段對 `contextmenu`、`dragstart` 呼叫 `stopImmediatePropagation()`，網站的處理器就不會執行
- 密碼通常是上傳日期的 MMDD，但不一定（有例外）
- 日期從 `div.col-sm-12 span.login_span` 提取，格式 `YYYY-MM-DD`

## 已知問題與踩坑紀錄

### Cloudflare Turnstile 防護

- **問題**：Playwright headless 模式會被 Cloudflare 偵測為自動化瀏覽器，頁面完全無法載入（0 個按鈕、無 form、無 input）
- **解法**：必須使用 `headless=False` + 以下反偵測設定：
  ```python
  browser = p.chromium.launch(
      headless=False,
      args=["--disable-blink-features=AutomationControlled"],
  )
  page.add_init_script(
      'Object.defineProperty(navigator, "webdriver", {get: () => undefined})'
  )
  ```

### Google 插頁廣告擋住所有點擊（2026-11）

- **問題**：lurl.cc 頁面載入後會跳出全頁 Google 插頁廣告 `#ats-interstitial-root`，蓋在年齡驗證視窗上。Playwright 的 `click()` 被攔截，等 30 秒逾時；原本的 `except Exception: pass` 把錯誤吞掉，最後只看到「無法取得影片 URL」
- **特性**：不是每次都會出現（myppt.cc 也可能出現），所以會造成時好時壞
- **解法**：點擊前先呼叫 `remove_ad_overlays()` 用 JS 移除 `AD_OVERLAY_SELECTORS` 裡的元素；所有點擊改走 `safe_click()`，被攔截時改用 `el.click()` 直接觸發。例外一律印出來，不要靜默吞掉

### `wait_for_selector` 等不到 `<source>`

- **問題**：`wait_for_selector` 預設 `state="visible"`，但 `<source>` 元素不會被渲染，永遠不算可見，每個選擇器都等到逾時（Phase 2 是 6 × 10 秒）。最後只能靠 JS 備援取得 URL
- **解法**：等待影片元素時一律加 `state="attached"`

### 媒體 CDN 需要 Referer

- 影片與圖片都放在 `r2limit2.lurl.cc`、`lurl5.lurl.cc` 等子網域，沒帶 Referer 或帶其他網站的 Referer 都回 403；帶 `https://lurl.cc/` 這種只有 origin 的也可以
- 直接 `window.open(媒體網址)` 開新分頁不會帶 Referer，會拿到 403，所以 UserScript 的備援改用 `GM_xmlhttpRequest` 帶 Referer 下載

### 密碼錯誤後點到「歷史密碼」按鈕（2026-11）

- **問題**：lurl 在密碼錯誤後，會在表單內、送出鈕之前插入 `<button type="button" class="... monetag-trigger" onclick="history_pass(this)">舊密碼</button>`。`form button` 會先選到它，等於重送舊密碼（還可能觸發廣告），導致「命令列密碼錯 → 改試日期密碼 → 手動輸入」這條備援路徑全部失效
- **解法**：送出鈕選擇器改為 `form button:not([type='button'])`。真正的送出鈕沒有 `type` 屬性；myppt 的送出鈕 id 是亂碼（如 `main_fjim60unBU`），不能用 id 找

### 密碼提交按鈕找不到

- **問題**：原本的選擇器（`button[type='submit']`、`button:has-text('送出')` 等）找不到提交按鈕
- **原因**：實際按鈕是 `<form>` 內的 `<button>`，文字為「立即解密」
- **解法**：選擇器清單第一個改為 `form button`（後來又改為 `form button:not([type='button'])`，見上方「歷史密碼」一節），並加入 `button:has-text('立即解密')`

### 密碼不一定是日期

- **問題**：有些頁面的密碼不是上傳日期的 MMDD（例如密碼是 `7777`）
- **解法**：支援 `--password` / `-p` CLI 參數手動指定密碼，且當自動密碼失敗時提示使用者手動輸入

### Phase 1 有時能成功

- 沒有密碼保護的頁面，Phase 1（純 HTTP 請求）就能直接取得影片 URL
- 有密碼保護的頁面必須走 Phase 2（Playwright）
