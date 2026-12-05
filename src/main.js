import { removeBackground, preload } from '@imgly/background-removal';
import './style.css';

const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_EDGE = 2048;
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MODEL = 'isnet_fp16';
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

const $ = (id) => document.getElementById(id);

/* ---------- shared helpers ---------- */

function validate(file) {
  if (!file) return 'No file was received.';
  if (/heic|heif/i.test(file.type + file.name)) {
    return 'HEIC photos are not supported yet. Export the photo as JPG from your phone or photo app first.';
  }
  if (!ALLOWED_TYPES.includes(file.type)) return 'Please use a JPG, PNG or WebP photo.';
  if (file.size === 0) return 'That file is empty.';
  if (file.size > MAX_FILE_BYTES) return 'That photo is larger than 25 MB. Try a smaller version.';
  return null;
}

function fmtBytes(n) {
  if (n < 1024) return n + ' B';
  if (n < 1048576) return Math.round(n / 1024) + ' KB';
  return (n / 1048576).toFixed(1) + ' MB';
}

function baseName(name) {
  return name.replace(/\.[^.]+$/, '') || 'photo';
}

function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function setRatio(cmp, img) {
  if (img.naturalWidth && img.naturalHeight) {
    cmp.style.setProperty('--r', String(img.naturalWidth / img.naturalHeight));
  }
}

function wireCompare(cmp) {
  const range = cmp.querySelector('.cmp-range');
  const sync = () => cmp.style.setProperty('--pos', range.value + '%');
  range.addEventListener('input', sync);
  sync();
}

/* ---------- tabs ---------- */

const tabs = Array.from(document.querySelectorAll('[role="tab"]'));

function selectTab(tab) {
  tabs.forEach((t) => {
    const on = t === tab;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
    $(t.getAttribute('aria-controls')).hidden = !on;
  });
}

tabs.forEach((tab, i) => {
  tab.addEventListener('click', () => selectTab(tab));
  tab.addEventListener('keydown', (e) => {
    let next = null;
    if (e.key === 'ArrowRight') next = tabs[(i + 1) % tabs.length];
    if (e.key === 'ArrowLeft') next = tabs[(i - 1 + tabs.length) % tabs.length];
    if (next) {
      e.preventDefault();
      selectTab(next);
      next.focus();
    }
  });
});

/* ---------- remove background ---------- */

const dropzone = $('dropzone');
const fileInput = $('fileInput');
const dzIdle = $('dzIdle');
const dzWorking = $('dzWorking');
const dzResult = $('dzResult');
const statusText = $('statusText');
const elapsedText = $('elapsedText');
const barFill = $('barFill');
const firstRunHint = $('firstRunHint');
const resultImg = $('resultImg');
const beforeImg = $('beforeImg');
const resultCmp = $('resultCmp');
const resultStage = $('resultStage');
const resultRange = $('resultRange');
const actions = $('actions');
const bgRow = $('bgRow');
const customSw = $('customSw');
const customColor = $('customColor');
const downloadBtn = $('downloadBtn');
const resetBtn = $('resetBtn');
const errorText = $('errorText');

let state = 'idle';
let busy = false;
let currentUrl = null;
let beforeUrl = null;
let currentBlob = null;
let currentFilename = 'cutout.png';
let bgColor = null;
let modelReady = false;
let dragDepth = 0;
let timerId = null;
let preloadStarted = false;
let configPromise = null;

function showState(next) {
  state = next;
  dzIdle.classList.toggle('hidden', next !== 'idle');
  dzWorking.classList.toggle('hidden', next !== 'working');
  dzResult.classList.toggle('hidden', next !== 'result');
  actions.classList.toggle('hidden', next !== 'result');
  bgRow.classList.toggle('hidden', next !== 'result');
  hideError();
}

function showError(message) {
  errorText.textContent = message;
  errorText.classList.remove('hidden');
}

function hideError() {
  errorText.classList.add('hidden');
}

function setFirstRunHint(visible) {
  firstRunHint.style.display = visible ? '' : 'none';
}

function setProgress(pct, label) {
  barFill.classList.remove('indeterminate');
  barFill.style.width = Math.min(100, Math.max(0, pct)) + '%';
  if (label) statusText.textContent = label;
}

function setIndeterminate(label) {
  barFill.classList.add('indeterminate');
  if (label) statusText.textContent = label;
}

function startTimer() {
  stopTimer();
  const started = Date.now();
  elapsedText.textContent = 'Elapsed: 0s';
  timerId = setInterval(() => {
    elapsedText.textContent = 'Elapsed: ' + Math.round((Date.now() - started) / 1000) + 's';
  }, 1000);
}

function stopTimer() {
  if (timerId) {
    clearInterval(timerId);
    timerId = null;
  }
}

