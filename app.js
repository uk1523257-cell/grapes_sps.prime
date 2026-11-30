// ==================== 1. Configuration & Global State ====================
const DEFAULT_FIREBASE_URL = "https://grapes-sps-default-rtdb.europe-west1.firebasedatabase.app";
const DEFAULT_TG_TOKEN = "9132247395:AAHF73j8YjgFExGPaMbb4i2ly1yX0lDyM1c";
const AUTHORIZED_TG_CHAT_ID = "7511657020";

const savedFirebaseUrl = localStorage.getItem("grapes_firebase_url");
let appConfig = {
  firebaseUrl: (!savedFirebaseUrl || savedFirebaseUrl.includes("your-project-id"))
    ? DEFAULT_FIREBASE_URL
    : savedFirebaseUrl,
  firebaseAuth: localStorage.getItem("grapes_firebase_auth") || "",
  tgToken: localStorage.getItem("grapes_tg_token") || DEFAULT_TG_TOKEN
};

// 5 Independent Factors × 17 Graphs Each = 85 Total PNG Charts
const FACTORS = [
  {
    key: "MassLoss",
    label: "Mass Loss",
    folderTag: "MassLoss",
    unit: "%",
    color: "#38bdf8",
    fieldBlock: "mass_loss_pct",
    fieldLive: "mass_loss_pct"
  },
  {
    key: "SmartHumidity",
    label: "Smart Box — Factor 1: Humidity",
    folderTag: "SmartBox_Factor1_Humidity",
    unit: "%RH",
    color: "#e879f9",
    fieldBlock: "avg_humidity_pct",
    fieldLive: "humidity_pct"
  },
  {
    key: "SmartTemp",
    label: "Smart Box — Factor 2: Temperature",
    folderTag: "SmartBox_Factor2_Temperature",
    unit: "°C",
    color: "#facc15",
    fieldBlock: "avg_temp_c",
    fieldLive: "temp_c"
  },
  {
    key: "CtrlHumidity",
    label: "Control Box — Factor 1: Humidity",
    folderTag: "ControlBox_Factor1_Humidity",
    unit: "%RH",
    color: "#2dd4bf",
    fieldBlock: "avg_ctrl_humidity_pct",
    fieldLive: "ctrl_humidity_pct"
  },
  {
    key: "CtrlTemp",
    label: "Control Box — Factor 2: Temperature",
    folderTag: "ControlBox_Factor2_Temperature",
    unit: "°C",
    color: "#fb923c",
    fieldBlock: "avg_ctrl_temp_c",
    fieldLive: "ctrl_temp_c"
  }
];

const TOTAL_PNG_TARGET = 85;

let activePeriod = "LIVE";
let selectedExpId = "";
let experimentsCache = {};
let preStartPoints = [];
let generatedPngs = {};
let currentGalleryFilter = "ALL";
let dbInstance = null;

// ESP32 Connection & Experiment Stopwatch State
let isEspConnected = false;
let lastSeenUtc = "";
let lastHeartbeatMs = 0;
const ESP_TIMEOUT_MS = 25000;

let timerState = "IDLE"; // "IDLE" | "RUNNING" | "PAUSED"
let localElapsedSeconds = 0;
let commandLockUntilMs = 0;

// Smooth Digital Number Tweening State
const displayedValues = {
  valMass: null,
  valLoss: null,
  valHumidity: null,
  valTemp: null,
  valCtrlHumidity: null,
  valCtrlTemp: null
};
const targetValues = {
  valMass: null,
  valLoss: null,
  valHumidity: null,
  valTemp: null,
  valCtrlHumidity: null,
  valCtrlTemp: null
};

// Waveform Sweep & Demo Simulator State
let sweepPhase = 0;
let demoTimer = null;
let demoElapsedHours = 0;

// ==================== 2. Non-Intrusive Smoothness Enhancements ====================
function injectSmoothEnhancements() {
  if (document.getElementById("grapesSmoothEnhancements")) return;
  const style = document.createElement("style");
  style.id = "grapesSmoothEnhancements";
  style.textContent = `
    html { scroll-behavior: smooth; }
    body, .readout-value, #uiStopwatchDisplay, #topClockDisplay {
      font-variant-numeric: tabular-nums;
    }
    .sensor-card, .ctrl-btn, .softkey, .tab-btn, #topStatusBanner {
      transition: background-color 0.25s ease, border-color 0.25s ease, transform 0.15s ease, opacity 0.2s ease, color 0.25s ease;
    }
    .ctrl-btn:hover, .softkey:hover {
      filter: brightness(1.12);
    }
    .ctrl-btn:active, .softkey:active {
      transform: scale(0.98);
    }
  `;
  document.head.appendChild(style);
}

