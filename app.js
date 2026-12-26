'use strict';

const el = id => document.getElementById(id);
const STORAGE_LANG = 'pitch-snipe.language';
const STORAGE_MUTE = 'pitch-snipe.mute';
const STORAGE_DAILY_LEGACY = 'pitch-snipe.daily.v1';
const SHARE_BASE = 'https://peterkuo.github.io/pitch-snipe/';

// Used by site.js canApplyUpdate() to prevent reload mid-round.
let count = 0;

// Language state
const language = el('language');
const helpDialog = el('helpDialog');
const reportDialog = el('reportDialog');
let choice = matchLanguage(new URLSearchParams(location.search).get('lang'));
try { choice ||= matchLanguage(localStorage.getItem(STORAGE_LANG)); } catch {}

el('version').textContent = RELEASE;
language.add(new Option('', 'auto'));
for (const [code, text] of Object.entries(messages)) language.add(new Option(text.name, code));

function currentLang() {
  return choice || detectLanguage(navigator.languages, navigator.language);
}

function tr(key) {
  const t = messages[currentLang()] || messages.en;
  return t[key] ?? messages.en[key] ?? key;
}

// Date key (supports ?d=YYYY-MM-DD for shared daily challenges, stored per date)
const paramDate = new URLSearchParams(location.search).get('d');
const todayKey = PitchCore.getTodayKey();
const activeDateKey = PitchCore.isValidDateKey(paramDate) ? paramDate : todayKey;
const isArchiveDate = activeDateKey !== todayKey;
const STORAGE_DAILY = 'pitch-snipe.daily.v1.' + activeDateKey;
const dailyChallenges = PitchCore.getDailyChallenges(activeDateKey);

// Persistent mute & daily progress
let muted = false;
try { muted = localStorage.getItem(STORAGE_MUTE) === '1'; } catch {}

let dailyResults = [];
try {
  const raw = JSON.parse(localStorage.getItem(STORAGE_DAILY) || 'null');
  let valid = PitchCore.validateSavedDaily(raw, activeDateKey);
  if (!valid) {
    const legacy = JSON.parse(localStorage.getItem(STORAGE_DAILY_LEGACY) || 'null');
    valid = PitchCore.validateSavedDaily(legacy, activeDateKey);
  }
  if (valid) dailyResults = valid.results;
} catch {}

// Game state
let mode = 'daily'; // 'daily' | 'practice'
let phase = 'ready'; // 'ready' | 'tuning' | 'reveal'
let fineLocked = false;
let practiceCount = 0;
let practiceResults = [];
let challenge = null;
let playerCents = 0;
let lastResult = null;
let hasMovedSinceLoad = false;
let hasHeardTarget = false;
let hasEverDragged = false;
let targetPulse = 0;
let revealPulse = 0;
let pluckEnergy = 0;
let pluckPos = 0.5;
let activeDrag = null;
let dragBend = 0;
let adaptiveGearLabel = 'statusCoarse';
let toastTimer = null;
let toastHideTimer = null;
let muteAlertTimer = null;
const reducedMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

function saveDaily() {
  try {
    localStorage.setItem(STORAGE_DAILY, JSON.stringify({
      dateKey: activeDateKey,
      results: dailyResults
    }));
  } catch {}
}

function saveMute() {
  try {
    localStorage.setItem(STORAGE_MUTE, muted ? '1' : '0');
  } catch {}
}

function syncBusyFlag() {
  count = (phase === 'tuning' && hasMovedSinceLoad) ? 1 : 0;
}

// Toast helper (Top Layer via Popover API when supported, zero layout shift)
function showToast(keyOrText, raw = false) {
  const node = el('toast');
  node.textContent = raw ? keyOrText : tr(keyOrText);
  clearTimeout(toastTimer);
  clearTimeout(toastHideTimer);
  node.hidden = false;
  if (typeof node.showPopover === 'function') {
    try { node.showPopover(); } catch {}
  }
  node.style.opacity = '1';
  toastTimer = setTimeout(() => {
    node.style.opacity = '0';
    toastHideTimer = setTimeout(() => {
      if (typeof node.hidePopover === 'function') {
        try { node.hidePopover(); } catch {}
      }
      node.hidden = true;
    }, 220);
  }, 1900);
}

function notifyMutedIfNeeded() {
  if (!muted) return false;
  showToast('toastMuted');
  const btn = el('mute');
  btn.classList.add('pulse-alert');
  clearTimeout(muteAlertTimer);
  muteAlertTimer = setTimeout(() => btn.classList.remove('pulse-alert'), 650);
  return true;
}