async function detectConfig() {
  const forced = new URLSearchParams(location.search).get('device');
  let device = forced === 'cpu' || forced === 'gpu' ? forced : 'cpu';
  if (!forced) {
    try {
      if (navigator.gpu && (await navigator.gpu.requestAdapter())) device = 'gpu';
    } catch {
      device = 'cpu';
    }
  }
  console.info('[cutout] device:', device, '| crossOriginIsolated:', self.crossOriginIsolated);
  return { device, model: MODEL };
}

function getConfig() {
  if (!configPromise) configPromise = detectConfig();
  return configPromise;
}

async function warmUp() {
  if (preloadStarted) return;
  preloadStarted = true;
  try {
    await preload(await getConfig());
    modelReady = true;
  } catch (err) {
    console.warn('[cutout] preload failed', err);
    preloadStarted = false;
  }
}

async function prepareImage(file) {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, file.type, 0.95));
  canvas.width = 0;
  canvas.height = 0;
  if (!blob) throw new Error('Could not prepare the image');
  return { input: blob, scaled: scale < 1, width: w, height: h };
}

async function opaqueRatio(blob) {
  const size = 64;
  const bmp = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, size, size);
  bmp.close();
  const data = ctx.getImageData(0, 0, size, size).data;
  let opaque = 0;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] > 24) opaque++;
  }
  return opaque / (size * size);
}

function describeError(err, stage) {
  const text = String((err && err.message) || err || '');
  const isRange = err && err.name === 'RangeError';
  if (stage === 'prepare') {
    if (isRange) return 'This photo is too large for your device to open. Try a smaller one.';
    return 'This file could not be read as an image. It may be damaged.';
  }
  if (!navigator.onLine) {
    return 'You appear to be offline. The first run needs a connection to download the model. Reconnect and try again.';
  }
  if (isRange || /memory|allocation|out of/i.test(text)) {
    return 'Your device ran out of memory on this photo. Try a smaller one.';
  }
  if (/fetch|network|resource/i.test(text)) {
    return 'The model could not be downloaded. Check your connection and try again.';
  }
  return 'Something went wrong removing the background. Please try again.';
}

function setBg(color, fromCustom) {
  bgColor = color || null;
  resultStage.classList.toggle('is-transparent', !bgColor);
  resultStage.style.backgroundColor = bgColor || '';
  bgRow.querySelectorAll('button.sw').forEach((b) => {
    const val = b.dataset.color || '';
    b.classList.toggle('active', !fromCustom && (bgColor ? val.toLowerCase() === bgColor.toLowerCase() : val === ''));
  });
  customSw.classList.toggle('active', Boolean(fromCustom));
}

async function buildDownloadBlob() {
  if (!bgColor) return currentBlob;
  const bmp = await createImageBitmap(currentBlob);
  const canvas = document.createElement('canvas');
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = bgColor;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  canvas.width = 0;
  canvas.height = 0;
  if (!blob) throw new Error('Could not build the image');
  return blob;
}

async function processFile(file, extraNote) {
  if (busy) {
    showError('Still working on your current photo. Please wait for it to finish.');
    return;
  }
  const problem = validate(file);
  if (problem) {
    showError(problem);
    return;
  }

  busy = true;
  currentFilename = 'cutout-' + baseName(file.name) + '.png';
  const notes = [];
  if (extraNote) notes.push(extraNote);
  let stage = 'prepare';
  let computing = false;

  showState('working');
  setIndeterminate('Preparing your photo...');
  elapsedText.textContent = '';
  setFirstRunHint(!modelReady);

  try {
    const t0 = performance.now();
    const prepared = await prepareImage(file);
    const t1 = performance.now();
    if (prepared.scaled) {
      notes.push('Photos larger than ' + MAX_EDGE + ' px are reduced to that size for speed.');
    }

    stage = 'remove';
    setProgress(0, 'Loading the model...');
    const config = await getConfig();

    const blob = await removeBackground(prepared.input, {
      ...config,
      progress: (key, current, total) => {
        if (key && key.toLowerCase().includes('fetch')) {
          if (total > 0) {
            const pct = (current / total) * 100;
            setProgress(pct, 'Downloading the model... ' + Math.round(pct) + '%');
          }
        } else if (!computing) {
          computing = true;
          setFirstRunHint(false);
          setIndeterminate('Removing the background...');
          startTimer();
        }
      },
    });
    const t2 = performance.now();

    console.info(
      '[cutout] timings',
      JSON.stringify({
        prepareMs: Math.round(t1 - t0),
        removeBackgroundMs: Math.round(t2 - t1),
        originalBytes: file.size,
        sentBytes: prepared.input.size,
        sentPx: prepared.width + 'x' + prepared.height,
        device: config.device,
        model: config.model,
      })
    );

    modelReady = true;
    stopTimer();

    let ratio = 1;
    try {
      ratio = await opaqueRatio(blob);
    } catch (checkErr) {
      console.error(checkErr);
    }
    if (ratio < 0.01) {
      notes.push('No clear subject was found, so the result is mostly empty. Cutout works best when the subject stands out from the background.');
    }

    if (currentUrl) URL.revokeObjectURL(currentUrl);
    if (beforeUrl) URL.revokeObjectURL(beforeUrl);
    currentBlob = blob;
    currentUrl = URL.createObjectURL(blob);
    beforeUrl = URL.createObjectURL(file);
    resultImg.src = currentUrl;
    beforeImg.src = beforeUrl;
    setBg(null);
    resultRange.value = '50';
    resultRange.dispatchEvent(new Event('input'));
    showState('result');
    if (notes.length) showError(notes.join(' '));
    downloadBtn.focus({ preventScroll: true });
  } catch (err) {
    console.error(err);
    stopTimer();
    showState('idle');
    showError(describeError(err, stage));
    dzIdle.focus({ preventScroll: true });
  } finally {
    stopTimer();
    busy = false;
  }
}