// ==================== 3. Clock, Stopwatch & Remote ESP32 Commands ====================
function formatStopwatch(totalSeconds) {
  const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const secs = sec % 60;
  return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function startSystemClockAndStopwatch() {
  const updateClocks = () => {
    const clockEl = document.getElementById("topClockDisplay");
    if (clockEl) {
      const now = new Date();
      clockEl.textContent = now.toTimeString().split(" ")[0];
    }
    if (timerState === "RUNNING") {
      localElapsedSeconds += 1;
      updateStopwatchUI();
    }
  };
  updateClocks();
  setInterval(updateClocks, 1000);
}

function updateStopwatchUI() {
  const disp = document.getElementById("uiStopwatchDisplay");
  const pill = document.getElementById("uiTimerStatePill");
  const btnStart = document.getElementById("btnStartResume");
  const btnPause = document.getElementById("btnPauseExp");

  if (disp) disp.textContent = formatStopwatch(localElapsedSeconds);

  if (pill && btnStart && btnPause) {
    if (timerState === "RUNNING") {
      pill.textContent = "RUNNING";
      pill.style.background = "rgba(22, 163, 74, 0.22)";
      pill.style.color = "#4ade80";
      if (disp) disp.style.color = "#4ade80";
      btnStart.textContent = "▶ RUNNING";
      btnStart.style.opacity = "0.6";
      btnPause.style.opacity = "1";
    } else if (timerState === "PAUSED") {
      pill.textContent = "PAUSED";
      pill.style.background = "rgba(217, 119, 6, 0.25)";
      pill.style.color = "#fbbf24";
      if (disp) disp.style.color = "#fbbf24";
      btnStart.textContent = "▶ RESUME";
      btnStart.style.opacity = "1";
      btnPause.style.opacity = "0.6";
    } else {
      pill.textContent = "READY";
      pill.style.background = "#1e293b";
      pill.style.color = "#94a3b8";
      if (disp) disp.style.color = "#38bdf8";
      btnStart.textContent = "▶ START";
      btnStart.style.opacity = "1";
      btnPause.style.opacity = "0.6";
    }
  }
}

async function sendEspCommand(action, arg = "") {
  if (!appConfig.firebaseUrl) return;
  try {
    const payload = {
      cmd_id: "cmd_" + Date.now(),
      action: action,
      arg: String(arg)
    };
    await fetch(buildUrl("/commands/esp32"), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
  } catch (e) {
    console.error("Failed to send command to ESP32:", e);
  }
}

// Helper for calibrating sealed package if known weight (in grams) is already inside
async function calibrateSealedMass(knownGrams) {
  const g = Number(knownGrams);
  if (isNaN(g) || g <= 0) {
    console.warn("Invalid mass value. Example: calibrateSealedMass(90)");
    return;
  }
  await sendEspCommand("SET_KNOWN_MASS", String(g));
  console.log(`Sent sealed calibration command for ${g}g to ESP32.`);
}

async function handleStartOrResumeClick() {
  commandLockUntilMs = Date.now() + 4500;
  if (timerState === "PAUSED") {
    timerState = "RUNNING";
    updateStopwatchUI();
    await sendEspCommand("RESUME", "");
  } else if (timerState === "IDLE") {
    localElapsedSeconds = 0;
    timerState = "RUNNING";
    preStartPoints = [];
    if (selectedExpId && experimentsCache[selectedExpId]) {
      experimentsCache[selectedExpId].livePoints = [];
    }
    updateStopwatchUI();
    await sendEspCommand("START", "CONTINUOUS");
  }
}

async function handlePauseClick() {
  if (timerState !== "RUNNING") return;
  commandLockUntilMs = Date.now() + 4500;
  timerState = "PAUSED";
  updateStopwatchUI();
  await sendEspCommand("PAUSE", "");
}

async function handleResetClick() {
  if (!confirm("هل تريد تصفير المؤقت وبدء تجربة جديدة؟ (سيحتفظ الميزان بوزن العينة الموضوعة عليه)")) return;
  commandLockUntilMs = Date.now() + 4500;
  timerState = "IDLE";
  localElapsedSeconds = 0;
  preStartPoints = [];

  if (selectedExpId && experimentsCache[selectedExpId]) {
    experimentsCache[selectedExpId].livePoints = [];
    experimentsCache[selectedExpId].blocks = [];
    experimentsCache[selectedExpId].blockSeries = {};
  }

  targetValues.valLoss = 0.0;
  displayedValues.valLoss = 0.0;
  const lossEl = document.getElementById("valLoss");
  if (lossEl) lossEl.textContent = "0.0";
  const lossGEl = document.getElementById("valLossGrams");
  if (lossGEl) lossGEl.textContent = "-0.0g";
  const blkRightEl = document.getElementById("valBlockRight");
  if (blkRightEl) blkRightEl.textContent = "BLK 01/12";
  const metaBlkEl = document.getElementById("metaBlock");
  if (metaBlkEl) metaBlkEl.textContent = "01/12 (0.0h / 60.0h)";

  updateStopwatchUI();
  await sendEspCommand("RESET", "");
}

async function handleTareClick() {
  if (!confirm("تحذير: لا تضغط TARE إذا كانت العينة موضوعة بالفعل داخل الباكيدج المغلق!\nاضغط موافق فقط إذا كان الميزان فارغاً تماماً.")) return;
  targetValues.valMass = 0.0;
  displayedValues.valMass = 0.0;
  const massEl = document.getElementById("valMass");
  if (massEl) massEl.textContent = "0.0";
  await sendEspCommand("TARE", "");
}

// ==================== 4. IndexedDB Local Storage (Blocks + 85 PNGs) ====================
function initIndexedDB() {
  return new Promise((resolve) => {
    const req = indexedDB.open("GrapesSpsPngArchiveDB", 3);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains("blocks")) {
        db.createObjectStore("blocks", { keyPath: "uniqueKey" });
      }
      if (!db.objectStoreNames.contains("png_charts")) {
        db.createObjectStore("png_charts", { keyPath: "id" });
      }
    };
    req.onsuccess = async (e) => {
      dbInstance = e.target.result;
      await loadBlocksFromIndexedDB();
      await loadPngsFromIndexedDB();
      resolve();
    };
    req.onerror = () => resolve();
  });
}

function saveBlockToIndexedDB(blk) {
  if (!dbInstance || !blk || !blk.exp_id || blk.exp_id === "DEMO_60H_SIM") return;
  const uniqueKey = `${blk.exp_id}_blk_${String(blk.block_number).padStart(2, "0")}`;
  const tx = dbInstance.transaction("blocks", "readwrite");
  tx.objectStore("blocks").put({ ...blk, uniqueKey });
}

function savePngToIndexedDB(pngItem) {
  if (!dbInstance || !pngItem || !pngItem.id || pngItem.expId === "DEMO_60H_SIM") return;
  const tx = dbInstance.transaction("png_charts", "readwrite");
  tx.objectStore("png_charts").put(pngItem);
}

function loadBlocksFromIndexedDB() {
  return new Promise((resolve) => {
    if (!dbInstance) return resolve();
    const tx = dbInstance.transaction("blocks", "readonly");
    const req = tx.objectStore("blocks").getAll();
    req.onsuccess = () => {
      (req.result || []).forEach((r) => {
        if (r.exp_id === "DEMO_60H_SIM") return;
        if (!experimentsCache[r.exp_id]) {
          experimentsCache[r.exp_id] = { livePoints: [], blocks: [], blockSeries: {} };
        }
        if (!experimentsCache[r.exp_id].blocks.some(b => b.block_number === r.block_number)) {
          experimentsCache[r.exp_id].blocks.push(r);
        }
      });
      updateExperimentDropdown();
      resolve();
    };
  });
}

function loadPngsFromIndexedDB() {
  return new Promise((resolve) => {
    if (!dbInstance) return resolve();
    const tx = dbInstance.transaction("png_charts", "readonly");
    const req = tx.objectStore("png_charts").getAll();
    req.onsuccess = () => {
      (req.result || []).forEach((item) => {
        if (item.expId === "DEMO_60H_SIM") return;
        if (!generatedPngs[item.expId]) generatedPngs[item.expId] = [];
        const idx = generatedPngs[item.expId].findIndex(p => p.id === item.id);
        if (idx >= 0) generatedPngs[item.expId][idx] = item;
        else generatedPngs[item.expId].push(item);
      });
      updatePngCountBadge();
      resolve();
    };
  });
}

function updatePngCountBadge() {
  const list = generatedPngs[selectedExpId] || [];
  const bannerEl = document.getElementById("pngCountBanner");
  if (bannerEl) {
    bannerEl.textContent = `PNG ARCHIVE: ${list.length} / ${TOTAL_PNG_TARGET}`;
  }
  const btnEl = document.getElementById("btnPngCharts");
  if (btnEl) {
    btnEl.textContent = `PNG CHARTS (${list.length}/${TOTAL_PNG_TARGET})`;
  }
}