// Pure WebAudio acoustic guitar synthesizer
const audio = (() => {
  let ctx = null;
  let master = null;
  let compressor = null;
  let activeNodes = [];
  let dragVoice = null;
  let playingTarget = false;
  let targetEndTimer = null;

  function ensure() {
    if (muted) return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!ctx) {
      ctx = new AudioCtx();
      compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -16;
      compressor.knee.value = 18;
      compressor.ratio.value = 4;
      compressor.attack.value = 0.005;
      compressor.release.value = 0.14;
      master = ctx.createGain();
      master.gain.value = 0.78;
      compressor.connect(master);
      master.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    return ctx;
  }

  function makeNoiseBuffer(ac, seconds) {
    const len = Math.max(1, Math.floor(ac.sampleRate * seconds));
    const buf = ac.createBuffer(1, len, ac.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      ch[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.24));
    }
    return buf;
  }

  function stopOneShot() {
    if (!ctx) return;
    const now = ctx.currentTime;
    while (activeNodes.length) {
      const entry = activeNodes.pop();
      try {
        entry.gain.gain.cancelScheduledValues(now);
        entry.gain.gain.setTargetAtTime(0.0001, now, 0.025);
        for (const src of entry.sources) {
          try { src.stop(now + 0.12); } catch {}
        }
      } catch {}
    }
    clearTimeout(targetEndTimer);
    playingTarget = false;
  }

  function stopAll() {
    stopOneShot();
    stopDrag(false);
  }

  function spawnStringVoice(ac, freq, { gain = 0.34, duration = 2.6, sustain = false, pan = 0, bright = 1.0 } = {}) {
    const now = ac.currentTime;
    const voiceGain = ac.createGain();
    voiceGain.gain.setValueAtTime(0.0001, now);
    voiceGain.gain.linearRampToValueAtTime(gain, now + (sustain ? 0.028 : 0.009));

    if (sustain) {
      voiceGain.gain.setTargetAtTime(gain * 0.84, now + 0.09, 0.35);
      voiceGain.gain.setTargetAtTime(0.0001, now + Math.max(0.4, duration - 0.5), 0.18);
    } else {
      voiceGain.gain.exponentialRampToValueAtTime(gain * 0.42, now + 0.32);
      voiceGain.gain.exponentialRampToValueAtTime(0.0008, now + duration);
    }

    const filter = ac.createBiquadFilter();
    filter.type = 'lowpass';
    const startCut = Math.min(4800, freq * (5.2 * bright));
    const endCut = Math.max(380, freq * (sustain ? 2.6 : 1.85));
    filter.frequency.setValueAtTime(startCut, now);
    filter.frequency.exponentialRampToValueAtTime(endCut, now + 0.55);
    filter.Q.value = 1.3;

    let outNode = voiceGain;
    if (typeof ac.createStereoPanner === 'function' && pan !== 0) {
      const panner = ac.createStereoPanner();
      panner.pan.value = pan;
      voiceGain.connect(panner);
      outNode = panner;
    }
    filter.connect(voiceGain);
    outNode.connect(compressor);

    const harmonics = sustain
      ? [
          { mult: 1, amp: 0.72, type: 'triangle' },
          { mult: 2, amp: 0.24, type: 'sine' },
          { mult: 3, amp: 0.09, type: 'sine' }
        ]
      : [
          { mult: 1, amp: 0.64, type: 'triangle' },
          { mult: 2, amp: 0.32, type: 'sine' },
          { mult: 3, amp: 0.16, type: 'sine' },
          { mult: 4, amp: 0.075, type: 'sine' },
          { mult: 5, amp: 0.036, type: 'sine' },
          { mult: 6, amp: 0.018, type: 'sine' }
        ];

    const sources = [];
    for (const h of harmonics) {
      const osc = ac.createOscillator();
      osc.type = h.type;
      const inharm = sustain ? 1 : (1 + 0.00022 * h.mult * h.mult);
      osc.frequency.setValueAtTime(Math.min(12000, freq * h.mult * inharm), now);
      const hg = ac.createGain();
      hg.gain.setValueAtTime(h.amp, now);
      if (!sustain && h.mult >= 3) {
        hg.gain.exponentialRampToValueAtTime(0.0005, now + duration / (h.mult * 0.62));
      }
      osc.connect(hg);
      hg.connect(filter);
      osc.start(now);
      osc.stop(now + duration + 0.25);
      sources.push(osc);
    }

    // Soft pick / nylon transient click for authentic acoustic pluck attack
    if (!sustain) {
      const noise = ac.createBufferSource();
      noise.buffer = makeNoiseBuffer(ac, 0.022);
      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = Math.min(2600, Math.max(700, freq * 3.8));
      bp.Q.value = 1.6;
      const ng = ac.createGain();
      ng.gain.value = 0.24;
      noise.connect(bp);
      bp.connect(ng);
      ng.connect(voiceGain);
      noise.start(now);
      noise.stop(now + 0.03);
      sources.push(noise);
    }

    activeNodes.push({ gain: voiceGain, sources });
  }

  function playPluck(freq, isTarget = false) {
    const ac = ensure();
    if (!ac) return;
    stopOneShot();
    if (isTarget) {
      playingTarget = true;
      targetPulse = 1.0;
      targetEndTimer = setTimeout(() => {
        playingTarget = false;
        updateStatusText();
      }, 1900);
    } else {
      pluckEnergy = Math.max(pluckEnergy, 0.95);
    }
    spawnStringVoice(ac, freq, {
      gain: 0.36,
      duration: 2.5,
      sustain: false,
      bright: isTarget ? 1.08 : 0.96
    });
  }

  function playDualReveal(targetHz, playerHz) {
    const ac = ensure();
    if (!ac) return;
    stopAll();
    revealPulse = 1.0;
    pluckEnergy = 0.95;
    // Slight stereo separation while staying mostly mono so air-summed acoustic
    // beat frequency interference stays unmistakable on speakers and headphones.
    spawnStringVoice(ac, targetHz, {
      gain: 0.28,
      duration: 5.5,
      sustain: true,
      pan: -0.06,
      bright: 1.0
    });
    spawnStringVoice(ac, playerHz, {
      gain: 0.28,
      duration: 5.5,
      sustain: true,
      pan: 0.06,
      bright: 1.0
    });
  }

  function startDrag(freq) {
    const ac = ensure();
    if (!ac) return;
    stopOneShot();
    if (dragVoice) {
      updateDrag(freq);
      return;
    }
    const now = ac.currentTime;
    const gain = ac.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.setTargetAtTime(0.18, now, 0.025);

    const filter = ac.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.max(420, freq * 2.8), now);
    filter.Q.value = 1.1;

    filter.connect(gain);
    gain.connect(compressor);

    const osc1 = ac.createOscillator();
    osc1.type = 'triangle';
    osc1.frequency.setValueAtTime(freq, now);
    const g1 = ac.createGain();
    g1.gain.value = 0.72;
    osc1.connect(g1);
    g1.connect(filter);

    const osc2 = ac.createOscillator();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(freq * 2, now);
    const g2 = ac.createGain();
    g2.gain.value = 0.24;
    osc2.connect(g2);
    g2.connect(filter);

    const osc3 = ac.createOscillator();
    osc3.type = 'sine';
    osc3.frequency.setValueAtTime(freq * 3, now);
    const g3 = ac.createGain();
    g3.gain.value = 0.08;
    osc3.connect(g3);
    g3.connect(filter);

    osc1.start(now);
    osc2.start(now);
    osc3.start(now);

    dragVoice = { gain, filter, oscs: [osc1, osc2, osc3] };
  }

  function updateDrag(freq) {
    if (!dragVoice || !ctx || muted) return;
    const now = ctx.currentTime;
    dragVoice.osc1Freq = freq;
    dragVoice.oscs[0].frequency.setTargetAtTime(freq, now, 0.011);
    dragVoice.oscs[1].frequency.setTargetAtTime(freq * 2, now, 0.011);
    dragVoice.oscs[2].frequency.setTargetAtTime(freq * 3, now, 0.011);
    dragVoice.filter.frequency.setTargetAtTime(Math.max(420, freq * 2.8), now, 0.02);
  }

  function stopDrag(pluckOnRelease, releaseFreq = 220) {
    if (dragVoice && ctx) {
      const voice = dragVoice;
      dragVoice = null;
      const now = ctx.currentTime;
      try {
        voice.gain.gain.cancelScheduledValues(now);
        voice.gain.gain.setTargetAtTime(0.0001, now, 0.022);
        for (const osc of voice.oscs) {
          try { osc.stop(now + 0.1); } catch {}
        }
      } catch {}
    }
    if (pluckOnRelease) {
      playPluck(releaseFreq, false);
    }
  }

  function isTargetPlaying() {
    return playingTarget;
  }

  return { playPluck, playDualReveal, startDrag, updateDrag, stopDrag, stopAll, isTargetPlaying };
})();

// Current frequency helpers
function playerFreq() {
  return PitchCore.centsToFreq(challenge.targetHz, playerCents);
}

function getSessionResults() {
  return mode === 'daily' ? dailyResults : practiceResults;
}

