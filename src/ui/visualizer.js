/**
 * visualizer.js
 * Visualisateur audio Canvas 60 FPS réactif (Oscilloscope + Spectre de fréquences).
 * Adapté dynamiquement aux variables CSS des thèmes utilisateur.
 * S'exécute uniquement pendant la lecture active (zéro CPU/GPU au repos).
 */

let canvasEl = null;
let ctx = null;
let getAnalyserFn = null;
let getIsPlayingFn = null;
let animFrameId = null;
let isInitialized = false;
let themeObserver = null;

const BUFFER_LENGTH = 256;
const timeData = new Uint8Array(BUFFER_LENGTH);
const freqData = new Uint8Array(BUFFER_LENGTH);

let cachedAccentColor = '#10b981';
let cachedPrimaryColor = '#6366f1';

function refreshThemeColors() {
  const computed = getComputedStyle(document.body);
  cachedAccentColor = computed.getPropertyValue('--accent').trim() || '#10b981';
  cachedPrimaryColor = computed.getPropertyValue('--primary').trim() || '#6366f1';
}

function drawIdleLine() {
  if (!canvasEl || !ctx) return;
  const w = canvasEl.width;
  const h = canvasEl.height;

  ctx.fillStyle = '#07080c';
  ctx.fillRect(0, 0, w, h);

  ctx.globalAlpha = 1;
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#334155';
  ctx.beginPath();
  ctx.moveTo(0, h / 2);
  ctx.lineTo(w, h / 2);
  ctx.stroke();
}

function draw() {
  if (animFrameId === null) return;
  animFrameId = requestAnimationFrame(draw);

  const w = canvasEl.width;
  const h = canvasEl.height;

  // Fond obscur accordé au thème
  ctx.fillStyle = 'rgba(7, 8, 12, 0.45)';
  ctx.fillRect(0, 0, w, h);

  const accentColor = cachedAccentColor;
  const primaryColor = cachedPrimaryColor;

  const analyser = typeof getAnalyserFn === 'function' ? getAnalyserFn() : null;
  const isPlaying = typeof getIsPlayingFn === 'function' ? getIsPlayingFn() : false;

  let hasAudioSignal = false;

  if (analyser && isPlaying) {
    analyser.getByteTimeDomainData(timeData);
    analyser.getByteFrequencyData(freqData);

    let sum = 0;
    for (let i = 0; i < BUFFER_LENGTH; i++) {
      const diff = timeData[i] - 128;
      sum += diff * diff;
    }
    const rms = Math.sqrt(sum / BUFFER_LENGTH);
    hasAudioSignal = rms > 0.8;
  }

  // 1. Spectre de Fréquence en arrière-plan
  if (hasAudioSignal) {
    const barCount = 28;
    const barWidth = w / barCount;
    ctx.fillStyle = primaryColor + '20'; // ~12% opacité
    for (let i = 0; i < barCount; i++) {
      const val = freqData[i * 3] || 0;
      const barHeight = (val / 255.0) * (h * 0.65);
      ctx.fillRect(i * barWidth, h - barHeight, barWidth - 1, barHeight);
    }
  }

  // 2. Oscilloscope / Onde principale (glow 2-pass rapide sans shadowBlur CPU)
  ctx.beginPath();
  const sliceWidth = w / BUFFER_LENGTH;
  let x = 0;

  for (let i = 0; i < BUFFER_LENGTH; i++) {
    const v = hasAudioSignal ? timeData[i] : 128;
    const y = (v / 255.0) * h;
    if (i === 0) {
      ctx.moveTo(x, y);
    } else {
      ctx.lineTo(x, y);
    }
    x += sliceWidth;
  }

  ctx.lineTo(w, h / 2);

  if (hasAudioSignal) {
    ctx.strokeStyle = accentColor;
    ctx.lineWidth = 6;
    ctx.globalAlpha = 0.22;
    ctx.stroke();

    ctx.lineWidth = 2;
    ctx.globalAlpha = 1;
    ctx.stroke();
  } else {
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 1;
    ctx.globalAlpha = 1;
    ctx.stroke();
  }
}

export function initVisualizer(canvas, { getAnalyser, getIsPlaying }) {
  if (!canvas || isInitialized) return;
  isInitialized = true;

  canvasEl = canvas;
  ctx = canvas.getContext('2d');
  getAnalyserFn = getAnalyser;
  getIsPlayingFn = getIsPlaying;

  refreshThemeColors();
  if (!themeObserver && typeof MutationObserver !== 'undefined') {
    themeObserver = new MutationObserver(() => {
      refreshThemeColors();
      if (animFrameId === null) {
        drawIdleLine();
      }
    });
    themeObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ['class']
    });
  }

  drawIdleLine();
}

export function startVisualizer() {
  if (!isInitialized || animFrameId !== null || document.hidden) return;
  animFrameId = requestAnimationFrame(draw);
}

export function stopVisualizer() {
  if (animFrameId !== null) {
    cancelAnimationFrame(animFrameId);
    animFrameId = null;
  }
  drawIdleLine();
}