// ==================== 5. High-Resolution PNG Graph Renderer (1200x650) ====================
function renderChartToPngDataUrl({ title, subtitle, factorLabel, unit, color, points, averageValue }) {
  const width = 1200;
  const height = 650;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = "#070b12";
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = "#1e293b";
  ctx.lineWidth = 3;
  ctx.strokeRect(4, 4, width - 8, height - 8);

  ctx.fillStyle = "#0f172a";
  ctx.fillRect(6, 6, width - 12, 84);

  ctx.fillStyle = color;
  ctx.font = "bold 24px Consolas, monospace";
  ctx.fillText(title, 28, 42);

  ctx.fillStyle = "#94a3b8";
  ctx.font = "16px Consolas, monospace";
  ctx.fillText(subtitle, 28, 72);

  ctx.fillStyle = "#1e293b";
  ctx.fillRect(width - 340, 18, 312, 58);
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.strokeRect(width - 340, 18, 312, 58);

  ctx.fillStyle = "#f8fafc";
  ctx.font = "bold 13px Consolas, monospace";
  ctx.fillText(`AVERAGE (${unit})`, width - 324, 40);
  ctx.fillStyle = color;
  ctx.font = "bold 23px Consolas, monospace";
  ctx.fillText(`${averageValue.toFixed(2)} ${unit}`, width - 324, 67);

  const padLeft = 95;
  const padRight = 45;
  const padTop = 120;
  const padBottom = 75;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const vals = points.map(p => p.y);
  vals.push(averageValue);
  let minVal = Math.min(...vals);
  let maxVal = Math.max(...vals);
  if (Math.abs(maxVal - minVal) < 0.5) {
    minVal = Math.max(0, minVal - 2);
    maxVal = maxVal + 2;
  } else {
    const margin = (maxVal - minVal) * 0.15;
    minVal = Math.max(0, minVal - margin);
    maxVal = maxVal + margin;
  }

  ctx.font = "14px Consolas, monospace";
  ctx.textAlign = "right";
  const yTicks = 5;
  for (let i = 0; i <= yTicks; i++) {
    const ratio = i / yTicks;
    const y = padTop + plotH - ratio * plotH;
    const val = minVal + ratio * (maxVal - minVal);

    ctx.strokeStyle = "#1e293b";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padLeft, y);
    ctx.lineTo(padLeft + plotW, y);
    ctx.stroke();

    ctx.fillStyle = "#94a3b8";
    ctx.fillText(`${val.toFixed(1)}`, padLeft - 12, y + 5);
  }

  ctx.textAlign = "center";
  const xSteps = Math.min(points.length, 6);
  if (points.length === 1) {
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(points[0].xLabel, padLeft + plotW / 2, padTop + plotH + 28);
  } else if (points.length > 1) {
    for (let i = 0; i < xSteps; i++) {
      const idx = Math.round((i / (xSteps - 1)) * (points.length - 1));
      const x = padLeft + (idx / (points.length - 1)) * plotW;
      ctx.strokeStyle = "#1e293b";
      ctx.beginPath();
      ctx.moveTo(x, padTop);
      ctx.lineTo(x, padTop + plotH);
      ctx.stroke();

      ctx.fillStyle = "#94a3b8";
      ctx.fillText(points[idx].xLabel, x, padTop + plotH + 28);
    }
  }

  ctx.strokeStyle = "#475569";
  ctx.lineWidth = 2;
  ctx.strokeRect(padLeft, padTop, plotW, plotH);

  ctx.fillStyle = "#cbd5e1";
  ctx.font = "bold 15px Consolas, monospace";
  ctx.fillText("Experiment Time (Hours)", padLeft + plotW / 2, height - 18);

  ctx.save();
  ctx.translate(26, padTop + plotH / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText(`${factorLabel} (${unit})`, 0, 0);
  ctx.restore();

  const avgNorm = (averageValue - minVal) / (maxVal - minVal);
  const avgY = padTop + plotH - avgNorm * plotH;
  ctx.save();
  ctx.setLineDash([10, 6]);
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(padLeft, avgY);
  ctx.lineTo(padLeft + plotW, avgY);
  ctx.stroke();
  ctx.restore();

  if (points.length === 1) {
    const x = padLeft + plotW / 2;
    const norm = (points[0].y - minVal) / (maxVal - minVal);
    const y = padTop + plotH - norm * plotH;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, 8, 0, Math.PI * 2);
    ctx.fill();
  } else if (points.length > 1) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 3.5;
    ctx.lineJoin = "round";
    ctx.beginPath();
    points.forEach((pt, idx) => {
      const x = padLeft + (idx / (points.length - 1)) * plotW;
      const norm = (pt.y - minVal) / (maxVal - minVal);
      const y = padTop + plotH - norm * plotH;
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    ctx.fillStyle = color;
    points.forEach((pt, idx) => {
      const x = padLeft + (idx / (points.length - 1)) * plotW;
      const norm = (pt.y - minVal) / (maxVal - minVal);
      const y = padTop + plotH - norm * plotH;
      ctx.beginPath();
      ctx.arc(x, y, 4.5, 0, Math.PI * 2);
      ctx.fill();
    });
  }

  return canvas.toDataURL("image/png");
}