function updateMuteIcon() {
  const btn = el('mute');
  btn.setAttribute('aria-pressed', muted ? 'true' : 'false');
  btn.setAttribute('aria-label', tr(muted ? 'unmute' : 'mute'));
  btn.querySelector('.icon-sound-on').hidden = muted;
  btn.querySelector('.icon-sound-off').hidden = !muted;
}

function updateStatusText() {
  const line = el('statusLine');
  if (phase === 'reveal') {
    line.textContent = tr('statusLocked');
  } else if (audio.isTargetPlaying()) {
    line.textContent = tr('statusPlayingTarget');
  } else if (phase === 'tuning') {
    line.textContent = tr('statusTuning');
  } else if (!hasHeardTarget) {
    line.textContent = tr('statusTapTarget');
  } else {
    line.textContent = tr('statusReady');
  }
  const gear = el('gearTag');
  const isFineActive = fineLocked || adaptiveGearLabel === 'statusFine';
  gear.textContent = tr(isFineActive ? 'statusFine' : 'statusCoarse');
  gear.className = isFineActive ? 'stage-chip fine' : 'stage-chip muted';
}

function renderPips() {
  const dateBadge = el('dateBadge');
  if (mode === 'daily' && isArchiveDate) {
    dateBadge.textContent = activeDateKey.slice(5);
    dateBadge.title = activeDateKey;
    dateBadge.hidden = false;
  } else {
    dateBadge.hidden = true;
  }

  const pipsWrap = el('pips');
  pipsWrap.innerHTML = '';
  if (mode === 'daily') {
    for (let i = 0; i < PitchCore.DAILY_ROUNDS; i++) {
      const pip = document.createElement('span');
      pip.className = 'pip';
      const res = dailyResults[i];
      if (res) {
        const err = Math.abs(res.centsError);
        pip.classList.add(err <= 2.5 ? 'perfect' : err <= 12 ? 'good' : err <= 30 ? 'mid' : 'wide');
      } else if (i === dailyResults.length) {
        pip.classList.add('current');
      }
      pipsWrap.appendChild(pip);
    }
    const idx = Math.min(PitchCore.DAILY_ROUNDS, phase === 'reveal' ? dailyResults.length : dailyResults.length + 1);
    el('roundLabel').textContent = `${idx}/${PitchCore.DAILY_ROUNDS}`;
  } else {
    el('roundLabel').textContent = `#${practiceCount + 1}`;
  }

  const results = getSessionResults();
  if (results.length > 0) {
    const avg = results.reduce((s, r) => s + Math.abs(r.centsError), 0) / results.length;
    el('avgBadge').textContent = `±${avg.toFixed(1)}¢`;
  } else {
    el('avgBadge').textContent = '—';
  }

  const dailyComplete = dailyResults.length >= PitchCore.DAILY_ROUNDS;
  el('reportBadgeBtn').hidden = !(mode === 'daily' && dailyComplete);
}

function renderReadouts() {
  const stage = el('stage');
  const targetNode = el('targetReadout');
  const errorNode = el('errorReadout');
  const beatNode = el('beatReadout');
  const tierNode = el('tierBadge');
  const canvas = el('stringCanvas');

  canvas.setAttribute('aria-valuemin', String(Math.round(challenge.minCents)));
  canvas.setAttribute('aria-valuemax', String(Math.round(challenge.maxCents)));
  canvas.setAttribute('aria-valuenow', String(Math.round(playerCents)));

  const strPrefix = currentLang() === 'zh-TW' || currentLang() === 'zh-CN'
    ? `第 ${challenge.stringNumber} ${tr('stringLabel')}`
    : `${tr('stringLabel')} ${challenge.stringNumber}`;
  el('stringTag').textContent = strPrefix;

  if (phase === 'reveal' && lastResult) {
    const absErr = Math.abs(lastResult.centsError);
    stage.classList.add('revealed');
    stage.classList.remove('needs-target');
    stage.classList.toggle('fused', absErr <= 1.8);
    el('blindCue').hidden = true;
    el('revealMetrics').hidden = false;
    targetNode.textContent = `${lastResult.noteName} · ${lastResult.targetHz.toFixed(1)} Hz`;
    errorNode.textContent = `${PitchCore.formatCents(lastResult.centsError, true)}¢`;
    errorNode.className = 'metric-value metric-big tabular' +
      (absErr <= 1.8 ? ' perfect' : absErr <= 10 ? ' good' : '');
    beatNode.textContent = lastResult.beatHz < 0.15
      ? tr('beatStill')
      : `${lastResult.beatHz.toFixed(2)} Hz`;
    const score = PitchCore.scoreFromAbsCents(absErr);
    tierNode.textContent = tr(score.tierKey);
    tierNode.hidden = false;
    el('dragHint').hidden = true;
    el('tuneDeck').hidden = true;
    el('revealDeck').hidden = false;
    const isDailyEnd = mode === 'daily' && dailyResults.length >= PitchCore.DAILY_ROUNDS;
    el('nextBtnLabel').textContent = isDailyEnd
      ? tr('btnSeeReport')
      : mode === 'practice'
        ? tr('btnPlayAgain')
        : tr('btnNext');
  } else {
    stage.classList.remove('revealed', 'fused');
    stage.classList.toggle('needs-target', phase === 'ready' && !hasHeardTarget);
    const cue = el('blindCue');
    cue.hidden = false;
    cue.classList.toggle('heard', hasHeardTarget);
    el('blindCueText').textContent = tr(hasHeardTarget ? 'blindCueTune' : 'blindCueListen');
    el('revealMetrics').hidden = true;
    targetNode.textContent = '??? Hz';
    errorNode.textContent = '—';
    errorNode.className = 'metric-value metric-big tabular';
    beatNode.textContent = '— Hz';
    tierNode.hidden = true;
    el('dragHint').hidden = hasEverDragged;
    el('tuneDeck').hidden = false;
    el('revealDeck').hidden = true;
  }

  el('fineBtn').setAttribute('aria-pressed', fineLocked ? 'true' : 'false');
  el('modeDaily').classList.toggle('active', mode === 'daily');
  el('modeDaily').setAttribute('aria-pressed', mode === 'daily' ? 'true' : 'false');
  el('modePractice').classList.toggle('active', mode === 'practice');
  el('modePractice').setAttribute('aria-pressed', mode === 'practice' ? 'true' : 'false');

  updateStatusText();
  renderPips();
  syncBusyFlag();
}

function loadChallengeForCurrentState() {
  audio.stopAll();
  lastResult = null;
  hasMovedSinceLoad = false;
  hasHeardTarget = false;
  dragBend = 0;
  pluckEnergy = 0;
  targetPulse = 0;
  revealPulse = 0;

  if (mode === 'daily') {
    if (dailyResults.length >= PitchCore.DAILY_ROUNDS) {
      // Daily finished: show final shot in reveal mode with quick Report trigger
      const lastIdx = PitchCore.DAILY_ROUNDS - 1;
      challenge = dailyChallenges[lastIdx];
      lastResult = dailyResults[lastIdx];
      playerCents = lastResult.centsError;
      hasHeardTarget = true;
      phase = 'reveal';
      renderReadouts();
      return;
    }
    challenge = dailyChallenges[dailyResults.length];
  } else {
    challenge = PitchCore.createPracticeChallenge(practiceCount);
  }

  playerCents = challenge.startCents;
  phase = 'ready';
  renderReadouts();
}

