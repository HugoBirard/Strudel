/**
 * metronome.js
 * Métronome visuel 4 temps synchronisé avec l'horloge audio (Strudel Cyclist & WebAudio).
 * Garanti sans dérive (remplace l'ancien setInterval) et inactif au repos (zéro CPU).
 */

let lastActiveBeat = -1;
let animFrameId = null;
let isInitialized = false;
let dotElements = [];

let getReplFn = null;
let getAudioContextFn = null;
let getIsPlayingFn = null;
let getCurrentBpmFn = null;

function tick() {
  if (animFrameId === null) return;
  animFrameId = requestAnimationFrame(tick);

  const isPlaying = typeof getIsPlayingFn === 'function' ? getIsPlayingFn() : false;
  if (!isPlaying) {
    if (lastActiveBeat !== -1) {
      clearDots();
      lastActiveBeat = -1;
    }
    return;
  }

  let currentBeat = 0;
  const repl = typeof getReplFn === 'function' ? getReplFn() : null;
  const audioContext = typeof getAudioContextFn === 'function' ? getAudioContextFn() : null;

  if (repl && repl.scheduler && typeof repl.scheduler.now === 'function') {
    // Synchronisation sur le cycle Strudel exact
    const cycle = repl.scheduler.now();
    currentBeat = Math.floor((((cycle % 1) + 1) % 1) * 4);
  } else if (audioContext) {
    // Fallback sur l'horloge WebAudio haute précision
    const bpm = typeof getCurrentBpmFn === 'function' ? getCurrentBpmFn() : 128;
    const beatDur = 60 / bpm;
    currentBeat = Math.floor(audioContext.currentTime / beatDur) % 4;
  }

  if (currentBeat !== lastActiveBeat) {
    lastActiveBeat = currentBeat;
    updateDots(currentBeat);
  }
}

export function initMetronome({ getRepl, getAudioContext, getIsPlaying, getCurrentBpm }) {
  getReplFn = getRepl;
  getAudioContextFn = getAudioContext;
  getIsPlayingFn = getIsPlaying;
  getCurrentBpmFn = getCurrentBpm;

  dotElements = [0, 1, 2, 3].map((i) => document.getElementById(`dot-${i}`));
  isInitialized = true;
  clearDots();
  lastActiveBeat = -1;
}

export function startMetronome() {
  if (!isInitialized || animFrameId !== null || document.hidden) return;
  animFrameId = requestAnimationFrame(tick);
}

export function stopMetronome() {
  if (animFrameId !== null) {
    cancelAnimationFrame(animFrameId);
    animFrameId = null;
  }
  clearDots();
  lastActiveBeat = -1;
}

function updateDots(activeBeat) {
  for (let i = 0; i < dotElements.length; i++) {
    const dot = dotElements[i];
    if (dot) {
      if (i === activeBeat) {
        dot.classList.add('active');
      } else {
        dot.classList.remove('active');
      }
    }
  }
}

function clearDots() {
  for (let i = 0; i < dotElements.length; i++) {
    const dot = dotElements[i];
    if (dot) dot.classList.remove('active');
  }
}