async function rebuildAllPngCharts(sendNewToTelegram = false) {
  const exp = experimentsCache[selectedExpId];
  if (!exp || exp.blocks.length === 0) return;

  if (!generatedPngs[selectedExpId]) generatedPngs[selectedExpId] = [];
  const existingIds = new Set(generatedPngs[selectedExpId].map(p => p.id));
  const sortedBlocks = [...exp.blocks].sort((a, b) => Number(a.block_number) - Number(b.block_number));

  // 1) 12 Blocks × 5 Factors = 60 PNGs
  for (const blk of sortedBlocks) {
    const bNum = Number(blk.block_number);
    const bCode = `blk_${String(bNum).padStart(2, "0")}`;
    const subSeries = (exp.blockSeries && exp.blockSeries[bCode]) ? exp.blockSeries[bCode] : [];

    for (let fIdx = 0; fIdx < FACTORS.length; fIdx++) {
      const factor = FACTORS[fIdx];
      const pngId = `${selectedExpId}_BLOCK_${bCode}_${factor.key}`;
      const avgVal = Math.max(0, Number(blk[factor.fieldBlock] ?? 0));

      let pts = [];
      if (subSeries.length >= 2) {
        pts = subSeries.map(s => ({
          xLabel: `${Number(s.elapsed_hours ?? 0).toFixed(1)}h`,
          y: Math.max(0, Number(s[factor.fieldLive] ?? avgVal))
        }));
      } else {
        const startH = (bNum - 1) * 5;
        const endH = bNum * 5;
        pts = [
          { xLabel: `${startH.toFixed(1)}h`, y: avgVal },
          { xLabel: `${((startH + endH) / 2).toFixed(1)}h`, y: avgVal },
          { xLabel: `${endH.toFixed(1)}h`, y: avgVal }
        ];
      }

      const dataUrl = renderChartToPngDataUrl({
        title: `${factor.label.toUpperCase()} — BLOCK ${String(bNum).padStart(2, "0")}/12 (5H AVG)`,
        subtitle: `Exp: ${selectedExpId} | Window: ${(bNum - 1) * 5}h–${bNum * 5}h | Mode: ${blk.mode || "CONTINUOUS"}`,
        factorLabel: factor.label,
        unit: factor.unit,
        color: factor.color,
        points: pts,
        averageValue: avgVal
      });

      const item = {
        id: pngId,
        expId: selectedExpId,
        category: "BLOCK_5H",
        factorKey: factor.key,
        factorLabel: factor.label,
        title: `Block ${String(bNum).padStart(2, "0")}/12 (5H Avg) — ${factor.label}`,
        folder: `0${fIdx + 1}_${factor.folderTag}_12_Blocks_5H`,
        filename: `${selectedExpId}_BLK${String(bNum).padStart(2, "0")}_5H_${factor.folderTag}.png`,
        dataUrl,
        timestamp: blk.timestamp_utc || new Date().toISOString()
      };

      upsertPngItem(item);
      if (sendNewToTelegram && !existingIds.has(pngId)) {
        await sendPngToTelegram(item);
      }
    }
  }

  // 2) 4 Quarters (15H each) × 5 Factors = 20 PNGs
  for (let q = 1; q <= 4; q++) {
    const minBlk = (q - 1) * 3 + 1;
    const maxBlk = q * 3;
    const qBlocks = sortedBlocks.filter(b => Number(b.block_number) >= minBlk && Number(b.block_number) <= maxBlk);
    if (qBlocks.length === 0) continue;

    for (const factor of FACTORS) {
      const pngId = `${selectedExpId}_15H_Q${q}_${factor.key}`;
      const pts = qBlocks.map(b => ({
        xLabel: `Blk ${String(b.block_number).padStart(2, "0")} (${Number(b.elapsed_hours).toFixed(0)}h)`,
        y: Math.max(0, Number(b[factor.fieldBlock] ?? 0))
      }));
      const avgVal = pts.reduce((acc, p) => acc + p.y, 0) / pts.length;

      const dataUrl = renderChartToPngDataUrl({
        title: `${factor.label.toUpperCase()} — 15H INTERVAL Q${q} (BLOCKS ${String(minBlk).padStart(2, "0")}–${String(maxBlk).padStart(2, "0")})`,
        subtitle: `Exp: ${selectedExpId} | Period: ${(q - 1) * 15}h–${q * 15}h | Blocks Included: ${qBlocks.length}/3`,
        factorLabel: factor.label,
        unit: factor.unit,
        color: factor.color,
        points: pts,
        averageValue: avgVal
      });

      const item = {
        id: pngId,
        expId: selectedExpId,
        category: "WINDOW_15H",
        factorKey: factor.key,
        factorLabel: factor.label,
        title: `15H Interval Q${q} (${(q - 1) * 15}h–${q * 15}h) — ${factor.label}`,
        folder: `06_15H_Intervals_20_Graphs`,
        filename: `${selectedExpId}_15H_Q${q}_${factor.folderTag}.png`,
        dataUrl,
        timestamp: new Date().toISOString()
      };

      upsertPngItem(item);
      if (sendNewToTelegram && !existingIds.has(pngId) && qBlocks.length === 3) {
        await sendPngToTelegram(item);
      }
    }
  }

  // 3) Final 60H Trajectory × 5 Factors = 5 PNGs
  for (const factor of FACTORS) {
    const pngId = `${selectedExpId}_FINAL_60H_${factor.key}`;
    const pts = sortedBlocks.map(b => ({
      xLabel: `B${String(b.block_number).padStart(2, "0")}`,
      y: Math.max(0, Number(b[factor.fieldBlock] ?? 0))
    }));
    const finalAvg = pts.reduce((acc, p) => acc + p.y, 0) / pts.length;

    const dataUrl = renderChartToPngDataUrl({
      title: `FINAL 60H AVG — ${factor.label.toUpperCase()} (${sortedBlocks.length}/12 BLOCKS)`,
      subtitle: `Exp: ${selectedExpId} | Full 60-Hour Experiment Trajectory & Overall Mean`,
      factorLabel: factor.label,
      unit: factor.unit,
      color: factor.color,
      points: pts,
      averageValue: finalAvg
    });

    const item = {
      id: pngId,
      expId: selectedExpId,
      category: "FINAL_60H",
      factorKey: factor.key,
      factorLabel: factor.label,
      title: `FINAL 60H AVG — ${factor.label}`,
      folder: `07_Final_60H_Averages_5_Graphs`,
      filename: `${selectedExpId}_FINAL_60H_AVG_${factor.folderTag}.png`,
      dataUrl,
      timestamp: new Date().toISOString()
    };

    upsertPngItem(item);
    if (sendNewToTelegram && !existingIds.has(pngId) && sortedBlocks.length >= 12) {
      await sendPngToTelegram(item);
    }
  }

  updatePngCountBadge();
  const modal = document.getElementById("pngModal");
  if (modal && modal.style.display === "flex") {
    renderPngGalleryGrid();
  }
}

function upsertPngItem(item) {
  if (!generatedPngs[item.expId]) generatedPngs[item.expId] = [];
  const idx = generatedPngs[item.expId].findIndex(p => p.id === item.id);
  if (idx >= 0) generatedPngs[item.expId][idx] = item;
  else generatedPngs[item.expId].push(item);
  savePngToIndexedDB(item);
}

async function sendPngToTelegram(pngItem) {
  if (!appConfig.tgToken || pngItem.expId === "DEMO_60H_SIM") return;
  try {
    const res = await fetch(pngItem.dataUrl);
    const blob = await res.blob();
    const formData = new FormData();
    formData.append("chat_id", AUTHORIZED_TG_CHAT_ID);
    formData.append("caption", `📊 ${pngItem.title}\nFile: ${pngItem.filename}`);
    formData.append("document", blob, pngItem.filename);

    await fetch(`https://api.telegram.org/bot${appConfig.tgToken}/sendDocument`, {
      method: "POST",
      body: formData
    });
  } catch (e) {
    console.warn("Telegram PNG send skipped:", e);
  }
}

// ==================== 6. Cloud Synchronization (Firebase REST) ====================
function buildUrl(path) {
  const base = appConfig.firebaseUrl.replace(/\/+$/, "");
  return appConfig.firebaseAuth
    ? `${base}${path}.json?auth=${encodeURIComponent(appConfig.firebaseAuth)}`
    : `${base}${path}.json`;
}

function setEspConnectionStatus(isOnline, statusLabel) {
  const badge = document.getElementById("espConnBadge");
  if (!badge) return;
  badge.textContent = statusLabel;
  badge.className = isOnline ? "status-online" : "status-offline";
}