// Actions
function onPlayTarget() {
  if (notifyMutedIfNeeded()) {
    targetPulse = 0.6;
    return;
  }
  hasHeardTarget = true;
  audio.playPluck(challenge.targetHz, true);
  renderReadouts();
}

function onPluckYours() {
  if (notifyMutedIfNeeded()) return;
  const f = playerFreq();
  audio.playPluck(f, false);
  pluckEnergy = 1.0;
  pluckPos = 0.5;
  if (phase === 'ready') phase = 'tuning';
  renderReadouts();
}

function onLockIn() {
  if (phase === 'reveal') return;
  audio.stopDrag(false);
  const tHz = challenge.targetHz;
  const pHz = playerFreq();
  const centsError = PitchCore.freqToCents(pHz, tHz);
  const beatHz = PitchCore.beatFrequencyHz(tHz, pHz);
  const score = PitchCore.scoreFromAbsCents(Math.abs(centsError));

  lastResult = {
    index: mode === 'daily' ? dailyResults.length : practiceCount,
    targetHz: Number(tHz.toFixed(4)),
    playerHz: Number(pHz.toFixed(4)),
    noteName: challenge.noteName,
    centsError: Number(centsError.toFixed(2)),
    beatHz: Number(beatHz.toFixed(2)),
    points: score.points,
    code: score.code
  };

  if (mode === 'daily') {
    if (dailyResults.length < PitchCore.DAILY_ROUNDS) {
      dailyResults.push(lastResult);
      saveDaily();
    }
  } else {
    practiceResults.push(lastResult);
    practiceCount++;
  }

  phase = 'reveal';
  audio.playDualReveal(tHz, pHz);
  renderReadouts();
}

function onNext() {
  if (mode === 'daily' && dailyResults.length >= PitchCore.DAILY_ROUNDS) {
    openReportDialog();
    return;
  }
  loadChallengeForCurrentState();
  // Auto-play the new target tone so flow feels silky and immediate
  if (!muted) {
    hasHeardTarget = true;
    audio.playPluck(challenge.targetHz, true);
    renderReadouts();
  }
}

// Pointer tuning (horizontal OR vertical slide, velocity-adaptive coarse/fine damping)
const stageEl = el('stage');
const stringCanvas = el('stringCanvas');

function pointerRatio(clientX, clientY) {
  const rect = stringCanvas.getBoundingClientRect();
  const rx = Math.max(0.15, Math.min(0.85, (clientX - rect.left) / Math.max(1, rect.width)));
  const ry = Math.max(-1, Math.min(1, ((clientY - rect.top) - rect.height / 2) / Math.max(40, rect.height * 0.45)));
  return { rx, ry, width: rect.width, height: rect.height };
}

stageEl.addEventListener('pointerdown', e => {
  if (phase === 'reveal' || e.button > 0) return;
  if (e.target.closest('button')) return;
  e.preventDefault();
  if (notifyMutedIfNeeded()) return;
  if (phase === 'ready' && !hasHeardTarget) {
    onPlayTarget();
    return;
  }
  try { stageEl.setPointerCapture(e.pointerId); } catch {}
  const pos = pointerRatio(e.clientX, e.clientY);
  activeDrag = {
    id: e.pointerId,
    startX: e.clientX,
    startY: e.clientY,
    lastX: e.clientX,
    lastY: e.clientY,
    lastTime: performance.now(),
    movedPx: 0,
    axis: null,
    width: pos.width,
    height: pos.height
  };
  pluckPos = pos.rx;
  dragBend = pos.ry * 16;
  if (phase === 'ready') phase = 'tuning';
  audio.startDrag(playerFreq());
  renderReadouts();
});

stageEl.addEventListener('pointermove', e => {
  if (!activeDrag || activeDrag.id !== e.pointerId || phase === 'reveal') return;
  e.preventDefault();
  const now = performance.now();
  const dt = Math.max(4, now - activeDrag.lastTime);
  const dx = e.clientX - activeDrag.lastX;
  const dy = e.clientY - activeDrag.lastY;
  const stepDist = Math.hypot(dx, dy);

  // Lock dominant axis after 6px to prevent diagonal 45° sign flips and span jumps.
  const totalDx = e.clientX - activeDrag.startX;
  const totalDy = e.clientY - activeDrag.startY;
  if (!activeDrag.axis && Math.hypot(totalDx, totalDy) >= 6) {
    activeDrag.axis = Math.abs(totalDx) >= Math.abs(totalDy) ? 'x' : 'y';
  }
  const signedDelta = activeDrag.axis === 'x'
    ? dx
    : activeDrag.axis === 'y'
      ? -dy
      : (dx - dy);
  const speed = stepDist / dt;
  const stageSpan = Math.max(220, activeDrag.axis === 'y' ? activeDrag.height * 1.15 : activeDrag.width);
  const isFine = fineLocked || e.shiftKey;
  const deltaCents = PitchCore.applyVelocitySensitivity(signedDelta, speed, stageSpan, isFine);

  playerCents = PitchCore.clampPlayerCents(playerCents + deltaCents, challenge.centerOffset);
  if (stepDist > 1) hasMovedSinceLoad = true;
  activeDrag.movedPx += stepDist;
  if (activeDrag.movedPx >= 6 && !hasEverDragged) {
    hasEverDragged = true;
    el('dragHint').hidden = true;
  }
  activeDrag.lastX = e.clientX;
  activeDrag.lastY = e.clientY;
  activeDrag.lastTime = now;

  adaptiveGearLabel = isFine || speed <= 0.2 ? 'statusFine' : 'statusCoarse';
  const pos = pointerRatio(e.clientX, e.clientY);
  pluckPos = pos.rx;
  dragBend = pos.ry * 14 + Math.max(-18, Math.min(18, -dy * 1.6));

  audio.updateDrag(playerFreq());
  stringCanvas.setAttribute('aria-valuenow', String(Math.round(playerCents)));
  updateStatusText();
  syncBusyFlag();
});

function finishDrag(e) {
  if (!activeDrag || (e && activeDrag.id !== e.pointerId)) return;
  const drag = activeDrag;
  activeDrag = null;
  try { if (e) stageEl.releasePointerCapture(e.pointerId); } catch {}
  dragBend = 0;
  pluckEnergy = drag.movedPx < 4 ? 1.0 : 0.85;
  adaptiveGearLabel = fineLocked ? 'statusFine' : 'statusCoarse';
  audio.stopDrag(true, playerFreq());
  updateStatusText();
}

stageEl.addEventListener('pointerup', finishDrag);
stageEl.addEventListener('pointercancel', finishDrag);