function handleFiles(fileList) {
  const files = fileList ? Array.from(fileList) : [];
  if (files.length === 0) return false;
  const note = files.length > 1 ? 'Only the first photo was used. Cutout handles one photo at a time.' : '';
  processFile(files[0], note);
  return true;
}

resultImg.addEventListener('load', () => setRatio(resultCmp, resultImg));
wireCompare(resultCmp);

['pointerenter', 'focusin', 'click'].forEach((evt) => dropzone.addEventListener(evt, warmUp));

dzIdle.addEventListener('click', () => {
  if (state === 'idle') fileInput.click();
});

dzIdle.addEventListener('keydown', (e) => {
  if (state !== 'idle') return;
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    fileInput.click();
  }
});

fileInput.addEventListener('change', (e) => {
  handleFiles(e.target.files);
  fileInput.value = '';
});

dropzone.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragDepth++;
  dropzone.classList.add('dragging');
});

dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
});

dropzone.addEventListener('dragleave', (e) => {
  e.preventDefault();
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dropzone.classList.remove('dragging');
});

dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  dropzone.classList.remove('dragging');
  const ok = handleFiles(e.dataTransfer && e.dataTransfer.files);
  if (!ok) {
    showError('Please drop an image file from your device, not a web link. Save the image first, then drop it here.');
  }
});

['dragover', 'drop'].forEach((evt) => window.addEventListener(evt, (e) => e.preventDefault()));

bgRow.addEventListener('click', (e) => {
  const btn = e.target.closest('button.sw');
  if (btn) setBg(btn.dataset.color || null, false);
});

customColor.addEventListener('input', () => setBg(customColor.value, true));

downloadBtn.addEventListener('click', async () => {
  if (!currentBlob) return;
  try {
    const blob = await buildDownloadBlob();
    const name = bgColor ? currentFilename.replace(/\.png$/, '-bg.png') : currentFilename;
    saveBlob(blob, name);
  } catch (err) {
    console.error(err);
    showError('The image could not be saved. Please try again.');
  }
});

resetBtn.addEventListener('click', () => {
  if (currentUrl) URL.revokeObjectURL(currentUrl);
  if (beforeUrl) URL.revokeObjectURL(beforeUrl);
  currentUrl = null;
  beforeUrl = null;
  currentBlob = null;
  resultImg.removeAttribute('src');
  beforeImg.removeAttribute('src');
  setBg(null);
  showState('idle');
  dzIdle.focus({ preventScroll: true });
});

/* ---------- convert and compress ---------- */

async function encode(file, { type, quality, maxEdge }) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = maxEdge ? Math.min(1, maxEdge / Math.max(bmp.width, bmp.height)) : 1;
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (type === 'image/jpeg') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
  }
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, quality));
  canvas.width = 0;
  canvas.height = 0;
  if (!blob || blob.type !== type) throw new Error('unsupported');
  return { blob, w, h };
}