function clearDisconnectedDisplay() {
  const metaMode = document.getElementById("metaMode");
  if (metaMode) {
    metaMode.textContent = "---";
    metaMode.style.color = "var(--muted-text)";
  }
  const metaBlock = document.getElementById("metaBlock");
  if (metaBlock) {
    metaBlock.textContent = "--/12 (--.-h / 60.0h)";
    metaBlock.style.color = "var(--muted-text)";
  }

  Object.keys(targetValues).forEach(k => {
    targetValues[k] = null;
    displayedValues[k] = null;
    const el = document.getElementById(k);
    if (el) el.textContent = "---";
  });

  const initEl = document.getElementById("valInitMass");
  if (initEl) initEl.textContent = "INIT: ---";
  const lossGEl = document.getElementById("valLossGrams");
  if (lossGEl) lossGEl.textContent = "--- g";
  const blkRightEl = document.getElementById("valBlockRight");
  if (blkRightEl) blkRightEl.textContent = "BLK --/12";
  const queueEl = document.getElementById("espQueueText");
  if (queueEl) queueEl.textContent = "QUEUE: --";

  const tgBadge = document.getElementById("tgSyncBadge");
  if (tgBadge) {
    tgBadge.textContent = "ESP32: STANDBY";
    tgBadge.style.color = "var(--muted-text)";
  }

  setEspConnectionStatus(false, "ESP32: DISCONNECTED");
  setNoSignalOverlays(true, "NO SENSOR SIGNAL — ESP32 DISCONNECTED");
}

function setNoSignalOverlays(visible, message) {
  ["noSignalMass", "noSignalLoss", "noSignalHumidity", "noSignalTemp", "noSignalCtrlHumidity", "noSignalCtrlTemp"].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.style.display = visible ? "flex" : "none";
    if (message) el.textContent = message;
  });
}

async function syncCloudData() {
  if (demoTimer) return;

  if (!appConfig.firebaseUrl || appConfig.firebaseUrl.includes("your-project-id")) {
    isEspConnected = false;
    document.getElementById("topStatusBanner").textContent = "OFFLINE | ESP32 DISCONNECTED (SET CLOUD URL)";
    document.getElementById("cloudStatusText").textContent = "CLOUD: NOT SET";
    clearDisconnectedDisplay();
    return;
  }

  try {
    const latestRes = await fetch(buildUrl("/live/latest"));
    if (!latestRes.ok) throw new Error("Cloud HTTP error");
    const latest = await latestRes.json();

    const expsRes = await fetch(buildUrl("/experiments"));
    if (expsRes.ok) {
      const expsData = await expsRes.json();
      if (expsData) {
        Object.keys(expsData).forEach((expId) => {
          const expObj = expsData[expId];
          if (!experimentsCache[expId]) {
            experimentsCache[expId] = { livePoints: [], blocks: [], blockSeries: {} };
          }
          if (expObj.live_ring) {
            experimentsCache[expId].livePoints = Object.values(expObj.live_ring)
              .sort((a, b) => Number(a.elapsed_hours) - Number(b.elapsed_hours));
          }
          if (expObj.block_series) {
            const parsedSeries = {};
            Object.keys(expObj.block_series).forEach(blkKey => {
              parsedSeries[blkKey] = Object.values(expObj.block_series[blkKey])
                .sort((a, b) => Number(a.elapsed_hours) - Number(b.elapsed_hours));
            });
            experimentsCache[expId].blockSeries = parsedSeries;
          }
          if (expObj.blocks) {
            const blks = Object.values(expObj.blocks)
              .sort((a, b) => Number(a.block_number) - Number(b.block_number));
            experimentsCache[expId].blocks = blks;
            blks.forEach(saveBlockToIndexedDB);
          }
        });
      }
    }

    if (latest && latest.exp_id) {
      const currentUtc = String(latest.timestamp_utc || "");
      const parsedUtcMs = Date.parse(currentUtc);

      if (!isNaN(parsedUtcMs) && Math.abs(Date.now() - parsedUtcMs) < 35000) {
        lastHeartbeatMs = Date.now();
      }
      if (currentUtc && currentUtc !== lastSeenUtc) {
        if (lastSeenUtc !== "" || (!isNaN(parsedUtcMs) && Math.abs(Date.now() - parsedUtcMs) < 35000)) {
          lastHeartbeatMs = Date.now();
        }
        lastSeenUtc = currentUtc;
      }

      isEspConnected = (Date.now() - lastHeartbeatMs) < ESP_TIMEOUT_MS;

      if (isEspConnected) {
        if (latest.exp_id !== "EXP_IDLE") {
          selectedExpId = latest.exp_id;
          if (!experimentsCache[latest.exp_id]) {
            experimentsCache[latest.exp_id] = { livePoints: [], blocks: [], blockSeries: {} };
          }
        }

        if (Date.now() > commandLockUntilMs) {
          if (latest.is_running && !latest.is_paused) {
            timerState = "RUNNING";
          } else if (latest.is_paused) {
            timerState = "PAUSED";
          } else {
            timerState = "IDLE";
          }
          const espSec = Number(latest.elapsed_seconds ?? Math.round((latest.elapsed_hours || 0) * 3600));
          if (Math.abs(localElapsedSeconds - espSec) >= 2 || timerState !== "RUNNING") {
            localElapsedSeconds = espSec;
          }
          updateStopwatchUI();
        }

        setEspConnectionStatus(true, "ESP32: CONNECTED (DUAL-BOX)");
        updateDigitalReadouts(latest);

        const bannerEl = document.getElementById("topStatusBanner");
        if (bannerEl) {
          if (timerState === "RUNNING") {
            bannerEl.textContent = "LIVE TELEMETRY | SMART BOX & CONTROL BOX ACTIVE";
          } else if (timerState === "PAUSED") {
            bannerEl.textContent = "PAUSED | PRESS RESUME TO CONTINUE TIMER";
          } else {
            const liveMassVal = Number(latest.mass_g || 0);
            bannerEl.textContent = liveMassVal > 0.5
              ? `READY | SAMPLE MASS (${liveMassVal.toFixed(1)}g) DETECTED — PRESS START`
              : "READY | CONNECTED — PRESS START TO BEGIN";
          }
        }
      } else {
        clearDisconnectedDisplay();
        document.getElementById("topStatusBanner").textContent = "STANDBY | WAITING FOR ESP32 CONNECTION";
      }
    } else {
      isEspConnected = false;
      clearDisconnectedDisplay();
      document.getElementById("topStatusBanner").textContent = "STANDBY | WAITING FOR ESP32 CONNECTION";
    }

    updateExperimentDropdown();
    await rebuildAllPngCharts(true);
    document.getElementById("cloudStatusText").textContent = "CLOUD: ONLINE";
  } catch (err) {
    isEspConnected = false;
    document.getElementById("topStatusBanner").textContent = "CLOUD UNREACHABLE | ESP32 OFFLINE";
    document.getElementById("cloudStatusText").textContent = "CLOUD: OFFLINE";
    clearDisconnectedDisplay();
  }
}