// Keyboard tuning accessibility
stringCanvas.addEventListener('keydown', e => {
  if (phase === 'reveal') {
    if (e.key === 'Enter') {
      e.preventDefault();
      onNext();
    } else if (e.key === ' ') {
      e.preventDefault();
      if (!notifyMutedIfNeeded() && lastResult) {
        audio.playDualReveal(lastResult.targetHz, lastResult.playerHz);
      }
    }
    return;
  }
  const step = (e.shiftKey || fineLocked) ? 0.5 : 4.0;
  if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
    e.preventDefault();
    phase = 'tuning';
    hasMovedSinceLoad = true;
    playerCents = PitchCore.clampPlayerCents(playerCents + step, challenge.centerOffset);
    audio.playPluck(playerFreq(), false);
    renderReadouts();
  } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
    e.preventDefault();
    phase = 'tuning';
    hasMovedSinceLoad = true;
    playerCents = PitchCore.clampPlayerCents(playerCents - step, challenge.centerOffset);
    audio.playPluck(playerFreq(), false);
    renderReadouts();
  } else if (e.key === ' ') {
    e.preventDefault();
    onPluckYours();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    onLockIn();
  }
});

// Canvas rendering loop (acoustic soundboard, glowing strings, beat superposition wave)
const ctx2d = stringCanvas.getContext('2d');
let canvasWidth = 900;
let canvasHeight = 360;
let dpr = 1;

function resizeCanvas() {
  const rect = stringCanvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  dpr = Math.min(2, window.devicePixelRatio || 1);
  canvasWidth = rect.width;
  canvasHeight = rect.height;
  stringCanvas.width = Math.round(canvasWidth * dpr);
  stringCanvas.height = Math.round(canvasHeight * dpr);
}

if (typeof ResizeObserver === 'function') {
  new ResizeObserver(resizeCanvas).observe(stringCanvas);
}
window.addEventListener('resize', resizeCanvas);

function drawSoundboard(c, w, h, midY) {
  const rHole = Math.min(w * 0.24, h * 0.42);
  const cx = w / 2;

  // Subtle horizontal woodgrain reflections
  c.save();
  c.strokeStyle = 'rgba(243, 238, 228, 0.025)';
  c.lineWidth = 1;
  for (let i = -4; i <= 4; i++) {
    const yy = midY + i * (h * 0.088);
    c.beginPath();
    c.moveTo(0, yy);
    c.lineTo(w, yy);
    c.stroke();
  }

  // Acoustic soundhole recess
  const holeGrad = c.createRadialGradient(cx, midY, rHole * 0.1, cx, midY, rHole);
  holeGrad.addColorStop(0, 'rgba(6, 5, 4, 0.92)');
  holeGrad.addColorStop(0.86, 'rgba(11, 9, 8, 0.85)');
  holeGrad.addColorStop(1, 'rgba(24, 20, 17, 0)');
  c.fillStyle = holeGrad;
  c.beginPath();
  c.arc(cx, midY, rHole, 0, Math.PI * 2);
  c.fill();

  // Concentric brass rosette rings
  c.strokeStyle = 'rgba(229, 166, 84, 0.22)';
  c.lineWidth = 1.6;
  c.beginPath();
  c.arc(cx, midY, rHole * 0.86, 0, Math.PI * 2);
  c.stroke();

  c.strokeStyle = 'rgba(229, 166, 84, 0.10)';
  c.lineWidth = 1;
  c.beginPath();
  c.arc(cx, midY, rHole * 0.95, 0, Math.PI * 2);
  c.stroke();

  // Left nut and right bridge vertical fret caps
  const padX = Math.max(18, w * 0.04);
  c.fillStyle = 'rgba(243, 238, 228, 0.18)';
  c.fillRect(padX - 2, midY - h * 0.18, 4, h * 0.36);
  c.fillRect(w - padX - 2, midY - h * 0.18, 4, h * 0.36);
  c.restore();
  return padX;
}

function drawStringCurve(c, padX, w, midY, amp, freqVisual, phaseT, colorCore, colorGlow, lineWidth, bow = 0, centerBias = 0.5) {
  const span = w - padX * 2;
  const steps = 110;
  c.save();
  c.lineCap = 'round';
  c.lineJoin = 'round';

  const trace = () => {
    c.beginPath();
    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      const x = padX + u * span;
      const env = Math.sin(u * Math.PI);
      const bowCurve = bow * Math.exp(-Math.pow((u - centerBias) / 0.28, 2)) * env;
      const standing = amp * env * (
        Math.sin(phaseT) +
        0.28 * Math.sin(u * Math.PI * 2) * Math.sin(phaseT * freqVisual)
      );
      const y = midY + bowCurve + standing;
      if (i === 0) c.moveTo(x, y);
      else c.lineTo(x, y);
    }
  };

  // Outer warm glow halo
  c.strokeStyle = colorGlow;
  c.lineWidth = lineWidth * 4.4;
  c.globalAlpha = 0.24;
  trace();
  c.stroke();

  // Crisp glowing string core
  c.strokeStyle = colorCore;
  c.lineWidth = lineWidth;
  c.globalAlpha = 0.96;
  trace();
  c.stroke();
  c.restore();
}

function drawCentRuler(c, padX, w, h, errCents) {
  const span = w - padX * 2;
  const rulerY = h - 18;
  const maxShow = 120;
  const mapX = cents => {
    const clamped = Math.max(-maxShow, Math.min(maxShow, cents));
    return padX + ((clamped + maxShow) / (maxShow * 2)) * span;
  };

  c.save();
  c.strokeStyle = 'rgba(243, 238, 228, 0.2)';
  c.lineWidth = 1;
  c.beginPath();
  c.moveTo(padX, rulerY);
  c.lineTo(w - padX, rulerY);
  c.stroke();

  c.font = '600 11px system-ui, sans-serif';
  c.textAlign = 'center';
  for (const tick of [-100, -50, -25, 0, 25, 50, 100]) {
    const tx = mapX(tick);
    c.strokeStyle = tick === 0 ? 'rgba(247, 216, 139, 0.85)' : 'rgba(243, 238, 228, 0.28)';
    c.beginPath();
    c.moveTo(tx, rulerY - (tick === 0 ? 8 : 4));
    c.lineTo(tx, rulerY + (tick === 0 ? 6 : 3));
    c.stroke();
    if (tick === 0 || Math.abs(tick) === 50 || Math.abs(tick) === 100) {
      c.fillStyle = tick === 0 ? '#f7d88b' : 'rgba(166, 155, 141, 0.85)';
      c.fillText(tick === 0 ? '0¢' : `${tick > 0 ? '+' : ''}${tick}`, tx, rulerY - 12);
    }
  }

  // Player error marker triangle
  const px = mapX(errCents);
  const absErr = Math.abs(errCents);
  c.fillStyle = absErr <= 1.8 ? '#f7d88b' : absErr <= 10 ? '#9be0cf' : '#6fb8b0';
  c.beginPath();
  c.moveTo(px, rulerY - 1);
  c.lineTo(px - 6, rulerY - 11);
  c.lineTo(px + 6, rulerY - 11);
  c.closePath();
  c.fill();
  c.restore();
}