function initTool(panel, mode) {
  const q = (sel) => panel.querySelector(sel);
  const drop = q('.drop');
  const input = q('input[type="file"]');
  const opts = q('.opts');
  const out = q('.out');
  const fmt = q('.opt-format');
  const quality = q('.opt-quality');
  const qOut = q('.q-val');
  const edge = q('.opt-edge');
  const prev = q('.prev');
  const info = q('.info');
  const dl = q('.dl');
  const again = q('.again');
  const err = q('.error');

  let file = null;
  let result = null;
  let type = 'image/jpeg';
  let prevUrl = null;
  let token = 0;
  let timer = null;

  const fail = (m) => {
    err.textContent = m;
    err.classList.remove('hidden');
  };
  const clearFail = () => err.classList.add('hidden');

  function syncQuality() {
    const lossy = type !== 'image/png';
    quality.disabled = !lossy;
    qOut.textContent = lossy ? quality.value : 'n/a';
    quality.closest('.q-wrap').classList.toggle('dim', !lossy);
  }

  async function run() {
    if (!file) return;
    const mine = ++token;
    clearFail();
    type = mode === 'convert' ? fmt.value : file.type;
    syncQuality();
    try {
      const res = await encode(file, {
        type,
        quality: Number(quality.value) / 100,
        maxEdge: edge ? Number(edge.value) || 0 : 0,
      });
      if (mine !== token) return;
      result = res;
      if (prevUrl) URL.revokeObjectURL(prevUrl);
      prevUrl = URL.createObjectURL(res.blob);
      prev.src = prevUrl;
      prev.parentElement.classList.toggle('is-transparent', type !== 'image/jpeg');

      const label = EXT[type].toUpperCase();
      if (mode === 'compress') {
        const bigger = res.blob.size >= file.size;
        dl.disabled = bigger;
        if (bigger) {
          info.textContent = 'This photo is already about as small as it gets. Lower the quality or pick a smaller size to shrink it.';
        } else {
          const pct = Math.round((1 - res.blob.size / file.size) * 100);
          info.textContent = fmtBytes(file.size) + ' to ' + fmtBytes(res.blob.size) + ' (' + pct + '% smaller), ' + res.w + ' x ' + res.h + ' px';
        }
      } else {
        dl.disabled = false;
        info.textContent = fmtBytes(file.size) + ' to ' + fmtBytes(res.blob.size) + ' as ' + label + ', ' + res.w + ' x ' + res.h + ' px';
      }
    } catch (e) {
      if (mine !== token) return;
      console.error(e);
      result = null;
      dl.disabled = true;
      if (e && e.message === 'unsupported') fail('Your browser cannot save that format. Pick a different one.');
      else if (e && e.name === 'RangeError') fail('This photo is too large for your device to open. Try a smaller one.');
      else fail('This file could not be read as an image. It may be damaged.');
    }
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(run, 150);
  }

  function load(f) {
    const problem = validate(f);
    if (problem) {
      fail(problem);
      return;
    }
    file = f;
    drop.classList.add('hidden');
    opts.classList.remove('hidden');
    out.classList.remove('hidden');
    run();
  }

  function reset() {
    token++;
    clearTimeout(timer);
    file = null;
    result = null;
    if (prevUrl) URL.revokeObjectURL(prevUrl);
    prevUrl = null;
    prev.removeAttribute('src');
    opts.classList.add('hidden');
    out.classList.add('hidden');
    drop.classList.remove('hidden');
    clearFail();
    drop.focus({ preventScroll: true });
  }

  drop.addEventListener('click', () => input.click());
  drop.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      input.click();
    }
  });
  input.addEventListener('change', (e) => {
    const f = e.target.files && e.target.files[0];
    if (f) load(f);
    input.value = '';
  });
  drop.addEventListener('dragover', (e) => {
    e.preventDefault();
    drop.classList.add('dragging');
  });
  drop.addEventListener('dragleave', (e) => {
    if (!drop.contains(e.relatedTarget)) drop.classList.remove('dragging');
  });
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('dragging');
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) load(f);
    else fail('Please drop an image file from your device, not a web link.');
  });

  [fmt, quality, edge].forEach((el) => {
    if (el) {
      el.addEventListener('input', schedule);
      el.addEventListener('change', schedule);
    }
  });
  quality.addEventListener('input', () => {
    qOut.textContent = quality.value;
  });

  dl.addEventListener('click', () => {
    if (!result || !file) return;
    const suffix = mode === 'compress' ? '-compressed' : '';
    saveBlob(result.blob, baseName(file.name) + suffix + '.' + EXT[type]);
  });
  again.addEventListener('click', reset);
}

initTool($('panel-convert'), 'convert');
initTool($('panel-compress'), 'compress');

/* ---------- sample slider ---------- */

const sampleCmp = $('sampleCmp');
wireCompare(sampleCmp);

Promise.all(
  [
    ['sampleBefore', 'sample-before.jpg'],
    ['sampleAfter', 'sample-after.png'],
  ].map(
    ([id, src]) =>
      new Promise((resolve, reject) => {
        const img = $(id);
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = src;
      })
  )
)
  .then(([before]) => {
    setRatio(sampleCmp, before);
    $('sample').hidden = false;
  })
  .catch(() => {});

/* ---------- policy dialogs ---------- */

document.querySelectorAll('[data-dialog]').forEach((btn) => {
  btn.addEventListener('click', () => $(btn.dataset.dialog).showModal());
});

document.querySelectorAll('dialog').forEach((dlg) => {
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) dlg.close();
  });
  dlg.querySelector('.dlg-close').addEventListener('click', () => dlg.close());
});