// ==================== 7. Optional Live Demo Simulator (Memory Only) ====================
function toggleLiveSimulation() {
  const btn = document.getElementById("btnDemoLive");
  const demoId = "DEMO_60H_SIM";

  if (demoTimer) {
    clearInterval(demoTimer);
    demoTimer = null;
    delete experimentsCache[demoId];
    delete generatedPngs[demoId];
    selectedExpId = "";
    if (btn) {
      btn.classList.remove("running");
      btn.textContent = "DEMO LIVE";
    }
    updateExperimentDropdown();
    clearDisconnectedDisplay();
    syncCloudData();
    return;
  }

  selectedExpId = demoId;
  demoElapsedHours = 0;
  experimentsCache[demoId] = { livePoints: [], blocks: [], blockSeries: {} };
  generatedPngs[demoId] = [];
  updateExperimentDropdown();

  if (btn) {
    btn.classList.add("running");
    btn.textContent = "STOP DEMO";
  }
  setEspConnectionStatus(true, "ESP32: SIMULATED DEMO");
  document.getElementById("topStatusBanner").textContent = "DEMO LIVE | SIMULATING ALL 6 GRAPHS";

  demoTimer = setInterval(() => {
    demoElapsedHours += 0.5;
    if (demoElapsedHours > 60) demoElapsedHours = 0.5;

    const blkNum = Math.min(12, Math.floor((demoElapsedHours - 0.01) / 5) + 1);
    const bCode = `blk_${String(blkNum).padStart(2, "0")}`;
    const initMass = 90.0;
    const lossPct = Math.min(78.0, (demoElapsedHours / 60.0) * 68.0 + Math.sin(demoElapsedHours * 0.8) * 1.4);
    const massG = initMass * (1 - lossPct / 100.0);

    const smartH = Math.max(18.0, 62.0 - (demoElapsedHours / 60.0) * 38.0);
    const smartT = 44.0 + Math.sin(demoElapsedHours * 0.45) * 4.0;
    const ctrlH  = 58.0 + Math.cos(demoElapsedHours * 0.4) * 4.0;
    const ctrlT  = 26.0 + Math.sin(demoElapsedHours * 0.35) * 2.0;

    const pt = {
      exp_id: demoId,
      timestamp_utc: new Date().toISOString(),
      is_running: true,
      is_paused: false,
      elapsed_hours: demoElapsedHours,
      block_number: blkNum,
      mode: "CONTINUOUS",
      mass_g: massG,
      initial_mass_g: initMass,
      mass_loss_g: initMass - massG,
      mass_loss_pct: lossPct,
      humidity_pct: smartH,
      temp_c: smartT,
      ctrl_humidity_pct: ctrlH,
      ctrl_temp_c: ctrlT,
      queue_pending: 0
    };

    const exp = experimentsCache[demoId];
    exp.livePoints.push(pt);
    if (exp.livePoints.length > 90) exp.livePoints.shift();

    if (!exp.blockSeries[bCode]) exp.blockSeries[bCode] = [];
    exp.blockSeries[bCode].push(pt);

    updateDigitalReadouts(pt);
  }, 600);
}

// ==================== 8. Smooth Monitor Readouts & Spline Waveforms ====================
function updateExperimentDropdown() {
  const sel = document.getElementById("expSelector");
  if (!sel) return;
  const ids = Object.keys(experimentsCache).filter(id => id !== "EXP_IDLE").sort().reverse();
  if (ids.length === 0) {
    sel.innerHTML = `<option value="">NO RECORDED EXPERIMENTS YET</option>`;
    updatePngCountBadge();
    return;
  }
  if (!selectedExpId || !experimentsCache[selectedExpId]) {
    selectedExpId = ids[0];
  }
  sel.innerHTML = ids.map(id => `<option value="${id}" ${id === selectedExpId ? "selected" : ""}>${id}</option>`).join("");
  updatePngCountBadge();
}

async function onExperimentChanged() {
  selectedExpId = document.getElementById("expSelector").value;
  const exp = experimentsCache[selectedExpId];
  if (exp && (isEspConnected || demoTimer)) {
    const lastRec = exp.livePoints.at(-1) || exp.blocks.at(-1);
    if (lastRec) updateDigitalReadouts(lastRec);
  } else {
    clearDisconnectedDisplay();
  }
  await rebuildAllPngCharts(false);
}

function updateDigitalReadouts(rec) {
  setNoSignalOverlays(false);

  const isActiveExp = Boolean(rec.is_running || rec.is_paused || demoTimer);
  const mass        = Math.max(0, Number(rec.mass_g ?? rec.avg_mass_g ?? 0));
  const initMass    = isActiveExp ? Math.max(0, Number(rec.initial_mass_g ?? mass)) : 0;
  const rawLossG    = isActiveExp ? (rec.mass_loss_g !== undefined ? Number(rec.mass_loss_g) : (initMass - mass)) : 0;
  const lossG       = Math.max(0, rawLossG);
  const rawLossP    = isActiveExp ? (rec.mass_loss_pct !== undefined ? Number(rec.mass_loss_pct) : (initMass > 0.1 ? (lossG / initMass) * 100 : 0)) : 0;
  const lossPct     = Math.max(0, rawLossP);

  const smartHum  = Number(rec.humidity_pct ?? rec.avg_humidity_pct ?? 0);
  const smartTemp = Number(rec.temp_c ?? rec.avg_temp_c ?? 0);
  const ctrlHum   = Number(rec.ctrl_humidity_pct ?? rec.avg_ctrl_humidity_pct ?? 0);
  const ctrlTemp  = Number(rec.ctrl_temp_c ?? rec.avg_ctrl_temp_c ?? 0);
  const blk       = Number(rec.block_number ?? 1);
  const elapsed   = Number(rec.elapsed_hours ?? 0);
  const pending   = Number(rec.queue_pending ?? 0);

  if (!isActiveExp) {
    preStartPoints.push({
      mass_g: mass,
      mass_loss_pct: 0,
      humidity_pct: smartHum,
      temp_c: smartTemp,
      ctrl_humidity_pct: ctrlHum,
      ctrl_temp_c: ctrlTemp
    });
    if (preStartPoints.length > 60) preStartPoints.shift();
  }

  document.getElementById("metaMode").textContent = rec.mode || "CONTINUOUS";
  document.getElementById("metaMode").style.color = "var(--cyan-loss)";
  document.getElementById("metaBlock").textContent = `${String(blk).padStart(2, "0")}/12 (${elapsed.toFixed(2)}h / 60.0h)`;
  document.getElementById("metaBlock").style.color = "var(--white-text)";

  targetValues.valMass         = mass;
  targetValues.valLoss         = lossPct;
  targetValues.valHumidity     = smartHum;
  targetValues.valTemp         = smartTemp;
  targetValues.valCtrlHumidity = ctrlHum;
  targetValues.valCtrlTemp     = ctrlTemp;

  document.getElementById("valInitMass").textContent = isActiveExp
    ? `INIT: ${initMass.toFixed(1)}`
    : (mass > 0.5 ? "INIT: PRE-LOAD" : "INIT: READY");
  document.getElementById("valLossGrams").textContent = `-${lossG.toFixed(1)}g`;
  document.getElementById("valBlockRight").textContent = `BLK ${String(blk).padStart(2, "0")}/12`;
  document.getElementById("espQueueText").textContent = `QUEUE: ${pending}`;

  const tgBadge = document.getElementById("tgSyncBadge");
  if (tgBadge) {
    tgBadge.textContent = pending === 0 ? "DUAL-BOX: SYNCED" : `PENDING QUEUE: ${pending}`;
    tgBadge.style.color = pending === 0 ? "var(--green-mass)" : "#f87171";
  }
}