let lastFrameTs = performance.now();
function renderFrame(ts) {
  const dt = Math.min(0.05, (ts - lastFrameTs) / 1000);
  lastFrameTs = ts;
  const t = ts / 1000;

  // Decay energies smoothly
  targetPulse = Math.max(0, targetPulse - dt * 0.65);
  revealPulse = Math.max(0, revealPulse - dt * 0.24);
  pluckEnergy = Math.max(0, pluckEnergy - dt * (phase === 'reveal' ? 0.14 : 0.65));

  if (ctx2d && challenge) {
    ctx2d.save();
    ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
    const w = canvasWidth;
    const h = canvasHeight;
    const midY = h * 0.48;
    ctx2d.clearRect(0, 0, w, h);

    const padX = drawSoundboard(ctx2d, w, h, midY);
    const gaugeW = Math.max(1.8, challenge.gauge * 0.85);

    if (targetPulse > 0.01 && !reducedMotion) {
      const ringR = Math.min(w, h) * (0.16 + (1 - targetPulse) * 0.36);
      ctx2d.save();
      ctx2d.strokeStyle = `rgba(229, 166, 84, ${targetPulse * 0.55})`;
      ctx2d.lineWidth = 2.2;
      ctx2d.beginPath();
      ctx2d.arc(w / 2, midY, ringR, 0, Math.PI * 2);
      ctx2d.stroke();
      ctx2d.restore();
    }

    if (phase !== 'reveal') {
      // Subtle position slider dot mapped relative to blind randomized centerOffset
      const normSlider = (playerCents - challenge.minCents) / (challenge.maxCents - challenge.minCents);
      const sx = padX + Math.max(0, Math.min(1, normSlider)) * (w - padX * 2);
      const railY = h - 22;

      ctx2d.save();
      ctx2d.strokeStyle = 'rgba(111, 184, 176, 0.2)';
      ctx2d.lineWidth = 2;
      ctx2d.lineCap = 'round';
      ctx2d.beginPath();
      ctx2d.moveTo(padX, railY);
      ctx2d.lineTo(w - padX, railY);
      ctx2d.stroke();

      ctx2d.fillStyle = fineLocked ? '#b8ead6' : '#6fb8b0';
      ctx2d.beginPath();
      ctx2d.arc(sx, railY, activeDrag ? 7 : 5.5, 0, Math.PI * 2);
      ctx2d.fill();
      ctx2d.restore();

      const vib = reducedMotion ? 0 : (pluckEnergy * 24 + (activeDrag ? 4.5 : 0.8));
      const visualSpeed = 2.0 + ((playerCents - challenge.minCents) / 560) * 1.4;
      drawStringCurve(
        ctx2d, padX, w, midY, vib, visualSpeed,
        t * (28 + (playerCents - challenge.minCents) * 0.03),
        activeDrag ? '#a7ece3' : '#7fd0c7',
        '#6fb8b0',
        gaugeW,
        reducedMotion ? 0 : dragBend,
        pluckPos
      );
    } else if (lastResult) {
      // Beat frequency visual superposition reveal!
      const absErr = Math.abs(lastResult.centsError);
      const beatHz = Math.min(16, lastResult.beatHz);
      const fused = absErr <= 1.8;

      if (fused) {
        // Serene harmonic fusion: one unified luminous golden-emerald line + halo
        const glowPulse = reducedMotion ? 0.5 : (0.45 + 0.2 * Math.sin(t * 2.4));
        const halo = ctx2d.createRadialGradient(w / 2, midY, 4, w / 2, midY, Math.min(w, h) * 0.44);
        halo.addColorStop(0, `rgba(247, 216, 139, ${0.28 * glowPulse})`);
        halo.addColorStop(0.5, `rgba(184, 234, 214, ${0.14 * glowPulse})`);
        halo.addColorStop(1, 'rgba(184, 234, 214, 0)');
        ctx2d.fillStyle = halo;
        ctx2d.fillRect(0, 0, w, h);

        drawStringCurve(
          ctx2d, padX, w, midY,
          reducedMotion ? 0 : 1.8 * Math.max(0.15, pluckEnergy),
          1, t * 18,
          '#fff2cc', '#f7d88b', gaugeW * 1.25
        );
      } else {
        // Exact visual beat envelope pulsing at the audible beat rate df Hz!
        const envBeat = Math.cos(Math.PI * beatHz * t);
        const carrierAmp = reducedMotion ? 10 : (8 + pluckEnergy * 16 + Math.abs(envBeat) * 18);
        const separation = Math.min(34, 4 + absErr * 0.34);

        // Bronze target string
        drawStringCurve(
          ctx2d, padX, w, midY - separation * 0.14 * (reducedMotion ? 1 : envBeat),
          carrierAmp * 0.52, 2.0, t * 24,
          '#f2c179', '#e5a654', gaugeW * 0.92
        );

        // Seafoam player string oscillating out of phase at df
        drawStringCurve(
          ctx2d, padX, w, midY + separation * 0.14 * (reducedMotion ? 1 : envBeat),
          carrierAmp * 0.52, 2.0, t * (24 + beatHz * 0.8),
          '#8fe0d6', '#6fb8b0', gaugeW * 0.92
        );

        // Combined interference envelope glow curve
        ctx2d.save();
        ctx2d.strokeStyle = `rgba(247, 216, 139, ${0.28 + 0.42 * Math.abs(envBeat)})`;
        ctx2d.lineWidth = 2;
        ctx2d.beginPath();
        const span = w - padX * 2;
        for (let i = 0; i <= 100; i++) {
          const u = i / 100;
          const x = padX + u * span;
          const y = midY + Math.sin(u * Math.PI) * envBeat * carrierAmp * 0.85 * Math.sin(u * Math.PI * 2 + t * 4);
          if (i === 0) ctx2d.moveTo(x, y);
          else ctx2d.lineTo(x, y);
        }
        ctx2d.stroke();
        ctx2d.restore();
      }

      drawCentRuler(ctx2d, padX, w, h, lastResult.centsError);
    }

    ctx2d.restore();
  }
  requestAnimationFrame(renderFrame);
}

