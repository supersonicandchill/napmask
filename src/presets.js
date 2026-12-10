// Mask presets. Every value here is a general-acoustics starting point, not a
// measured result. `offender` is the typical range where the unwanted sound
// carries its energy; `base` + filters shape the mask to cover that range.
// `trim` values live in trims.js and are produced by test/calibrate.mjs so
// every preset plays at a similar level.
import trims from './trims.js';

export const CUSTOM_BANDS = [
  { f: 120, label: '120 Hz', name: 'Low' },
  { f: 400, label: '400 Hz', name: 'Low-mid' },
  { f: 1200, label: '1.2 kHz', name: 'Mid' },
  { f: 3500, label: '3.5 kHz', name: 'High-mid' },
  { f: 9000, label: '9 kHz', name: 'High' },
];

// Octave-spaced bands the measured mask is fitted with.
export const MEASURED_BANDS = [63, 125, 250, 500, 1000, 2000, 4000, 8000].map((f) => ({ f, q: 1.41 }));

// Template for the mask built from a measurement. The engine fills in `base`,
// the band gains and the level trim once a measurement has been fitted.
export const MEASURED_TEMPLATE = {
  id: 'measured',
  label: 'Your room',
  covers: 'The noise you measured',
  offender: null,
  maskDesc: 'Noise shaped to the spectrum it heard',
  base: 'pink',
  hp: 20,
  lp: 14000,
  peaks: [],
  bands: MEASURED_BANDS,
  why: 'This mask follows the frequency shape of the noise it listened to, so it puts its energy where that noise has energy. If the noise came in bursts, such as knocks or drips, the mask follows the bursts. If it was steady, it follows the average.',
  trim: 1,
  needsLowEnd: false,
};

const raw = [
  {
    id: 'traffic',
    label: 'Traffic',
    covers: 'Road rumble, tire hiss, passing trucks',
    offender: { lo: 40, hi: 2000 },
    maskDesc: 'Brown noise, rolled off above about 1.8 kHz',
    base: 'brown',
    hp: 30,
    lp: 1800,
    peaks: [],
    why: 'Road noise is heavy in the low end and falls off toward the highs. Brown noise has roughly the same downward slope, so it fills the same range and a passing truck stands out less against it.',
  },
  {
    id: 'custom',
    label: 'Custom',
    covers: 'Shape your own mask',
    offender: null,
    maskDesc: 'Pink noise with five bands you adjust',
    base: 'pink',
    hp: 20,
    lp: 14000,
    peaks: [],
    why: 'Move the sliders up where your noise lives and down where it does not. Start with the preset closest to your noise and adjust by ear.',
  },
];

export const PRESETS = raw.map((p) => ({
  ...p,
  trim: trims[p.id] ?? 1,
  // Low-end badge: the offending sound reaches below 100 Hz.
  needsLowEnd: p.offender ? p.offender.lo < 100 : false,
}));

export const PRESET_BY_ID = Object.fromEntries(PRESETS.map((p) => [p.id, p]));
