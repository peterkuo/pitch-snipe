'use strict';

// Pure acoustic math, deterministic daily challenges, velocity damping and scoring.
// Zero DOM dependencies so Node tests can import and verify every invariant.
const PitchCore = (() => {
  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const HALF_SPAN_CENTS = 280; // Slider spans centerOffset ± 280 cents
  const MAX_CENTER_OFFSET = 105; // Hides target away from visual midpoint
  const MIN_START_OFFSET = 78; // Always start noticeably sharp or flat
  const MAX_START_OFFSET = 200;
  const DAILY_ROUNDS = 5;

  // Acoustic guitar open-string & low-fret comfortable range (110 Hz – 415 Hz)
  const GUITAR_STRINGS = [
    { number: 6, label: 'E2', baseHz: 110.0, gauge: 5.0 },
    { number: 5, label: 'A2', baseHz: 130.81, gauge: 4.1 },
    { number: 4, label: 'D3', baseHz: 164.81, gauge: 3.3 },
    { number: 3, label: 'G3', baseHz: 207.65, gauge: 2.6 },
    { number: 2, label: 'B3', baseHz: 261.63, gauge: 2.0 },
    { number: 1, label: 'E4', baseHz: 329.63, gauge: 1.5 }
  ];

  function centsToFreq(baseFreq, cents) {
    return baseFreq * Math.pow(2, cents / 1200);
  }

  function freqToCents(freq, baseFreq) {
    if (freq <= 0 || baseFreq <= 0) return 0;
    return 1200 * Math.log2(freq / baseFreq);
  }

  function beatFrequencyHz(f1, f2) {
    return Math.abs(f1 - f2);
  }

  function freqToNoteInfo(freq) {
    if (!(freq > 0)) return { name: '—', note: '—', octave: 0, centsOff: 0 };
    const midiFloat = 69 + 12 * Math.log2(freq / 440);
    const midi = Math.round(midiFloat);
    const name = NOTE_NAMES[((midi % 12) + 12) % 12];
    const octave = Math.floor(midi / 12) - 1;
    const centsOff = (midiFloat - midi) * 100;
    return { name: name + octave, note: name, octave, centsOff };
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function dateKeyToSeed(dateKey) {
    const str = String(dateKey || '2026-01-01');
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h || 1;
  }

  function getTodayKey(date = new Date()) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function isValidDateKey(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const [y, m, d] = value.split('-').map(Number);
    if (m < 1 || m > 12 || d < 1 || d > 31) return false;
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }

  function buildChallenge(rng, index, total) {
    // Spread rounds across distinct guitar string registers with gentle micro-detune
    // so external concert-pitch tuner charts can't spoil the blind ear challenge.
    const midiPool = [48, 50, 52, 53, 55, 57, 59, 60, 62, 64, 65, 67];
    const midi = midiPool[Math.floor(rng() * midiPool.length)];
    const microShift = (rng() * 44) - 22; // ±22¢ off A=440 grid
    const baseHz = 440 * Math.pow(2, (midi - 69) / 12);
    const targetHz = Number(centsToFreq(baseHz, microShift).toFixed(4));

    // Visual gauge matches pitch register (thicker for lower frequencies)
    const norm = Math.max(0, Math.min(1, (midi - 48) / (67 - 48)));
    const stringNumber = Math.max(1, Math.min(6, Math.round(6 - norm * 5)));
    const gauge = Number((4.8 - norm * 3.1).toFixed(2));

    // Secret visual center offset ensures target is NOT sitting at midpoint of stage
    const centerOffset = Number(((rng() * 2 - 1) * MAX_CENTER_OFFSET).toFixed(2));

    // Guarantee starting pitch is clearly away from 0 cents and inside slider range
    const dir = rng() < 0.5 ? -1 : 1;
    const mag = MIN_START_OFFSET + rng() * (MAX_START_OFFSET - MIN_START_OFFSET);
    const minCents = centerOffset - HALF_SPAN_CENTS + 14;
    const maxCents = centerOffset + HALF_SPAN_CENTS - 14;
    const rawStart = dir * mag;
    let startCents = Math.max(minCents, Math.min(maxCents, rawStart));
    if (Math.abs(startCents) < MIN_START_OFFSET * 0.7) {
      startCents = Math.max(minCents, Math.min(maxCents, -dir * (MIN_START_OFFSET + 24)));
    }
    startCents = Number(startCents.toFixed(2));

    const noteInfo = freqToNoteInfo(targetHz);
    return {
      index,
      total,
      targetHz,
      noteName: noteInfo.name,
      stringNumber,
      gauge,
      centerOffset,
      startCents,
      minCents: Number((centerOffset - HALF_SPAN_CENTS).toFixed(2)),
      maxCents: Number((centerOffset + HALF_SPAN_CENTS).toFixed(2))
    };
  }

  function getDailyChallenges(dateKey) {
    const rng = mulberry32(dateKeyToSeed('pitch-snipe:' + dateKey));
    const chosenMidis = [];
    const pools = [
      [48, 50, 52],       // warm bass register
      [53, 55, 57],       // low-mid register
      [58, 60, 62],       // mid register
      [62, 64, 65],       // upper-mid register
      [64, 66, 67]        // singing treble register
    ];
    // Shuffle register order deterministically per day
    const order = [0, 1, 2, 3, 4];
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = order[i];
      order[i] = order[j];
      order[j] = tmp;
    }

    const rounds = [];
    for (let i = 0; i < DAILY_ROUNDS; i++) {
      const pool = pools[order[i]];
      const midi = pool[Math.floor(rng() * pool.length)];
      chosenMidis.push(midi);
      const microShift = (rng() * 44) - 22;
      const baseHz = 440 * Math.pow(2, (midi - 69) / 12);
      const targetHz = Number(centsToFreq(baseHz, microShift).toFixed(4));
      const norm = Math.max(0, Math.min(1, (midi - 48) / (67 - 48)));
      const stringNumber = Math.max(1, Math.min(6, Math.round(6 - norm * 5)));
      const gauge = Number((4.8 - norm * 3.1).toFixed(2));
      const centerOffset = Number(((rng() * 2 - 1) * MAX_CENTER_OFFSET).toFixed(2));
      const dir = rng() < 0.5 ? -1 : 1;
      const mag = MIN_START_OFFSET + rng() * (MAX_START_OFFSET - MIN_START_OFFSET);
      const minCents = centerOffset - HALF_SPAN_CENTS;
      const maxCents = centerOffset + HALF_SPAN_CENTS;
      let startCents = Math.max(minCents + 16, Math.min(maxCents - 16, dir * mag));
      if (Math.abs(startCents) < MIN_START_OFFSET * 0.7) {
        startCents = Math.max(minCents + 16, Math.min(maxCents - 16, -dir * (MIN_START_OFFSET + 28)));
      }
      startCents = Number(startCents.toFixed(2));
      rounds.push({
        index: i,
        total: DAILY_ROUNDS,
        targetHz,
        noteName: freqToNoteInfo(targetHz).name,
        stringNumber,
        gauge,
        centerOffset,
        startCents,
        minCents: Number(minCents.toFixed(2)),
        maxCents: Number(maxCents.toFixed(2))
      });
    }
    return rounds;
  }

  function createPracticeChallenge(roundIndex = 0, rng = Math.random) {
    return buildChallenge(rng, roundIndex, 0);
  }

  function clampPlayerCents(cents, centerOffset, halfSpan = HALF_SPAN_CENTS) {
    const min = centerOffset - halfSpan;
    const max = centerOffset + halfSpan;
    if (!Number.isFinite(cents)) return centerOffset;
    return Math.max(min, Math.min(max, cents));
  }

  // Adaptive damping: fast drag = coarse tuning (~3 semitones per width),
  // slow careful slide = precision micro-tuning (~5.5× finer).
  function applyVelocitySensitivity(rawDeltaPx, speedPxPerMs, stageSpanPx, fineLocked) {
    if (!Number.isFinite(rawDeltaPx) || rawDeltaPx === 0) return 0;
    const span = Math.max(180, stageSpanPx || 320);
    const coarsePerPx = (HALF_SPAN_CENTS * 1.18) / span;
    const speed = Math.max(0, Number.isFinite(speedPxPerMs) ? speedPxPerMs : 0);
    let factor;
    if (fineLocked) {
      factor = 0.22;
    } else if (speed <= 0.16) {
      factor = 0.24;
    } else if (speed >= 0.65) {
      factor = 1.05;
    } else {
      const t = (speed - 0.16) / (0.65 - 0.16);
      // Smoothstep curve for organic tuning-peg feel
      const smooth = t * t * (3 - 2 * t);
      factor = 0.24 + smooth * (1.05 - 0.24);
    }
    return rawDeltaPx * coarsePerPx * factor;
  }

  function scoreFromAbsCents(absCents) {
    const err = Math.max(0, Math.abs(absCents));
    let points;
    if (err <= 1.0) points = 1000;
    else if (err <= 10) points = Math.round(1000 - (err - 1) * 14);
    else if (err <= 30) points = Math.round(874 - (err - 10) * 12);
    else if (err <= 70) points = Math.round(634 - (err - 30) * 8);
    else points = Math.max(0, Math.round(314 - (err - 70) * 2.5));

    if (err <= 1.5) return { points, tierKey: 'tierBullseye', pip: '🎯', code: 'S+' };
    if (err <= 5.0) return { points, tierKey: 'tierLock', pip: '🟨', code: 'S' };
    if (err <= 12.0) return { points, tierKey: 'tierClose', pip: '🟩', code: 'A' };
    if (err <= 25.0) return { points, tierKey: 'tierNear', pip: '🟦', code: 'B' };
    if (err <= 50.0) return { points, tierKey: 'tierDrift', pip: '🟧', code: 'C' };
    return { points, tierKey: 'tierWide', pip: '⬜', code: 'D' };
  }

  function rankFromAvgCents(avgCents) {
    const avg = Math.max(0, avgCents);
    if (avg <= 2.5) return { rankKey: 'rankMaster', stars: 5, code: 'S+' };
    if (avg <= 6.0) return { rankKey: 'rankConcert', stars: 5, code: 'S' };
    if (avg <= 12.0) return { rankKey: 'rankStudio', stars: 4, code: 'A' };
    if (avg <= 22.0) return { rankKey: 'rankSharp', stars: 3, code: 'B' };
    if (avg <= 40.0) return { rankKey: 'rankWarm', stars: 2, code: 'C' };
    return { rankKey: 'rankTourist', stars: 1, code: 'D' };
  }

  function formatCents(cents, includeSign = true) {
    if (!Number.isFinite(cents)) return '—';
    const rounded = Number(cents.toFixed(1));
    const safe = Object.is(rounded, -0) ? 0 : rounded;
    if (!includeSign) return Math.abs(safe).toFixed(1);
    if (safe > 0) return '+' + safe.toFixed(1);
    return safe.toFixed(1);
  }

  function computeDailySummary(dateKey, results) {
    const list = Array.isArray(results) ? results.filter(Boolean) : [];
    const count = list.length;
    if (count === 0) {
      return { dateKey, count: 0, avgCents: 0, bestCents: 0, totalPoints: 0, rank: rankFromAvgCents(999), results: [] };
    }
    const absValues = list.map(r => Math.abs(r.centsError));
    const avgCents = Number((absValues.reduce((a, b) => a + b, 0) / count).toFixed(1));
    const bestCents = Number(Math.min(...absValues).toFixed(1));
    const totalPoints = list.reduce((a, r) => a + (r.points || 0), 0);
    return {
      dateKey,
      count,
      avgCents,
      bestCents,
      totalPoints,
      rank: rankFromAvgCents(avgCents),
      results: list
    };
  }

  function formatEmojiReport(summary, labels, shareUrl) {
    const pips = summary.results.map(r => scoreFromAbsCents(Math.abs(r.centsError)).pip).join('');
    const rowLines = summary.results.map((r, i) => {
      const sign = formatCents(r.centsError, true);
      const pip = scoreFromAbsCents(Math.abs(r.centsError)).pip;
      return `${i + 1}. ${pip} ${r.noteName.padEnd(3, ' ')} ${sign}¢ (${r.beatHz.toFixed(1)}Hz)`;
    });
    const title = labels.title || 'Pitch Snipe';
    const avgLabel = labels.avgLabel || 'Avg';
    const rankLabel = labels.rankLabel || summary.rank.code;
    return [
      `🎸 ${title} · ${summary.dateKey}`,
      `${pips}  ±${summary.avgCents.toFixed(1)}¢ (${avgLabel})`,
      `${rankLabel} · ${summary.totalPoints} pts`,
      ...rowLines,
      shareUrl
    ].join('\n');
  }

  function validateSavedDaily(raw, expectedDateKey) {
    if (!raw || typeof raw !== 'object') return null;
    if (raw.dateKey !== expectedDateKey) return null;
    if (!Array.isArray(raw.results) || raw.results.length > DAILY_ROUNDS) return null;
    const clean = [];
    for (const item of raw.results) {
      if (!item || typeof item !== 'object') return null;
      if (!Number.isFinite(item.centsError) || Math.abs(item.centsError) > 1200) return null;
      if (!Number.isFinite(item.targetHz) || item.targetHz < 40 || item.targetHz > 2000) return null;
      if (!Number.isFinite(item.playerHz) || item.playerHz < 40 || item.playerHz > 2500) return null;
      if (typeof item.noteName !== 'string' || item.noteName.length > 8) return null;
      const absErr = Math.abs(item.centsError);
      const beatHz = beatFrequencyHz(item.targetHz, item.playerHz);
      const score = scoreFromAbsCents(absErr);
      clean.push({
        index: clean.length,
        targetHz: Number(item.targetHz.toFixed(4)),
        playerHz: Number(item.playerHz.toFixed(4)),
        noteName: item.noteName,
        centsError: Number(item.centsError.toFixed(2)),
        beatHz: Number(beatHz.toFixed(2)),
        points: score.points,
        code: score.code
      });
    }
    return { dateKey: expectedDateKey, results: clean };
  }

  return {
    HALF_SPAN_CENTS,
    DAILY_ROUNDS,
    GUITAR_STRINGS,
    centsToFreq,
    freqToCents,
    beatFrequencyHz,
    freqToNoteInfo,
    mulberry32,
    dateKeyToSeed,
    getTodayKey,
    isValidDateKey,
    getDailyChallenges,
    createPracticeChallenge,
    clampPlayerCents,
    applyVelocitySensitivity,
    scoreFromAbsCents,
    rankFromAvgCents,
    formatCents,
    computeDailySummary,
    formatEmojiReport,
    validateSavedDaily
  };
})();

if (typeof module !== 'undefined') module.exports = PitchCore;