function stepSmoothNumberTweening() {
  Object.keys(targetValues).forEach(id => {
    const target = targetValues[id];
    if (target === null) return;
    if (displayedValues[id] === null) {
      displayedValues[id] = target;
    } else {
      displayedValues[id] += (target - displayedValues[id]) * 0.22;
      if (Math.abs(target - displayedValues[id]) < 0.02) {
        displayedValues[id] = target;
      }
    }
    const el = document.getElementById(id);
    if (el) el.textContent = displayedValues[id].toFixed(1);
  });
}

function setGraphPeriod(period, btnEl) {
  activePeriod = period;
  document.querySelectorAll(".softkey[data-period]").forEach(b => b.classList.remove("active"));
  if (btnEl) btnEl.classList.add("active");

  const labels = {
    "LIVE": "LIVE STREAM",
    "5H": "5 HOURS (1 BLOCK)",
    "15H": "15 HOURS (3 BLOCKS)",
    "60H": "60 HOURS (ALL 12 BLOCKS)"
  };
  document.getElementById("metaPeriod").textContent = labels[period] || "LIVE STREAM";
}

function getFilteredDataSeries() {
  if (!isEspConnected && !demoTimer) return [];
  if (timerState === "IDLE" && !demoTimer) {
    return preStartPoints;
  }

  const exp = experimentsCache[selectedExpId];
  if (!exp) return preStartPoints;
  if (activePeriod === "LIVE") {
    return exp.livePoints.length > 0 ? exp.livePoints : (exp.blocks.length > 0 ? exp.blocks : preStartPoints);
  }
  const source = exp.blocks.length > 0 ? exp.blocks : exp.livePoints;
  if (source.length === 0) return [];
  const maxH = Math.max(...source.map(r => Number(r.elapsed_hours || 0)));
  const windowH = activePeriod === "5H" ? 5 : activePeriod === "15H" ? 15 : 60;
  return source.filter(r => Number(r.elapsed_hours || 0) >= (maxH - windowH));
}

function animateMonitorLoop() {
  sweepPhase = (sweepPhase + 0.0035) % 1;
  stepSmoothNumberTweening();

  const series = getFilteredDataSeries();

  drawSmoothWaveform("canvasMass",         series.map(d => Math.max(0, Number(d.mass_g ?? d.avg_mass_g ?? 0))), "#2ee65b", sweepPhase);
  drawSmoothWaveform("canvasLoss",         series.map(d => Math.max(0, Number(d.mass_loss_pct ?? 0))), "#38bdf8", sweepPhase);
  drawSmoothWaveform("canvasHumidity",     series.map(d => Number(d.humidity_pct ?? d.avg_humidity_pct ?? 0)), "#e879f9", sweepPhase);
  drawSmoothWaveform("canvasTemp",         series.map(d => Number(d.temp_c ?? d.avg_temp_c ?? 0)), "#facc15", sweepPhase);
  drawSmoothWaveform("canvasCtrlHumidity", series.map(d => Number(d.ctrl_humidity_pct ?? d.avg_ctrl_humidity_pct ?? 0)), "#2dd4bf", sweepPhase);
  drawSmoothWaveform("canvasCtrlTemp",     series.map(d => Number(d.ctrl_temp_c ?? d.avg_ctrl_temp_c ?? 0)), "#fb923c", sweepPhase);

  requestAnimationFrame(animateMonitorLoop);
}

function hexToRgba(hex, alpha) {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.substring(0, 2), 16);
  const g = parseInt(clean.substring(2, 4), 16);
  const b = parseInt(clean.substring(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function drawSmoothWaveform(canvasId, values, strokeColor, phase) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return;
  const box = canvas.parentElement;
  const w = box.clientWidth;
  const h = box.clientHeight;
  if (w <= 10 || h <= 10) return;

  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
  }

  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  // Subtle medical monitor grid
  ctx.strokeStyle = "rgba(148, 163, 184, 0.06)";
  ctx.lineWidth = 1;
  for (let x = 0; x < w; x += 64) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
  for (let y = 0; y < h; y += 32) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }

  if (values.length === 0) return;

  // Radar sweep light
  const sweepX = phase * w;
  const sweepGrad = ctx.createLinearGradient(sweepX - 70, 0, sweepX, 0);
  sweepGrad.addColorStop(0, "rgba(255,255,255,0)");
  sweepGrad.addColorStop(1, "rgba(255,255,255,0.045)");
  ctx.fillStyle = sweepGrad;
  ctx.fillRect(Math.max(0, sweepX - 70), 0, 70, h);

  let min = Math.min(...values);
  let max = Math.max(...values);
  if (Math.abs(max - min) < 0.2) { min -= 1; max += 1; }

  const padTop = 30;
  const padBottom = 14;
  const drawH = Math.max(12, h - padTop - padBottom);

  const pts = values.map((v, i) => {
    const x = values.length === 1
      ? w - 28
      : 14 + (i / (values.length - 1)) * (w - 36);
    const norm = (v - min) / (max - min);
    const y = padTop + (1 - norm) * drawH;
    return { x, y };
  });

  // Smooth spline path
  ctx.beginPath();
  if (pts.length === 1) {
    ctx.moveTo(14, pts[0].y);
    ctx.lineTo(pts[0].x, pts[0].y);
  } else {
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 0; i < pts.length - 1; i++) {
      const xc = (pts[i].x + pts[i + 1].x) / 2;
      const yc = (pts[i].y + pts[i + 1].y) / 2;
      ctx.quadraticCurveTo(pts[i].x, pts[i].y, xc, yc);
    }
    const last = pts[pts.length - 1];
    ctx.lineTo(last.x, last.y);
  }

  ctx.save();
  ctx.shadowColor = hexToRgba(strokeColor, 0.42);
  ctx.shadowBlur = 7;
  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = 2.5;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.stroke();
  ctx.restore();

  // Soft vertical area gradient fill beneath curve
  const firstPt = pts.length === 1 ? { x: 14, y: pts[0].y } : pts[0];
  const lastPt = pts[pts.length - 1];
  ctx.lineTo(lastPt.x, h);
  ctx.lineTo(firstPt.x, h);
  ctx.closePath();

  const areaGrad = ctx.createLinearGradient(0, padTop, 0, h);
  areaGrad.addColorStop(0, hexToRgba(strokeColor, 0.20));
  areaGrad.addColorStop(1, hexToRgba(strokeColor, 0.0));
  ctx.fillStyle = areaGrad;
  ctx.fill();

  // Pulsing live endpoint dot
  const pulseRadius = 4.0 + Math.sin(phase * Math.PI * 8) * 1.5;
  ctx.fillStyle = hexToRgba(strokeColor, 0.25);
  ctx.beginPath();
  ctx.arc(lastPt.x, lastPt.y, pulseRadius + 4, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = strokeColor;
  ctx.beginPath();
  ctx.arc(lastPt.x, lastPt.y, pulseRadius, 0, Math.PI * 2);
  ctx.fill();
}

