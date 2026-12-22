// ==UserScript==
// @name         ⬇️2026 LURL / MyPPT 影片下載器
// @name:zh-TW   ⬇️2026 LURL / MyPPT 影片下載器
// @namespace    https://github.com/cloudlin/lurl-downloader
// @version      1.2.2
// @description  自動年齡驗證、自動密碼填入、解除右鍵封鎖，一鍵下載 lurl.cc / myppt.cc 影片與圖片
// @description:zh-TW  自動年齡驗證、自動密碼填入、解除右鍵封鎖，一鍵下載 lurl.cc / myppt.cc 影片與圖片
// @author       cloudlin
// @match        *://lurl.cc/*
// @match        *://myppt.cc/*
// lurl 輸入密碼後會轉到 lurlcdn.cc/d/短碼 顯示內容；mypptcdn.cc 是 myppt 對應的網域，先一併涵蓋
// @match        *://lurlcdn.cc/*
// @match        *://mypptcdn.cc/*
// @grant        GM_download
// @grant        GM_xmlhttpRequest
// @grant        GM_addStyle
// @connect      lurl.cc
// @connect      myppt.cc
// @license      MIT
// @downloadURL  https://raw.githubusercontent.com/eucylin/lurl-downloader/master/lurl-downloader.user.js
// @updateURL    https://raw.githubusercontent.com/eucylin/lurl-downloader/master/lurl-downloader.user.js
// ==/UserScript==

