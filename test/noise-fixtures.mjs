// Test-only noise signals. These were app presets (knock, voices, birds, thumps, general, then hum and drip) until the app was cut to Traffic and Custom.
// They stay here so the analyzer tests keep a spread of real-world noise shapes (low, mid, high, speech-like, broadband).
// Not shipped: nothing in src/ imports this file.
export const FIXTURE_NOISES = [
  {
    "id": "knock",
    "label": "Knocks & doors",
    "covers": "Knocking, door slams, cabinet bangs",
    "offender": {
      "lo": 100,
      "hi": 3000
    },
    "maskDesc": "Pink noise, 80 Hz to 3.5 kHz",
    "base": "pink",
    "hp": 80,
    "lp": 3500,
    "peaks": [],
    "why": "A knock is a short burst across the low and mid range. A steady mask in that range shrinks the jump between quiet and knock. It cannot hide a loud knock completely, but it makes the startle smaller.",
    "trim": 0.9295,
    "needsLowEnd": false
  },
  {
    "id": "voices",
    "label": "Voices & TV",
    "covers": "Talking through a wall, TV, hallway chatter",
    "offender": {
      "lo": 125,
      "hi": 4000
    },
    "maskDesc": "Pink noise with a speech-range lift near 400 Hz, 150 Hz to 4.5 kHz",
    "base": "pink",
    "hp": 150,
    "lp": 4500,
    "peaks": [
      {
        "f": 400,
        "q": 0.6,
        "gain": 3
      }
    ],
    "why": "Speech carries most of its energy between roughly 150 Hz and 4 kHz. Covering that range makes words harder to pick out, and unintelligible speech is easier to ignore than words you can follow.",
    "trim": 0.8301,
    "needsLowEnd": false
  },
  {
    "id": "birds",
    "label": "Birds",
    "covers": "Morning birdsong, chirps",
    "offender": {
      "lo": 2000,
      "hi": 8000
    },
    "maskDesc": "White noise, 1.8 kHz to 9 kHz",
    "base": "white",
    "hp": 1800,
    "lp": 9000,
    "peaks": [],
    "why": "Birdsong is high pitched. Brown noise and other bass-heavy masks leave that range open, so the chirps come through. Only a mask with energy up there covers them.",
    "trim": 1.0933,
    "needsLowEnd": false
  },
  {
    "id": "thumps",
    "label": "Footsteps & thumps",
    "covers": "Upstairs footsteps, bass from a neighbor, impacts",
    "offender": {
      "lo": 20,
      "hi": 200
    },
    "maskDesc": "Deep brown noise, rolled off above about 250 Hz",
    "base": "brown",
    "hp": 20,
    "lp": 250,
    "peaks": [],
    "why": "Impacts through a floor or wall arrive as low thuds. Only a deep mask reaches that range. A speaker that cannot reproduce low frequencies will not play this mask at all.",
    "trim": 0.8151,
    "needsLowEnd": true
  },
  {
    "id": "general",
    "label": "Not sure",
    "covers": "Mixed or unidentified noise",
    "offender": null,
    "maskDesc": "Pink noise across the full range",
    "base": "pink",
    "hp": 20,
    "lp": 12000,
    "peaks": [],
    "why": "Pink noise spreads energy evenly per octave, so it covers a little of everything. It is the safe default, but a shaped mask usually covers a specific noise at a lower volume.",
    "trim": 0.7193,
    "needsLowEnd": false
  },
  {
    "id": "hum",
    "label": "Appliance hum",
    "covers": "Washing machine, fridge, fan, dryer",
    "offender": {
      "lo": 50,
      "hi": 500
    },
    "maskDesc": "Brown noise, rolled off above about 700 Hz",
    "base": "brown",
    "hp": 40,
    "lp": 700,
    "peaks": [],
    "why": "Machine hum sits low. A low-heavy mask covers it. Hums are partly tonal, which noise covers less efficiently than broadband sound, so expect to run this one a little louder than the others.",
    "trim": 0.9537,
    "needsLowEnd": true
  },
  {
    "id": "drip",
    "label": "Dripping tap",
    "covers": "Dripping faucet, ticking clock, clicks",
    "offender": {
      "lo": 1000,
      "hi": 4000
    },
    "maskDesc": "White noise, 900 Hz to 6 kHz",
    "base": "white",
    "hp": 900,
    "lp": 6000,
    "peaks": [],
    "why": "A drip is a short click spread across the mid and upper range. A low rumble would not touch it. A steady wash in the mid and high range does, and a constant sound removes the gap of silence that makes each drip noticeable.",
    "trim": 1.2718,
    "needsLowEnd": false
  }
];