// ==================== 9. PNG Gallery & ZIP / CSV Downloads ====================
async function openPngGalleryModal() {
  await rebuildAllPngCharts(false);
  const modal = document.getElementById("pngModal");
  if (modal) modal.style.display = "flex";
  renderPngGalleryGrid();
}

function closePngGalleryModal() {
  const modal = document.getElementById("pngModal");
  if (modal) modal.style.display = "none";
}

function filterPngGallery(filter, btn) {
  currentGalleryFilter = filter;
  document.querySelectorAll(".gallery-tabs .tab-btn").forEach(b => b.classList.remove("active"));
  if (btn) btn.classList.add("active");
  renderPngGalleryGrid();
}

function renderPngGalleryGrid() {
  const container = document.getElementById("pngGridContainer");
  if (!container) return;
  const allPngs = generatedPngs[selectedExpId] || [];

  const filtered = allPngs.filter(item => {
    if (currentGalleryFilter === "ALL") return true;
    if (["BLOCK_5H", "WINDOW_15H", "FINAL_60H"].includes(currentGalleryFilter)) {
      return item.category === currentGalleryFilter;
    }
    return item.factorKey === currentGalleryFilter;
  });

  const titleEl = document.getElementById("pngModalTitle");
  if (titleEl) {
    titleEl.textContent = `PNG Archive [${selectedExpId || "NONE"}] — Showing ${filtered.length} of ${allPngs.length} Saved PNG Graphs`;
  }

  if (filtered.length === 0) {
    container.innerHTML = `<div style="color:#94a3b8; padding:20px;">No PNG graphs generated yet. Press START to record block data.</div>`;
    return;
  }

  container.innerHTML = filtered.map(item => `
    <div style="background:#0f172a; border:1px solid #1e293b; border-radius:8px; padding:10px;">
      <img src="${item.dataUrl}" style="width:100%; border-radius:6px; display:block;" />
      <div style="color:#e2e8f0; font-size:12px; margin:8px 0 4px;">${item.title}</div>
      <a href="${item.dataUrl}" download="${item.filename}" style="color:#38bdf8; font-size:12px; text-decoration:none;">⬇ Download PNG</a>
    </div>
  `).join("");
}

async function downloadAllPngsZip() {
  await rebuildAllPngCharts(false);
  const list = generatedPngs[selectedExpId] || [];
  if (list.length === 0) {
    alert("No PNG graphs available to download yet.");
    return;
  }
  if (typeof JSZip !== "undefined") {
    const zip = new JSZip();
    list.forEach(item => {
      const base64Data = item.dataUrl.split(",")[1];
      zip.folder(item.folder).file(item.filename, base64Data, { base64: true });
    });
    const content = await zip.generateAsync({ type: "blob" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(content);
    a.download = `${selectedExpId}_GRAPES_SPS_85_Charts.zip`;
    a.click();
  } else {
    list.forEach((item, idx) => {
      setTimeout(() => {
        const a = document.createElement("a");
        a.href = item.dataUrl;
        a.download = item.filename;
        a.click();
      }, idx * 250);
    });
  }
}

function exportCsvData() {
  const exp = experimentsCache[selectedExpId];
  if (!exp) {
    alert("No experiment data available to export.");
    return;
  }
  const rows = exp.blocks.length > 0 ? exp.blocks : exp.livePoints;
  if (rows.length === 0) {
    alert("No recorded rows found.");
    return;
  }

  const headers = [
    "exp_id", "timestamp_utc", "elapsed_hours", "block_number",
    "mass_g", "initial_mass_g", "mass_loss_pct",
    "smart_f1_humidity_pct", "smart_f2_temp_c",
    "ctrl_f1_humidity_pct", "ctrl_f2_temp_c"
  ];
  const csvLines = [headers.join(",")];
  rows.forEach(r => {
    csvLines.push([
      r.exp_id,
      r.timestamp_utc || "",
      r.elapsed_hours ?? 0,
      r.block_number ?? 1,
      r.avg_mass_g ?? r.mass_g ?? 0,
      r.initial_mass_g ?? 0,
      r.mass_loss_pct ?? 0,
      r.avg_humidity_pct ?? r.humidity_pct ?? 0,
      r.avg_temp_c ?? r.temp_c ?? 0,
      r.avg_ctrl_humidity_pct ?? r.ctrl_humidity_pct ?? 0,
      r.avg_ctrl_temp_c ?? r.ctrl_temp_c ?? 0
    ].join(","));
  });

  const blob = new Blob([csvLines.join("\n")], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${selectedExpId}_dual_box_telemetry.csv`;
  a.click();
}

// ==================== 10. Cloud & Telegram Settings Modal ====================
function openSettingsModal() {
  const modal = document.getElementById("settingsModal");
  if (!modal) return;
  document.getElementById("cfgFirebaseUrl").value = appConfig.firebaseUrl;
  document.getElementById("cfgFirebaseAuth").value = appConfig.firebaseAuth;
  document.getElementById("cfgTgToken").value = appConfig.tgToken;
  modal.style.display = "flex";
}

function closeSettingsModal() {
  const modal = document.getElementById("settingsModal");
  if (modal) modal.style.display = "none";
}

function saveSettings() {
  const urlVal = document.getElementById("cfgFirebaseUrl").value.trim();
  const authVal = document.getElementById("cfgFirebaseAuth").value.trim();
  const tgVal = document.getElementById("cfgTgToken").value.trim();

  if (urlVal) {
    appConfig.firebaseUrl = urlVal;
    localStorage.setItem("grapes_firebase_url", appConfig.firebaseUrl);
  }
  appConfig.firebaseAuth = authVal;
  localStorage.setItem("grapes_firebase_auth", appConfig.firebaseAuth);

  if (tgVal) {
    appConfig.tgToken = tgVal;
    localStorage.setItem("grapes_tg_token", appConfig.tgToken);
  }
  closeSettingsModal();
  syncCloudData();
}

function setupModalDismissHandlers() {
  ["pngModal", "settingsModal"].forEach(id => {
    const modal = document.getElementById(id);
    if (modal) {
      modal.addEventListener("click", (e) => {
        if (e.target === modal) modal.style.display = "none";
      });
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closePngGalleryModal();
      closeSettingsModal();
    }
  });
}

// ==================== 11. Application Bootstrap ====================
window.addEventListener("DOMContentLoaded", async () => {
  injectSmoothEnhancements();
  setupModalDismissHandlers();
  updateStopwatchUI();
  startSystemClockAndStopwatch();

  await initIndexedDB();
  clearDisconnectedDisplay();
  await syncCloudData();
  setInterval(syncCloudData, 3000);
  requestAnimationFrame(animateMonitorLoop);
});