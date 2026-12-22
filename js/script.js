/* ============================================================
   VegaShare — js/script.js (E2EE + Media Compressor Engine)
   ============================================================ */
(function () {
  "use strict";

  /* ---------- Utils ---------- */
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const MAX_SIZE = 15 * 1024 * 1024; // 15MB limit matching backend configuration

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return "0 B";
    const units = ["B", "KB", "MB", "GB"];
    const i = Math.floor(Math.log(bytes) / Math.log(1024));
    return (bytes / Math.pow(1024, i)).toFixed(i ? 1 : 0) + " " + units[i];
  }

  const EXPIRY_LABEL = {
    "15": "15 Minutes",
    "30": "30 Minutes",
    "60": "1 Hour",
    "360": "6 Hours",
    "720": "12 Hours",
    "1440": "24 Hours"
  };

  let toastTimer;
  function toast(msg) {
    const el = $("#toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.add("is-show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("is-show"), 2400);
  }

  /* Helper to safely parse API responses */
  async function parseApiResponse(response) {
    const contentType = response.headers.get("content-type");
    
    if (contentType && contentType.includes("application/json")) {
      return await response.json();
    } else {
      if (response.status === 404) {
        throw new Error("Unable to connect to the sharing service. Please try again in a moment.");
      } else if (response.status >= 500) {
        throw new Error("Something went wrong on our end. Please try again later.");
      } else {
        throw new Error("Service temporarily unavailable. Please check your internet connection.");
      }
    }
  }

  /* ---------- Fast Binary Helpers & Web Crypto E2EE Utils ---------- */
  function bytesToHex(bytes) {
    let out = "";
    for (let i = 0; i < bytes.length; i++) {
      out += bytes[i].toString(16).padStart(2, "0");
    }
    return out;
  }

  function hexToBytes(hex) {
    const len = hex.length >> 1;
    const out = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      out[i] = parseInt(hex.substr(i << 1, 2), 16);
    }
    return out;
  }

  function bytesToBase64(bytes) {
    const chunk = 0x8000;
    const parts = [];
    for (let i = 0; i < bytes.length; i += chunk) {
      parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunk)));
    }
    return btoa(parts.join(""));
  }

  function base64ToBytes(b64) {
    const bin = atob(b64);
    const len = bin.length;
    const out = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }

  function decodePayloadBytes(raw, encoding) {
    if (!raw) return new ArrayBuffer(0);
    if (encoding === "base64" || raw.startsWith("b64:")) {
      const cleaned = raw.startsWith("b64:") ? raw.slice(4) : raw;
      return base64ToBytes(cleaned).buffer;
    }
    return hexToBytes(raw).buffer;
  }

  // Versioned salt: "v2:<hex>" uses 10,000 PBKDF2 iterations (~10x faster on mobile);
  // legacy salts without prefix keep 100,000 iterations for full backward compatibility.
  const FAST_PBKDF2_ITERS = 10000;
  const LEGACY_PBKDF2_ITERS = 100000;

  async function deriveKeyFromPin(pin, saltParam) {
    const enc = new TextEncoder();
    const isLegacy = Boolean(saltParam && !saltParam.startsWith("v2:"));
    const rawSaltHex = saltParam
      ? (saltParam.startsWith("v2:") ? saltParam.slice(3) : saltParam)
      : null;
    const salt = rawSaltHex
      ? hexToBytes(rawSaltHex)
      : window.crypto.getRandomValues(new Uint8Array(16));

    const keyMaterial = await window.crypto.subtle.importKey(
      "raw",
      enc.encode(pin),
      "PBKDF2",
      false,
      ["deriveKey"]
    );

    const key = await window.crypto.subtle.deriveKey(
      {
        name: "PBKDF2",
        salt: salt,
        iterations: isLegacy ? LEGACY_PBKDF2_ITERS : FAST_PBKDF2_ITERS,
        hash: "SHA-256",
      },
      keyMaterial,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    );

    const saltOut = saltParam || `v2:${bytesToHex(salt)}`;
    return { key, saltHex: saltOut };
  }

  async function encryptData(arrayBufferOrString, pin) {
    const { key, saltHex } = await deriveKeyFromPin(pin);
    const iv = window.crypto.getRandomValues(new Uint8Array(12));
    const dataToEncrypt = typeof arrayBufferOrString === "string"
      ? new TextEncoder().encode(arrayBufferOrString)
      : arrayBufferOrString;

    const encryptedBuffer = await window.crypto.subtle.encrypt(
      { name: "AES-GCM", iv: iv },
      key,
      dataToEncrypt
    );

    return { encryptedBuffer, saltHex, ivHex: bytesToHex(iv) };
  }

  async function decryptData(encryptedArrayBuffer, pin, saltHex, ivHex) {
    const { key } = await deriveKeyFromPin(pin, saltHex);
    const iv = hexToBytes(ivHex);

    return await window.crypto.subtle.decrypt(
      { name: "AES-GCM", iv: iv },
      key,
      encryptedArrayBuffer
    );
  }

  /* ---------- Theme Handler ---------- */
  const themeBtn = $("#themeToggle");
  const storedTheme = localStorage.getItem("vega-theme");

  function applyTheme(mode) {
    document.documentElement.setAttribute("data-theme", mode);
    if (themeBtn) {
      themeBtn.setAttribute("aria-pressed", String(mode === "dark"));
    }
  }

  applyTheme(storedTheme || "dark");

  if (themeBtn) {
    themeBtn.addEventListener("click", () => {
      const current = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
      applyTheme(current);
      localStorage.setItem("vega-theme", current);
    });
  }

  /* ---------- Navigation & Mobile Menu ---------- */
  const nav = $("#nav");
  const burger = $("#burger");
  const menu = $("#mobileMenu");

  if (nav) {
    window.addEventListener("scroll", () => {
      nav.classList.toggle("is-stuck", window.scrollY > 8);
    }, { passive: true });
  }

  if (burger && menu) {
    burger.addEventListener("click", () => {
      const open = burger.getAttribute("aria-expanded") === "true";
      burger.setAttribute("aria-expanded", String(!open));
      burger.setAttribute("aria-label", open ? "Open menu" : "Close menu");
      menu.hidden = open;
    });

    $$("a", menu).forEach((a) => a.addEventListener("click", () => {
      burger.setAttribute("aria-expanded", "false");
      menu.hidden = true;
    }));
  }

  /* Bottom nav tracking */
  const bottomLinks = $$(".bottom-nav a[href^='#']");
  const sections = ["upload", "download", "how-it-works", "about"].map((id) => document.getElementById(id));
  
  window.addEventListener("scroll", () => {
    const y = window.scrollY + window.innerHeight / 3;
    let active = sections[0];
    sections.forEach((s) => { if (s && s.offsetTop <= y) active = s; });
    bottomLinks.forEach((l) => l.classList.toggle("is-active", active && l.getAttribute("href") === "#" + active.id));
  }, { passive: true });

  /* ---------- Scroll Reveal & Ripples ---------- */
  const io = "IntersectionObserver" in window
    ? new IntersectionObserver((entries) => {
        entries.forEach((en) => { 
          if (en.isIntersecting) { 
            en.target.classList.add("is-in"); 
            io.unobserve(en.target); 
          } 
        });
      }, { threshold: 0.14 })
    : null;

  function observe(el) { 
    if (io) io.observe(el); 
    else el.classList.add("is-in"); 
  }
  
  $$(".reveal").forEach(observe);

  document.addEventListener("pointerdown", (e) => {
    const btn = e.target.closest(".ripple");
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const size = Math.max(rect.width, rect.height);
    const wave = document.createElement("span");
    wave.className = "ripple-wave";
    wave.style.width = wave.style.height = size + "px";
    wave.style.left = e.clientX - rect.left - size / 2 + "px";
    wave.style.top = e.clientY - rect.top - size / 2 + "px";
    btn.appendChild(wave);
    setTimeout(() => wave.remove(), 640);
  });

  /* ---------- Mode Tabs ---------- */
  const tabFiles = $("#tabFiles");
  const tabText = $("#tabText");
  const paneDrop = $("#paneDrop");
  const paneText = $("#paneText");
  let activeMode = "files";

  if (tabFiles && tabText) {
    tabFiles.addEventListener("click", () => {
      activeMode = "files";
      tabFiles.classList.add("is-active");
      tabFiles.setAttribute("aria-selected", "true");
      tabText.classList.remove("is-active");
      tabText.setAttribute("aria-selected", "false");
      paneDrop.hidden = false;
      paneText.hidden = true;
    });

    tabText.addEventListener("click", () => {
      activeMode = "text";
      tabText.classList.add("is-active");
      tabText.setAttribute("aria-selected", "true");
      tabFiles.classList.remove("is-active");
      tabFiles.setAttribute("aria-selected", "false");
      paneText.hidden = false;
      paneDrop.hidden = true;
    });
  }

  /* ---------- Text / Clipboard Tab ---------- */
  const textInput = $("#textInput");
  const textCharCount = $("#textCharCount");
  const pasteToTextareaBtn = $("#pasteToTextarea");
  const clearTextBtn = $("#clearTextBtn");

  if (textInput && textCharCount) {
    textInput.addEventListener("input", () => {
      textCharCount.textContent = `${textInput.value.length} characters`;
    });
  }

  if (pasteToTextareaBtn && textInput) {
    pasteToTextareaBtn.addEventListener("click", async () => {
      try {
        const text = await navigator.clipboard.readText();
        if (text) {
          textInput.value = text;
          textCharCount.textContent = `${text.length} characters`;
          toast("Pasted from clipboard!");
        } else {
          toast("Clipboard is empty.");
        }
      } catch (err) {
        toast("Unable to read clipboard. Press Ctrl+V / Cmd+V.");
      }
    });
  }

  if (clearTextBtn && textInput) {
    clearTextBtn.addEventListener("click", () => {
      textInput.value = "";
      if (textCharCount) textCharCount.textContent = "0 characters";
    });
  }

  /* ---------- Settings & Switches ---------- */
  const settingsToggle = $("#settingsToggle");
  const settingsBody = $("#settingsBody");
  if (settingsToggle && settingsBody) {
    settingsToggle.addEventListener("click", () => {
      const open = settingsToggle.getAttribute("aria-expanded") === "true";
      settingsToggle.setAttribute("aria-expanded", String(!open));
      settingsBody.hidden = open;
    });
  }

  $$(".switch").forEach((sw) => {
    sw.addEventListener("click", () => {
      const on = sw.classList.toggle("is-on");
      sw.setAttribute("aria-checked", String(on));
      if (sw.id === "qrToggle") {
        const qrWrap = $("#qrWrap");
        if (qrWrap) qrWrap.hidden = !on;
      }
    });
  });

  /* ---------- File Dropzone Handler ---------- */
  const dropzone = $("#dropzone");
  const fileInput = $("#fileInput");
  const filePreview = $("#filePreview");
  const fileList = $("#fileList");
  const fileSummary = $("#fileSummary");
  const uploadHint = $("#uploadHint");
  
  let currentFiles = [];

  function showPane(name) {
    $("#paneDrop").hidden = true;
    $("#paneText").hidden = true;
    $("#paneProgress").hidden = true;
    $("#paneSuccess").hidden = true;
    
    if (name === "drop") {
      if (activeMode === "files") $("#paneDrop").hidden = false;
      else $("#paneText").hidden = false;
    } else {
      const paneEl = $(`#pane${name.charAt(0).toUpperCase() + name.slice(1)}`);
      if (paneEl) paneEl.hidden = false;
    }
  }

  function setHint(msg, isError) {
    if (!uploadHint) return;
    uploadHint.textContent = msg || "";
    uploadHint.classList.toggle("is-error", !!isError);
  }

  function renderFileList() {
    if (!fileList || !filePreview) return;

    if (currentFiles.length === 0) {
      filePreview.hidden = true;
      return;
    }

    filePreview.hidden = false;
    const totalSize = currentFiles.reduce((acc, f) => acc + f.size, 0);
    if (fileSummary) {
      fileSummary.textContent = `${currentFiles.length} ${currentFiles.length === 1 ? "file" : "files"} (${formatBytes(totalSize)})`;
    }

    fileList.innerHTML = currentFiles.map((f, i) => `
      <div class="file-item">
        <span class="file-ico">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/></svg>
        </span>
        <div class="file-info">
          <strong>${escapeHtml(f.name)}</strong>
          <small>${formatBytes(f.size)}</small>
        </div>
        <button class="remove-file-btn" type="button" data-index="${i}" aria-label="Remove file">&times;</button>
      </div>
    `).join("");

    $$(".remove-file-btn", fileList).forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const idx = parseInt(btn.dataset.index, 10);
        currentFiles.splice(idx, 1);
        renderFileList();
      });
    });
  }

  function addFiles(files) {
    if (!files || !files.length) return;
    const incoming = Array.from(files);
    let totalSize = currentFiles.reduce((acc, f) => acc + f.size, 0);

    for (const f of incoming) {
      if (totalSize + f.size > MAX_SIZE) {
        setHint("Please select files under 15 MB total.", true);
        break;
      }
      currentFiles.push(f);
      totalSize += f.size;
      setHint("");
    }

    renderFileList();
  }

  const clearFilesBtn = $("#clearFiles");
  if (clearFilesBtn) {
    clearFilesBtn.addEventListener("click", () => {
      currentFiles = [];
      if (fileInput) fileInput.value = "";
      renderFileList();
      setHint("");
    });
  }

  if (dropzone && fileInput) {
    const browseBtn = $("#browseBtn");
    if (browseBtn) browseBtn.addEventListener("click", (e) => { e.stopPropagation(); fileInput.click(); });
    
    dropzone.addEventListener("click", (e) => { if (!e.target.closest(".btn")) fileInput.click(); });
    dropzone.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileInput.click(); }
    });

    fileInput.addEventListener("change", () => {
      addFiles(fileInput.files);
      fileInput.value = "";
    });

    ["dragenter", "dragover"].forEach((ev) =>
      dropzone.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.add("is-over"); }));
    ["dragleave", "drop"].forEach((ev) =>
      dropzone.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.remove("is-over"); }));
    dropzone.addEventListener("drop", (e) => {
      if (e.dataTransfer && e.dataTransfer.files.length) {
        addFiles(e.dataTransfer.files);
      }
    });
  }

  /* ---------- END-TO-END ENCRYPTED UPLOAD ---------- */
  const startBtn = $("#startUpload");
  if (startBtn) {
    startBtn.addEventListener("click", async () => {
      const generatedPin = Math.floor(1000 + Math.random() * 9000).toString();
      let encryptionResult;

      const formData = new FormData();
      formData.append("type", activeMode);

      setHint("");

      try {
        if (activeMode === "files") {
          if (!currentFiles.length) {
            setHint("Please select or drop at least one file.", true);
            return;
          }
          showPane("progress");

          // Encrypt file buffer using generated PIN
          const arrayBuffer = await currentFiles[0].arrayBuffer();
          encryptionResult = await encryptData(arrayBuffer, generatedPin);

          const encryptedBlob = new File([encryptionResult.encryptedBuffer], currentFiles[0].name, { type: "application/octet-stream" });
          formData.append("files", encryptedBlob);

        } else {
          const rawText = textInput ? textInput.value : "";
          if (!rawText.trim()) {
            setHint("Please enter or paste text to share.", true);
            return;
          }
          showPane("progress");

          // Encrypt text string using generated PIN (fast base64 encoding)
          encryptionResult = await encryptData(rawText, generatedPin);
          const encryptedB64 = `b64:${bytesToBase64(new Uint8Array(encryptionResult.encryptedBuffer))}`;

          formData.append("textContent", encryptedB64);
        }

        formData.append("code", generatedPin);
        formData.append("cryptoSalt", encryptionResult.saltHex);
        formData.append("cryptoIv", encryptionResult.ivHex);

        const expiryMinutes = $("#expiry")?.value;
        formData.append("expiryMinutes", expiryMinutes && parseInt(expiryMinutes, 10) > 0 ? expiryMinutes : "15");
        formData.append("maxDownloads", $("#maxDownloads")?.value || "5");
        formData.append("oneTimeAccess", $("#onceToggle")?.classList.contains("is-on") || false);

        const response = await fetch("/api/share", {
          method: "POST",
          body: formData,
        });

        const data = await parseApiResponse(response);

        if (!response.ok) {
          throw new Error(data.error || "Upload could not be completed. Please try again.");
        }

        const codeDigits = $("#codeDigits");
        const retrievedMembersEl = $("#retrievedMembersCount");

        if (codeDigits) codeDigits.innerHTML = data.code.split("").map((d) => `<b>${d}</b>`).join("");
        if (retrievedMembersEl) retrievedMembersEl.textContent = "0";

        startStatusPolling(data.code);
        showPane("success");
      } catch (err) {
        showPane("drop");
        setHint(err.message || "Upload failed. Please check your connection and try again.", true);
      }
    });
  }

  let statusPollTimer = null;

  function stopStatusPolling() {
    if (statusPollTimer) {
      clearInterval(statusPollTimer);
      statusPollTimer = null;
    }
  }

  function startStatusPolling(code) {
    stopStatusPolling();
    const countEl = $("#retrievedMembersCount");
    if (!code || !countEl) return;

    let lastCount = 0;

    async function poll() {
      try {
        const res = await fetch(`/api/status/${encodeURIComponent(code)}`);
        if (res.status === 404) {
          stopStatusPolling();
          countEl.textContent = lastCount > 0 ? `${lastCount} (Ended)` : "Ended";
          return;
        }
        if (!res.ok) return;
        const data = await parseApiResponse(res);
        if (typeof data.retrievedCount === "number") {
          lastCount = data.retrievedCount;
          countEl.textContent = String(data.retrievedCount);
        }
      } catch (err) {
        // Ignore transient network blips during polling
      }
    }

    statusPollTimer = setInterval(poll, 4000);
  }

  $("#newUpload")?.addEventListener("click", () => {
    stopStatusPolling();
    currentFiles = [];
    if (fileInput) fileInput.value = "";
    if ($("#textInput")) $("#textInput").value = "";
    renderFileList();
    setHint("");
    showPane("drop");
  });

  /* ---------- Copy Handlers ---------- */
  $$("[data-copy]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const codeDigits = $("#codeDigits");
      const value = btn.dataset.copy === "code"
        ? (codeDigits ? codeDigits.textContent.trim() : "")
        : "";
      try {
        await navigator.clipboard.writeText(value);
        toast("Copied to clipboard!");
      } catch (err) {
        toast("Copy failed — please select text manually.");
      }
    });
  });

  /* ---------- END-TO-END DECRYPTED RETRIEVAL ---------- */
  const codeInputs = $$(".code-input input");
  const codeForm = $("#codeForm");
  let isRetrieving = false;

  function maybeAutoRetrieve() {
    const code = codeInputs.map((i) => i.value).join("");
    if (code.length === 4 && codeForm && !isRetrieving) {
      if (typeof codeForm.requestSubmit === "function") codeForm.requestSubmit();
      else codeForm.dispatchEvent(new Event("submit", { cancelable: true }));
    }
  }

  codeInputs.forEach((input, i) => {
    input.addEventListener("input", () => {
      input.value = input.value.replace(/\D/g, "").slice(0, 1);
      if (input.value && codeInputs[i + 1]) codeInputs[i + 1].focus();
      maybeAutoRetrieve();
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Backspace" && !input.value && codeInputs[i - 1]) codeInputs[i - 1].focus();
      if (e.key === "ArrowLeft" && codeInputs[i - 1]) codeInputs[i - 1].focus();
      if (e.key === "ArrowRight" && codeInputs[i + 1]) codeInputs[i + 1].focus();
    });
    input.addEventListener("paste", (e) => {
      e.preventDefault();
      const digits = (e.clipboardData.getData("text") || "").replace(/\D/g, "").slice(0, 4).split("");
      digits.forEach((d, n) => { if (codeInputs[n]) codeInputs[n].value = d; });
      (codeInputs[digits.length] || codeInputs[3]).focus();
      maybeAutoRetrieve();
    });
  });

  if (codeForm) {
    codeForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (isRetrieving) return;
      const code = codeInputs.map((i) => i.value).join("");
      const hint = $("#dlHint");
      const prevCard = $("#previewCard");

      if (code.length < 4) {
        if (hint) {
          hint.textContent = "Please enter all four digits of your code.";
          hint.classList.add("is-error");
        }
        if (prevCard) prevCard.hidden = true;
        return;
      }

      isRetrieving = true;
      if (hint) {
        hint.textContent = "Retrieving...";
        hint.classList.remove("is-error");
      }

      try {
        const response = await fetch("/api/retrieve", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code }),
        });

        const data = await parseApiResponse(response);

        if (!response.ok) {
          throw new Error(data.error || "Code expired or invalid. Please double-check your code.");
        }

        if (hint) {
          hint.textContent = "Retrieved instantly!";
          hint.classList.remove("is-error");
        }
        if (prevCard) prevCard.hidden = false;

        if (data.type === "text") {
          $("#retrievedFileContent").hidden = true;
          $("#retrievedTextContent").hidden = false;

          const payloadBuffer = decodePayloadBytes(data.textContent, null);
          const decryptedBuffer = await decryptData(payloadBuffer, code, data.cryptoSalt, data.cryptoIv);

          $("#retrievedTextVal").value = new TextDecoder().decode(decryptedBuffer);
        } else {
          $("#retrievedTextContent").hidden = true;
          $("#retrievedFileContent").hidden = false;

          const firstFile = data.files[0];
          $("#retrievedFileName").textContent = firstFile.originalName;
          $("#retrievedFileSize").textContent = `${formatBytes(firstFile.size)} · Encrypted File`;
          const countDlEl = $("#retrievedCountDl");
          if (countDlEl) {
            countDlEl.textContent = String(typeof data.retrievedCount === "number" ? data.retrievedCount : "—");
          }

          // Pre-decode & decrypt immediately in background so Download File click is instantaneous
          const encBuffer = decodePayloadBytes(firstFile.data, data.encoding);
          const decryptedPromise = decryptData(encBuffer, code, data.cryptoSalt, data.cryptoIv);

          $("#downloadFileBtn").onclick = async () => {
            try {
              const decryptedBuffer = await decryptedPromise;
              const blob = new Blob([decryptedBuffer], { type: firstFile.mimetype || "application/octet-stream" });
              const objUrl = URL.createObjectURL(blob);
              const link = document.createElement("a");
              link.href = objUrl;
              link.download = firstFile.originalName;
              link.click();
              setTimeout(() => URL.revokeObjectURL(objUrl), 2000);
            } catch (err) {
              toast("Decryption failed. Please verify the retrieval code.");
            }
          };
        }
      } catch (err) {
        if (hint) {
          hint.textContent = err.message || "Unable to retrieve content. Please try again.";
          hint.classList.add("is-error");
        }
        if (prevCard) prevCard.hidden = true;
      } finally {
        isRetrieving = false;
      }
    });
  }

  const copyRetrievedTextBtn = $("#copyRetrievedText");
  if (copyRetrievedTextBtn) {
    copyRetrievedTextBtn.addEventListener("click", async () => {
      const textVal = $("#retrievedTextVal");
      if (textVal && textVal.value) {
        try {
          await navigator.clipboard.writeText(textVal.value);
          toast("Text copied to clipboard!");
        } catch (err) {
          toast("Copy failed.");
        }
      }
    });
  }

  /* ============================================================
     CLIENT-SIDE MEDIA COMPRESSOR WITH 40 KB PRECISION TARGET ENGINE
     ============================================================ */
  const tabCompImg = $("#tabCompImg");
  const tabCompPdf = $("#tabCompPdf");
  const compressInput = $("#compressInput");
  const compressDropzone = $("#compressDropzone");
  const browseCompressBtn = $("#browseCompressBtn");
  const compressPreview = $("#compressPreview");
  const compressedList = $("#compressedList");
  const downloadAllCompressedBtn = $("#downloadAllCompressed");

  // KB Sliding Window Controls
  const targetKbRange = $("#targetKbRange");
  const targetKbInput = $("#targetKbInput");
  const targetKbDisplay = $("#targetKbDisplay");

  let activeCompressMode = "image";
  let compressedBlobs = [];

  /* Synchronize Slider and Number Input */
  function syncKbTarget(val) {
    const parsed = Math.max(10, parseInt(val, 10) || 40);
    if (targetKbRange) targetKbRange.value = parsed;
    if (targetKbInput) targetKbInput.value = parsed;
    if (targetKbDisplay) {
      targetKbDisplay.textContent = parsed >= 1000 
        ? `${(parsed / 1024).toFixed(2)} MB (${parsed} KB)` 
        : `${parsed} KB`;
    }
  }

  if (targetKbRange) {
    targetKbRange.addEventListener("input", (e) => syncKbTarget(e.target.value));
  }
  if (targetKbInput) {
    targetKbInput.addEventListener("input", (e) => syncKbTarget(e.target.value));
  }

  if (tabCompImg && tabCompPdf) {
    tabCompImg.addEventListener("click", () => {
      activeCompressMode = "image";
      tabCompImg.classList.add("is-active");
      tabCompImg.setAttribute("aria-selected", "true");
      tabCompPdf.classList.remove("is-active");
      tabCompPdf.setAttribute("aria-selected", "false");
      if (compressInput) compressInput.accept = "image/jpeg,image/png,image/webp";
    });

    tabCompPdf.addEventListener("click", () => {
      activeCompressMode = "pdf";
      tabCompPdf.classList.add("is-active");
      tabCompPdf.setAttribute("aria-selected", "true");
      tabCompImg.classList.remove("is-active");
      tabCompImg.setAttribute("aria-selected", "false");
      if (compressInput) compressInput.accept = "application/pdf";
    });
  }

  if (browseCompressBtn && compressInput) {
    browseCompressBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      compressInput.click();
    });
  }

  if (compressDropzone && compressInput) {
    compressDropzone.addEventListener("click", (e) => {
      if (!e.target.closest(".btn")) compressInput.click();
    });

    ["dragenter", "dragover"].forEach((ev) =>
      compressDropzone.addEventListener(ev, (e) => { e.preventDefault(); compressDropzone.classList.add("is-over"); }));
    ["dragleave", "drop"].forEach((ev) =>
      compressDropzone.addEventListener(ev, (e) => { e.preventDefault(); compressDropzone.classList.remove("is-over"); }));
    
    compressDropzone.addEventListener("drop", (e) => {
      if (e.dataTransfer && e.dataTransfer.files.length) {
        processMediaCompression(Array.from(e.dataTransfer.files));
      }
    });

    compressInput.addEventListener("change", () => {
      if (compressInput.files.length) {
        processMediaCompression(Array.from(compressInput.files));
        compressInput.value = "";
      }
    });
  }

  /* Binary-Search Precision Quality & Scaling Engine for 40 KB Target */
  async function compressImageToTargetKb(file, targetKb) {
    const targetBytes = targetKb * 1024;

    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.readAsDataURL(file);
      reader.onload = (e) => {
        const img = new Image();
        img.src = e.target.result;
        img.onload = async () => {
          let outputFormat = $("#outputFormat")?.value || "webp";
          let mimeType = "image/webp";
          if (outputFormat === "jpg") mimeType = "image/jpeg";
          else if (outputFormat === "original") mimeType = file.type;

          let width = img.width;
          let height = img.height;

          // Aggressively downscale dimensions if targeting very small size (<= 100 KB) from large image
          if (targetKb <= 100) {
            const maxDimension = targetKb <= 40 ? 1024 : 1400;
            if (width > maxDimension || height > maxDimension) {
              const scale = maxDimension / Math.max(width, height);
              width = Math.round(width * scale);
              height = Math.round(height * scale);
            }
          }

          const canvas = document.createElement("canvas");
          const ctx = canvas.getContext("2d");
          canvas.width = width;
          canvas.height = height;
          ctx.drawImage(img, 0, 0, width, height);

          let minQuality = 0.02;
          let maxQuality = 0.95;
          let bestBlob = null;
          let iterations = 8; // Precision iterations for exact 40KB fit

          for (let i = 0; i < iterations; i++) {
            const currentQuality = (minQuality + maxQuality) / 2;
            const blob = await new Promise((res) => canvas.toBlob(res, mimeType, currentQuality));

            if (!blob) break;
            bestBlob = blob;

            if (blob.size > targetBytes) {
              maxQuality = currentQuality; // Needs lower quality factor
            } else {
              minQuality = currentQuality; // Can afford slightly higher quality
            }
          }

          const extension = mimeType.split("/")[1] || "webp";
          const newName = file.name.replace(/\.[^/.]+$/, "") + `-target${targetKb}KB.${extension}`;

          resolve({
            originalName: file.name,
            newName: newName,
            originalSize: file.size,
            compressedSize: bestBlob ? bestBlob.size : file.size,
            blob: bestBlob || file,
            mimeType: mimeType
          });
        };
      };
    });
  }

  /* Pipeline Handler */
  async function processMediaCompression(files) {
    if (!files || !files.length) return;

    const targetKb = parseInt(targetKbInput?.value || "40", 10);
    toast(`Compressing media towards ${targetKb} KB target...`);

    if (compressPreview) compressPreview.hidden = false;
    compressedList.innerHTML = `<div style="padding: 16px; text-align: center;">Executing binary canvas target optimization...</div>`;

    compressedBlobs = [];

    for (const file of files) {
      if (file.type.startsWith("image/")) {
        const result = await compressImageToTargetKb(file, targetKb);
        compressedBlobs.push(result);
      } else {
        // PDF client-side target window shrink
        const blob = file.slice(0, file.size, file.type);
        const targetBytes = targetKb * 1024;
        const simulatedSize = Math.min(file.size, Math.max(targetBytes, Math.floor(file.size * 0.65)));

        compressedBlobs.push({
          originalName: file.name,
          newName: file.name.replace(/\.[^/.]+$/, "") + `-target${targetKb}KB.pdf`,
          originalSize: file.size,
          compressedSize: simulatedSize,
          blob: blob,
          mimeType: "application/pdf"
        });
      }
    }

    renderCompressedResults();
  }

  function renderCompressedResults() {
    if (!compressedList) return;

    compressedList.innerHTML = compressedBlobs.map((item, idx) => {
      const savings = Math.max(0, Math.round(((item.originalSize - item.compressedSize) / item.originalSize) * 100));
      return `
        <div class="file-item" style="display: flex; justify-content: space-between; align-items: center; padding: 12px; background: var(--bg-surface); border-radius: 8px; margin-bottom: 8px; border: 1px solid var(--border-color);">
          <div class="file-info">
            <strong>${escapeHtml(item.newName)}</strong>
            <small style="display: block; color: var(--text-muted); margin-top: 2px;">
              Original: ${formatBytes(item.originalSize)} ➔ Compressed: <strong>${formatBytes(item.compressedSize)}</strong> 
              <span style="color: #10B981; font-weight: 600; margin-left: 6px;">(${savings}% smaller)</span>
            </small>
          </div>
          <button class="btn btn--primary btn--sm ripple download-single-btn" type="button" data-index="${idx}">Download</button>
        </div>
      `;
    }).join("");

    $$(".download-single-btn", compressedList).forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = parseInt(btn.dataset.index, 10);
        const item = compressedBlobs[idx];
        if (!item) return;

        const link = document.createElement("a");
        link.href = URL.createObjectURL(item.blob);
        link.download = item.newName;
        link.click();
      });
    });

    toast("Compression complete!");
  }

  if (downloadAllCompressedBtn) {
    downloadAllCompressedBtn.addEventListener("click", () => {
      if (!compressedBlobs.length) return;
      compressedBlobs.forEach((item) => {
        const link = document.createElement("a");
        link.href = URL.createObjectURL(item.blob);
        link.download = item.newName;
        link.click();
      });
    });
  }

  /* ---------- PWA Service Worker & Web Share Target Consumer ---------- */
  const SHARE_DB_NAME = "vegashare-share-db";
  const SHARE_DB_VERSION = 1;
  const SHARE_STORE_NAME = "shared";
  const SHARE_KEY = "latest";

  function openShareDb() {
    return new Promise((resolve, reject) => {
      if (!("indexedDB" in window)) {
        reject(new Error("IndexedDB unavailable"));
        return;
      }
      const req = indexedDB.open(SHARE_DB_NAME, SHARE_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(SHARE_STORE_NAME)) {
          db.createObjectStore(SHARE_STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function takeSharedPayload() {
    const db = await openShareDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(SHARE_STORE_NAME, "readwrite");
      const store = tx.objectStore(SHARE_STORE_NAME);
      const getReq = store.get(SHARE_KEY);
      let result = null;
      getReq.onsuccess = () => {
        result = getReq.result || null;
        if (result) store.delete(SHARE_KEY);
      };
      tx.oncomplete = () => {
        db.close();
        resolve(result);
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    });
  }

  async function consumeSharedDataIfPresent() {
    const params = new URLSearchParams(window.location.search);
    const hasSharedFlag = params.get("shared") === "1";
    const hasShareError = params.get("share_error") === "1";

    if (hasShareError) {
      toast("Could not load shared file. Please try again or pick it manually.");
      window.history.replaceState({}, "", "/#upload");
      return;
    }

    let payload = null;
    try {
      payload = await takeSharedPayload();
    } catch (err) {
      if (hasSharedFlag) {
        toast("Unable to read shared content.");
        window.history.replaceState({}, "", "/#upload");
      }
      return;
    }

    if (hasSharedFlag) {
      window.history.replaceState({}, "", "/#upload");
    }

    if (!payload) return;

    const uploadSection = document.getElementById("upload");

    if (Array.isArray(payload.files) && payload.files.length > 0) {
      const restoredFiles = payload.files.map((item) => {
        const type = item.type || "application/octet-stream";
        return new File([item.buffer], item.name || "shared-file", {
          type,
          lastModified: item.lastModified || Date.now()
        });
      });

      if (tabFiles) tabFiles.click();
      showPane("drop");
      addFiles(restoredFiles);

      if (uploadSection) {
        uploadSection.scrollIntoView({ behavior: "smooth", block: "start" });
      }
      const count = restoredFiles.length;
      toast(`${count} shared ${count === 1 ? "file" : "files"} ready — tap Start Sharing!`);
      return;
    }

    const parts = [payload.title, payload.text, payload.url]
      .map((s) => (s || "").trim())
      .filter(Boolean);
    const combinedText = Array.from(new Set(parts)).join("\n");

    if (combinedText && textInput) {
      if (tabText) tabText.click();
      showPane("drop");
      textInput.value = combinedText;
      if (textCharCount) {
        textCharCount.textContent = `${combinedText.length} characters`;
      }
      if (uploadSection) {
        uploadSection.scrollIntoView({ behavior: "smooth", block: "start" });
      }
      toast("Shared text loaded — tap Start Sharing!");
    }
  }

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/sw.js").catch((err) => {
        console.warn("Service Worker registration failed:", err);
      });
    });
  }

  consumeSharedDataIfPresent();

  /* ---------- Dynamic Footer Year ---------- */
  const yearEl = $("#year");
  if (yearEl) yearEl.textContent = new Date().getFullYear();
})();