(function () {
  "use strict";

  const VIDEO_SELECTORS = [
    ".vjs-tech source",
    "#video source",
    "#my_video_html5_api source",
    "video source",
    "video[src]",
    "#my_video_html5_api[src]",
  ];

  const PASSWORD_SELECTORS = ["input#password", "input#pasahaicsword"];

  const AGE_BUTTON_TEXTS = ["我已年滿", "進入", "確認", "Yes", "Enter"];

  // 密碼錯誤後，lurl 會在表單內插入 type="button" 的歷史密碼按鈕，必須排除
  const SUBMIT_SELECTORS = [
    "form button:not([type='button'])",
    "button[type='submit']",
    "input[type='submit']",
  ];

  // 圖片與影片放在 lurl5.lurl.cc、r2lurls.lurl.cc 等子網域，網站本身的圖示則在主網域
  const MEDIA_HOST_RE = /(^|\.)(lurl|myppt)\.cc$/i;
  const IMAGE_EXT_RE = /\.(jpe?g|png|gif|webp|avif|bmp)$/i;

  const MEDIA_LABELS = { video: "影片", image: "圖片" };

  const LOG_PREFIX = "[lurl-downloader]";

  function log(...args) {
    console.log(LOG_PREFIX, ...args);
  }

  // --- 解除右鍵／拖曳封鎖 ---
  // 網站的 disable_keys.js 用 document.oncontextmenu / ondragstart 擋右鍵和拖曳。
  // 在 window 的 capture 階段先攔下事件，網站的處理器就不會執行，瀏覽器原生選單得以出現。

  function unlockContextMenu() {
    for (const type of ["contextmenu", "dragstart"]) {
      window.addEventListener(type, (e) => e.stopImmediatePropagation(), true);
    }
  }

  // --- 影片 URL 提取 ---

  function findVideoUrl() {
    for (const selector of VIDEO_SELECTORS) {
      const elements = document.querySelectorAll(selector);
      for (const el of elements) {
        const src = el.src || el.getAttribute("src");
        if (src && src.startsWith("http")) {
          return src;
        }
      }
    }
    // 嘗試 Video.js player API
    const player = document.querySelector(".video-js");
    if (player && player.player) {
      try {
        const tech = player.player.tech({ IWillNotUseThisInPlugins: true });
        if (tech && tech.src_) return tech.src_;
      } catch (_) {
        // ignore
      }
      try {
        const src = player.player.currentSrc();
        if (src) return src;
      } catch (_) {
        // ignore
      }
    }
    return null;
  }

  // --- 圖片 URL 提取 ---

  function isMediaImageUrl(url) {
    try {
      const u = new URL(url, location.href);
      return (
        /^https?:$/.test(u.protocol) &&
        u.hostname !== location.hostname &&
        MEDIA_HOST_RE.test(u.hostname) &&
        IMAGE_EXT_RE.test(u.pathname)
      );
    } catch (_) {
      return false;
    }
  }

  // myppt：圖片網址由 AJAX 取得後直接畫到 <canvas>，DOM 裡找不到，只能從瀏覽器的資源載入紀錄取得
  const loadedImageUrls = [];
  let onImageLoaded = null;

  function watchLoadedImages() {
    if (typeof PerformanceObserver === "undefined") return;
    new PerformanceObserver((list) => {
      let added = false;
      for (const { name } of list.getEntries()) {
        if (isMediaImageUrl(name) && !loadedImageUrls.includes(name)) {
          loadedImageUrls.push(name);
          added = true;
        }
      }
      if (added && onImageLoaded) onImageLoaded();
    }).observe({ type: "resource", buffered: true });
  }

  function findMypptCanvasUrls() {
    // 多張：#mimg_list 內每張圖一個 canvas；單張：canvas#canvas
    const count =
      document.querySelectorAll("#mimg_list canvas").length ||
      document.querySelectorAll("canvas#canvas").length;
    // 等全部圖片載入完才回傳，避免漏抓
    return count && loadedImageUrls.length >= count ? [...loadedImageUrls] : [];
  }

  // 多張圖片幾乎同時開始載入，載入紀錄的順序不可靠，
  // 所以重送一次頁面的 mimg_load(網域, token) 請求取得正確順序；失敗就維持原順序
  async function sortMypptUrls(urls) {
    if (urls.length < 2 || !document.getElementById("mimg_list")) return urls;
    try {
      const code = [...document.scripts].map((s) => s.textContent).join("\n");
      const call = code.match(/mimg_load\(\s*([\w$]+)\s*,\s*([\w$]+)\s*\)/);
      const valueOf = (name) =>
        code.match(
          new RegExp("var\\s+" + name.replace(/\$/g, "\\$&") + "\\s*=\\s*['\"]([^'\"]+)")
        )[1];
      const res = await fetch(new URL("/js/ajax_url2.php", location.origin).href, {
        method: "POST",
        headers: { "X-Requested-With": "XMLHttpRequest" },
        body: new URLSearchParams({
          yapbjzrlos: valueOf(call[1]),
          bvmivporym: valueOf(call[2]),
        }),
        signal: AbortSignal.timeout(5000),
      });
      const order = (await res.json()).urls;
      const rank = (url) => (order.includes(url) ? order.indexOf(url) : order.length);
      return [...urls].sort((a, b) => rank(a) - rank(b));
    } catch (err) {
      log("無法取得圖片順序，改用載入順序:", err);
      return urls;
    }
  }

  function findImageUrls() {
    const urls = [];
    const add = (url) => {
      if (url && /^https?:/.test(url) && !urls.includes(url)) urls.push(url);
    };

    // lurl：圖片不是 <img>，而是由 canvas_img('原圖網址', 'canvas_1', ...) 縮到 1024px 後畫在 <canvas> 上
    for (const script of document.scripts) {
      const text = script.textContent;
      if (!text || !text.includes("canvas_img(")) continue;
      for (const m of text.matchAll(/canvas_img\(\s*['"]([^'"]+)['"]/g)) {
        add(new URL(m[1], location.href).href);
      }
    }
    if (urls.length) return urls;

    const canvasUrls = findMypptCanvasUrls();
    if (canvasUrls.length) return canvasUrls;

    // 一般 <img> 與預載的圖片（只取媒體子網域上的檔案，排除網站圖示與廣告）
    for (const img of document.querySelectorAll("img")) {
      const src = img.currentSrc || img.src;
      if (isMediaImageUrl(src)) add(src);
    }
    for (const link of document.querySelectorAll('link[rel="preload"][as="image"]')) {
      if (isMediaImageUrl(link.href)) add(link.href);
    }
    return urls;
  }

  function findMedia() {
    const videoUrl = findVideoUrl();
    if (videoUrl) return { type: "video", urls: [videoUrl] };
    const imageUrls = findImageUrls();
    if (imageUrls.length) return { type: "image", urls: imageUrls };
    return null;
  }

  // --- 年齡驗證 ---

  function handleAgeVerification() {
    const buttons = document.querySelectorAll("button");
    for (const btn of buttons) {
      const text = btn.textContent || "";
      if (AGE_BUTTON_TEXTS.some((t) => text.includes(t)) && btn.offsetParent !== null) {
        log("點擊年齡驗證按鈕:", text.trim());
        btn.click();
        return true;
      }
    }
    return false;
  }

  // --- 密碼處理 ---

  function extractDatePassword() {
    const span = document.querySelector("div.col-sm-12 span.login_span");
    if (!span) return null;
    const match = span.textContent.match(/\d{4}-(\d{2})-(\d{2})/);
    if (match) {
      return match[1] + match[2];
    }
    return null;
  }

  function findPasswordInput() {
    for (const selector of PASSWORD_SELECTORS) {
      const el = document.querySelector(selector);
      if (el && el.offsetParent !== null) return el;
    }
    return null;
  }

  function submitPassword(password) {
    const input = findPasswordInput();
    if (!input) return false;

    log("填入密碼:", password);

    // 使用 native setter 確保 React/Vue 等框架能偵測到值變化
    const nativeSetter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    ).set;
    nativeSetter.call(input, password);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));

    // 尋找提交按鈕
    for (const selector of SUBMIT_SELECTORS) {
      const btn = document.querySelector(selector);
      if (btn && btn.offsetParent !== null) {
        log("點擊提交按鈕:", selector);
        btn.click();
        return true;
      }
    }

    // fallback: 模擬 Enter 鍵
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true })
    );
    input.dispatchEvent(
      new KeyboardEvent("keypress", { key: "Enter", code: "Enter", bubbles: true })
    );
    input.dispatchEvent(
      new KeyboardEvent("keyup", { key: "Enter", code: "Enter", bubbles: true })
    );
    return true;
  }

  function getPasswordStorageKey() {
    return "video-dl-pw-tried:" + location.hostname + location.pathname;
  }

  function handlePassword() {
    const input = findPasswordInput();
    if (!input) return false;

    const storageKey = getPasswordStorageKey();
    if (sessionStorage.getItem(storageKey)) {
      log("已嘗試過自動密碼，跳過（避免無限重試）");
      return false;
    }

    const password = extractDatePassword();
    if (password) {
      log("嘗試日期密碼:", password);
      sessionStorage.setItem(storageKey, password);
      submitPassword(password);
      return true;
    }
    return false;
  }

  // --- 檔名 ---

  function getFilenameFromUrl(url) {
    try {
      const filename = new URL(url).pathname.split("/").pop();
      if (filename && filename.includes(".")) return filename;
    } catch (_) {
      // ignore
    }
    return null;
  }

  // 網址可能是 /短碼，或解鎖後的 /d/短碼（lurlcdn.cc）
  function getShortCode() {
    const parts = location.pathname.split("/").filter(Boolean);
    const code = (parts[0] === "d" ? parts[1] : parts[0]) || "";
    return /^[\w-]+$/.test(code) ? code : "";
  }

  // 影片沿用原檔名；圖片改用「短網址代碼_序號」，多張圖片下載後仍保持原本順序
  function buildFilenames(media) {
    if (media.type === "video") {
      return [getFilenameFromUrl(media.urls[0]) || "video.mp4"];
    }
    const code = getShortCode() || "image";
    const total = media.urls.length;
    const width = String(total).length;
    return media.urls.map((url, i) => {
      const original = getFilenameFromUrl(url) || "";
      const extMatch = original.match(/\.(\w+)$/);
      const ext = extMatch ? extMatch[1] : "jpg";
      const suffix = total > 1 ? "_" + String(i + 1).padStart(width, "0") : "";
      return `${code}${suffix}.${ext}`;
    });
  }

  // --- 下載 ---
  // 媒體 CDN 必須帶 lurl.cc / myppt.cc 的 Referer，否則回 403（lurlcdn.cc 的 Referer 也接受）

  function downloadWithGM(url, name) {
    return new Promise((resolve, reject) => {
      GM_download({
        url,
        name,
        headers: { Referer: location.href },
        onload: () => resolve(),
        onerror: (err) => reject(err),
        ontimeout: () => reject(new Error("timeout")),
      });
    });
  }

  // 備援：GM_download 失敗時（例如瀏覽器 API 模式不帶 Referer），
  // 改用 GM_xmlhttpRequest 帶 Referer 抓成 Blob，再用 <a download> 存檔
  function downloadWithXhr(url, name) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: "GET",
        url,
        headers: { Referer: location.href },
        responseType: "blob",
        onload: (res) => {
          if (res.status < 200 || res.status >= 300) {
            reject(new Error("HTTP " + res.status));
            return;
          }
          const objectUrl = URL.createObjectURL(res.response);
          const a = document.createElement("a");
          a.href = objectUrl;
          a.download = name;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
          resolve();
        },
        onerror: (err) => reject(err),
        ontimeout: () => reject(new Error("timeout")),
      });
    });
  }

  async function downloadFile(url, name) {
    try {
      await downloadWithGM(url, name);
    } catch (err) {
      log("GM_download 失敗，改用 GM_xmlhttpRequest:", err);
      await downloadWithXhr(url, name);
    }
  }

  // --- 下載按鈕 ---

  async function injectDownloadButton(media) {
    if (media.type === "image") media.urls = await sortMypptUrls(media.urls);
    if (document.getElementById("lurl-download-btn")) return;

    const names = buildFilenames(media);
    const count = media.urls.length;
    const label =
      "⬇ 下載" + MEDIA_LABELS[media.type] + (count > 1 ? `（${count} 張）` : "");

    const btn = document.createElement("button");
    btn.id = "lurl-download-btn";
    btn.dataset.mediaType = media.type;
    btn.textContent = label;
    btn.title = names.join("\n");

    btn.addEventListener("click", async () => {
      btn.disabled = true;
      let failed = 0;

      for (let i = 0; i < count; i++) {
        btn.textContent = count > 1 ? `⏳ 下載中 ${i + 1}/${count}` : "⏳ 下載中...";
        log("開始下載:", media.urls[i], "→", names[i]);
        try {
          await downloadFile(media.urls[i], names[i]);
        } catch (err) {
          failed++;
          log("下載失敗:", media.urls[i], err);
        }
      }

      log(failed ? `${failed} 個檔案下載失敗` : "下載完成");
      btn.textContent = failed ? `⚠️ ${failed} 個檔案下載失敗` : "✅ 下載完成";
      setTimeout(() => {
        btn.textContent = label;
        btn.disabled = false;
      }, 3000);
    });

    document.body.appendChild(btn);
    log(`下載按鈕已注入（${MEDIA_LABELS[media.type]} ${count} 個）`);
  }

  // --- 狀態通知 ---

  function showNotification(message, duration) {
    let container = document.getElementById("lurl-notification");
    if (!container) {
      container = document.createElement("div");
      container.id = "lurl-notification";
      document.body.appendChild(container);
    }
    container.textContent = message;
    container.style.display = "block";
    if (duration) {
      setTimeout(() => {
        container.style.display = "none";
      }, duration);
    }
  }

  // --- 樣式 ---

  GM_addStyle(`
    #lurl-download-btn {
      position: fixed;
      bottom: 24px;
      right: 24px;
      z-index: 999999;
      padding: 12px 24px;
      background: #2563eb;
      color: #fff;
      border: none;
      border-radius: 8px;
      font-size: 16px;
      font-weight: 600;
      cursor: pointer;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
      transition: background 0.2s, transform 0.1s;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    #lurl-download-btn[data-media-type="image"] {
      background: #059669;
    }
    #lurl-download-btn:hover:not(:disabled) {
      background: #1d4ed8;
      transform: translateY(-1px);
    }
    #lurl-download-btn[data-media-type="image"]:hover:not(:disabled) {
      background: #047857;
    }
    #lurl-download-btn:active:not(:disabled) {
      transform: translateY(0);
    }
    #lurl-download-btn:disabled {
      background: #6b7280;
      cursor: not-allowed;
    }
    #lurl-notification {
      position: fixed;
      top: 16px;
      right: 16px;
      z-index: 999999;
      padding: 10px 18px;
      background: rgba(0, 0, 0, 0.8);
      color: #fff;
      border-radius: 6px;
      font-size: 14px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      display: none;
    }
  `);

  // --- 主流程 ---

  function run() {
    log("腳本啟動");

    // 第一步：處理年齡驗證
    if (handleAgeVerification()) {
      showNotification("已自動通過年齡驗證", 2000);
    }

    // 第二步：處理密碼
    if (handlePassword()) {
      showNotification("已自動嘗試密碼", 2000);
    }

    // 第三步：找影片或圖片
    const media = findMedia();
    if (media) {
      log(`直接找到${MEDIA_LABELS[media.type]}:`, media.urls);
      injectDownloadButton(media);
      return;
    }

    // 使用 MutationObserver 等待影片或圖片動態載入
    log("等待影片或圖片載入...");
    const stop = () => {
      observer.disconnect();
      onImageLoaded = null;
    };
    const check = () => {
      const found = findMedia();
      if (found) {
        log(`偵測到${MEDIA_LABELS[found.type]}:`, found.urls);
        stop();
        injectDownloadButton(found);
      }
    };
    const observer = new MutationObserver(check);
    onImageLoaded = check;

    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["src"],
    });

    // 30 秒後停止監看 DOM；圖片載入監聽保留，網速慢或原圖很大時仍會出現按鈕
    setTimeout(() => {
      observer.disconnect();
      if (!findMedia()) {
        log("30 秒內未偵測到影片或圖片");
      }
    }, 30000);
  }

  unlockContextMenu();
  watchLoadedImages();

  // 頁面載入後延遲執行，確保 DOM 穩定
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => setTimeout(run, 1500));
  } else {
    setTimeout(run, 1500);
  }
})();