// 9:16 Pitch Radar Poster Generator (1080×1920 crisp PNG + preview)
function drawRadarCard(canvas, summary) {
  const w = canvas.width;
  const h = canvas.height;
  const s = w / 1080; // Scale uniformly for both 540×960 preview and 1080×1920 export
  const c = canvas.getContext('2d');
  c.save();
  c.scale(s, s);

  // Warm ebony studio poster backdrop
  const bg = c.createLinearGradient(0, 0, 0, 1920);
  bg.addColorStop(0, '#1d1814');
  bg.addColorStop(0.45, '#12100e');
  bg.addColorStop(1, '#191410');
  c.fillStyle = bg;
  c.fillRect(0, 0, 1080, 1920);

  // Subtle brass frame
  c.strokeStyle = 'rgba(229, 166, 84, 0.28)';
  c.lineWidth = 3;
  c.strokeRect(48, 48, 984, 1824);

  // Top header
  c.textAlign = 'center';
  c.fillStyle = '#e5a654';
  c.font = '700 32px system-ui, sans-serif';
  c.fillText('PITCH SNIPE', 540, 134);

  c.fillStyle = '#a69b8d';
  c.font = '500 26px system-ui, sans-serif';
  c.fillText(`${tr('cardSubtitle')} · ${summary.dateKey}`, 540, 184);

  // Big hero average error
  c.fillStyle = summary.avgCents <= 6 ? '#f7d88b' : '#f3eee4';
  c.font = '700 124px system-ui, sans-serif';
  c.fillText(`±${summary.avgCents.toFixed(1)}¢`, 540, 336);

  c.fillStyle = '#a69b8d';
  c.font = '600 28px system-ui, sans-serif';
  c.fillText(tr('cardAvg'), 540, 404);

  // Rank pill
  const rankText = `${tr(summary.rank.rankKey)} · ${summary.totalPoints} ${tr('cardPts')}`;
  c.font = '700 34px system-ui, sans-serif';
  const pillW = Math.min(820, Math.max(360, c.measureText(rankText).width + 80));
  c.fillStyle = 'rgba(229, 166, 84, 0.16)';
  c.strokeStyle = 'rgba(229, 166, 84, 0.6)';
  c.lineWidth = 2.5;
  c.beginPath();
  if (c.roundRect) c.roundRect(540 - pillW / 2, 444, pillW, 74, 37);
  else c.rect(540 - pillW / 2, 444, pillW, 74);
  c.fill();
  c.stroke();
  c.fillStyle = '#f7d88b';
  c.fillText(rankText, 540, 493);

  // 5-Axis Polar Pitch Accuracy Radar
  const cx = 540;
  const cy = 890;
  const maxR = 310;
  const maxCentsScale = 60; // Log-like mapping so small errors remain dramatic
  const errToRadius = absErr => {
    // 0¢ = center bullseye; 60¢+ = outer rim
    const norm = Math.min(1, Math.sqrt(Math.max(0, absErr) / maxCentsScale));
    return norm * maxR;
  };

  // Concentric rings
  for (const ringCents of [5, 15, 30, 60]) {
    const rr = errToRadius(ringCents);
    c.strokeStyle = ringCents === 5 ? 'rgba(247, 216, 139, 0.52)' : 'rgba(243, 238, 228, 0.14)';
    c.lineWidth = ringCents === 5 ? 2.5 : 1.5;
    c.beginPath();
    c.arc(cx, cy, rr, 0, Math.PI * 2);
    c.stroke();

    c.fillStyle = 'rgba(166, 155, 141, 0.72)';
    c.font = '500 20px system-ui, sans-serif';
    c.fillText(`±${ringCents}¢`, cx, cy - rr - 8);
  }

  // Center bullseye dot
  c.fillStyle = '#f7d88b';
  c.beginPath();
  c.arc(cx, cy, 8, 0, Math.PI * 2);
  c.fill();

  // Spokes and plotted shot polygon
  const pts = [];
  for (let i = 0; i < 5; i++) {
    const angle = -Math.PI / 2 + (i * Math.PI * 2) / 5;
    const xEnd = cx + Math.cos(angle) * maxR;
    const yEnd = cy + Math.sin(angle) * maxR;
    c.strokeStyle = 'rgba(243, 238, 228, 0.14)';
    c.lineWidth = 1.5;
    c.beginPath();
    c.moveTo(cx, cy);
    c.lineTo(xEnd, yEnd);
    c.stroke();

    const r = summary.results[i];
    if (r) {
      const dist = errToRadius(Math.abs(r.centsError));
      const px = cx + Math.cos(angle) * dist;
      const py = cy + Math.sin(angle) * dist;
      pts.push({ x: px, y: py, r, angle });
    }

    // Axis label outside rim
    const lx = cx + Math.cos(angle) * (maxR + 46);
    const ly = cy + Math.sin(angle) * (maxR + 46);
    c.fillStyle = '#f3eee4';
    c.font = '700 26px system-ui, sans-serif';
    c.fillText(r ? r.noteName : `#${i + 1}`, lx, ly + 8);
  }

  if (pts.length >= 2) {
    c.fillStyle = 'rgba(111, 184, 176, 0.24)';
    c.strokeStyle = '#7fd0c7';
    c.lineWidth = 4;
    c.beginPath();
    pts.forEach((p, i) => {
      if (i === 0) c.moveTo(p.x, p.y);
      else c.lineTo(p.x, p.y);
    });
    if (pts.length >= 3) c.closePath();
    c.fill();
    c.stroke();
  }

  for (const p of pts) {
    const absErr = Math.abs(p.r.centsError);
    c.fillStyle = absErr <= 2.5 ? '#f7d88b' : absErr <= 12 ? '#9ee5d7' : '#e5a654';
    c.beginPath();
    c.arc(p.x, p.y, 12, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = '#12100e';
    c.lineWidth = 3;
    c.stroke();
  }

  // 5-row tabular breakdown
  const startY = 1295;
  const rowH = 78;
  summary.results.forEach((r, i) => {
    const y = startY + i * rowH;
    c.fillStyle = i % 2 === 0 ? 'rgba(255, 255, 255, 0.035)' : 'rgba(255, 255, 255, 0.015)';
    c.fillRect(92, y, 896, 66);

    const score = PitchCore.scoreFromAbsCents(Math.abs(r.centsError));
    c.textAlign = 'left';
    c.fillStyle = '#a69b8d';
    c.font = '600 28px system-ui, sans-serif';
    c.fillText(`${i + 1}`, 124, y + 43);

    c.fillStyle = '#f3eee4';
    c.font = '700 30px system-ui, sans-serif';
    c.fillText(`${r.noteName}  (${r.targetHz.toFixed(1)} Hz)`, 180, y + 43);

    c.textAlign = 'right';
    c.fillStyle = Math.abs(r.centsError) <= 2.5 ? '#f7d88b' : '#9ee5d7';
    c.font = '700 28px ui-monospace, SFMono-Regular, Consolas, monospace';
    c.fillText(`${PitchCore.formatCents(r.centsError, true)}¢`, 728, y + 42);

    c.fillStyle = '#a69b8d';
    c.font = '600 25px system-ui, sans-serif';
    c.fillText(`${r.beatHz.toFixed(1)} Hz · ${score.code}`, 958, y + 42);
  });

  // Footer
  c.textAlign = 'center';
  c.fillStyle = '#f3eee4';
  c.font = '600 28px system-ui, sans-serif';
  c.fillText(tr('cardCta'), 540, 1756);

  c.fillStyle = '#a69b8d';
  c.font = '500 24px ui-monospace, SFMono-Regular, Consolas, monospace';
  c.fillText('peterkuo.github.io/pitch-snipe', 540, 1806);

  c.fillStyle = '#8b8073';
  c.font = '500 22px system-ui, sans-serif';
  c.fillText(`${RELEASE} · Beta · by TaiOne`, 540, 1846);

  c.restore();
}

function getShareUrl() {
  return `${SHARE_BASE}?d=${activeDateKey}`;
}

function getReportText(summary) {
  return PitchCore.formatEmojiReport(summary, {
    title: tr('appTitle'),
    avgLabel: tr('avgShort'),
    rankLabel: tr(summary.rank.rankKey)
  }, getShareUrl());
}

function openReportDialog() {
  const summary = PitchCore.computeDailySummary(activeDateKey, dailyResults);
  el('reportDate').textContent = summary.dateKey;
  el('reportRankTitle').textContent = tr(summary.rank.rankKey);
  el('reportAvgVal').textContent = `±${summary.avgCents.toFixed(1)}¢`;
  el('reportBestVal').textContent = `±${summary.bestCents.toFixed(1)}¢`;
  el('reportScoreVal').textContent = String(summary.totalPoints);
  el('reportTextPreview').textContent = getReportText(summary);
  drawRadarCard(el('radarPreview'), summary);
  if (typeof reportDialog.showModal === 'function') reportDialog.showModal();
}

async function copyText(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {}
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

async function onCopyReport() {
  const summary = PitchCore.computeDailySummary(activeDateKey, dailyResults);
  const ok = await copyText(getReportText(summary));
  showToast(ok ? 'toastCopied' : 'toastCopyFail');
}

function onDownloadCard() {
  const summary = PitchCore.computeDailySummary(activeDateKey, dailyResults);
  const off = document.createElement('canvas');
  off.width = 1080;
  off.height = 1920;
  drawRadarCard(off, summary);

  const finish = url => {
    const a = document.createElement('a');
    a.setAttribute('href', url);
    a.setAttribute('download', `pitch-snipe-${activeDateKey}.png`);
    document.body.appendChild(a);
    a.click();
    a.remove();
    showToast('toastSaved');
  };

  if (typeof off.toBlob === 'function') {
    off.toBlob(blob => {
      if (!blob) {
        finish(off.toDataURL('image/png'));
        return;
      }
      const objUrl = URL.createObjectURL(blob);
      finish(objUrl);
      setTimeout(() => URL.revokeObjectURL(objUrl), 4000);
    }, 'image/png');
  } else {
    finish(off.toDataURL('image/png'));
  }
}

function renderCardBlob(summary) {
  return new Promise(resolve => {
    const off = document.createElement('canvas');
    off.width = 1080;
    off.height = 1920;
    drawRadarCard(off, summary);
    if (typeof off.toBlob === 'function') {
      off.toBlob(blob => resolve(blob || null), 'image/png');
    } else {
      resolve(null);
    }
  });
}

async function onShareReport() {
  const summary = PitchCore.computeDailySummary(activeDateKey, dailyResults);
  const text = getReportText(summary);
  if (navigator.share && typeof navigator.share === 'function') {
    try {
      if (typeof navigator.canShare === 'function' && typeof File === 'function') {
        const blob = await renderCardBlob(summary);
        if (blob) {
          const file = new File([blob], `pitch-snipe-${activeDateKey}.png`, { type: 'image/png' });
          if (navigator.canShare({ files: [file] })) {
            await navigator.share({ title: tr('appTitle'), text, files: [file] });
            return;
          }
        }
      }
      await navigator.share({ title: tr('appTitle'), text, url: getShareUrl() });
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }
  await onCopyReport();
}

// Language translation binding (all 18 webapp-kit languages supported)
function translate() {
  const code = currentLang();
  const t = messages[code] || messages.en;
  document.documentElement.lang = code;
  document.documentElement.dir = code === 'ar' ? 'rtl' : 'ltr';
  language.options[0].textContent = t.auto;
  language.value = choice || 'auto';
  el('language').setAttribute('aria-label', t.language);
  el('help').setAttribute('aria-label', t.help);
  el('close').setAttribute('aria-label', t.close);
  el('closeReport').setAttribute('aria-label', t.close);
  for (const node of document.querySelectorAll('[data-text]')) {
    const key = node.dataset.text;
    if (t[key]) node.textContent = t[key];
  }
  updateMuteIcon();
  if (challenge) renderReadouts();
  if (reportDialog.open) openReportDialog();
}

language.onchange = () => {
  choice = matchLanguage(language.value);
  try {
    if (choice) localStorage.setItem(STORAGE_LANG, choice);
    else localStorage.removeItem(STORAGE_LANG);
  } catch {}
  if (location.protocol !== 'file:') {
    const url = new URL(location.href);
    url.searchParams.delete('lang');
    history.replaceState(null, '', url);
  }
  translate();
};

window.addEventListener('languagechange', () => {
  if (!choice) translate();
});

// Wire controls
el('help').onclick = () => {
  audio.stopAll();
  helpDialog.showModal();
};
el('mute').onclick = () => {
  muted = !muted;
  saveMute();
  if (muted) audio.stopAll();
  updateMuteIcon();
};
el('modeDaily').onclick = () => {
  if (mode === 'daily') return;
  mode = 'daily';
  loadChallengeForCurrentState();
};
el('modePractice').onclick = () => {
  if (mode === 'practice') return;
  mode = 'practice';
  loadChallengeForCurrentState();
};
el('reportBadgeBtn').onclick = () => openReportDialog();
el('blindCue').onclick = onPlayTarget;
el('targetBtn').onclick = onPlayTarget;
el('pluckBtn').onclick = onPluckYours;
el('fineBtn').onclick = () => {
  fineLocked = !fineLocked;
  adaptiveGearLabel = fineLocked ? 'statusFine' : 'statusCoarse';
  renderReadouts();
};
el('lockBtn').onclick = onLockIn;
el('hearBlendBtn').onclick = () => {
  if (notifyMutedIfNeeded()) return;
  if (lastResult) audio.playDualReveal(lastResult.targetHz, lastResult.playerHz);
};
el('nextBtn').onclick = onNext;
el('copyReportBtn').onclick = onCopyReport;
el('downloadCardBtn').onclick = onDownloadCard;
el('shareBtn').onclick = onShareReport;
el('practiceFromReportBtn').onclick = () => {
  reportDialog.close();
  mode = 'practice';
  loadChallengeForCurrentState();
  if (!muted) {
    hasHeardTarget = true;
    audio.playPluck(challenge.targetHz, true);
    renderReadouts();
  }
};

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') audio.stopAll();
});

// Initialize
loadChallengeForCurrentState();
translate();
resizeCanvas();
requestAnimationFrame(renderFrame);
