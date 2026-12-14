// Reads the session a stretch at a time, in order, keeping a running memory of the game:
//   - which lines are table talk ("squirrels"): the AI marks the lines, on half-overlapping 30-line stretches,
//     knowing where the story stands (so a runner haggling over a phone in character isn't "real life")
//   - where the runners are and whether a real fight is going on
//   - what actually happened in the story (confirmed by the GM, not players joking)
//
// Each line gets two looks (the stretches overlap by half); the votes are smoothed over neighboring lines, so a
// one-line wobble doesn't flip back and forth, but a two-minute tangent about vape flavors still counts.

export const LINES_SYSTEM = `You sort the lines of a messy speech-to-text transcript from a Shadowrun tabletop RPG night played over
voice chat (Discord + Roll20). Mark the lines where the group is OFF-TOPIC ("squirreling").

ON-TOPIC = the game: the story, the GM describing or voicing people, plans, dice and rules, Roll20 clicks for rolls and
tokens, character sheets, builds and gear, Shadowrun lore, jokes about what's happening in the game, and anything said IN
CHARACTER, even ordinary things (food, phones, bars, money, cars) because the runners and NPCs live in that world.
Use WHERE THINGS STAND to tell in-character talk from real life.
OFF-TOPIC = real life and other stuff: work, family, health, real food and drinks, real places, other games, shows,
movies, YouTube, music, news, jokes that have nothing to do with the game, the transcription bot itself, fixing mics /
Discord / computers, breaks, waiting for people, hellos and goodbyes.

A tangent can be 3 lines or 300. Filler ("yeah", "okay", laughing) goes with the lines around it.
Reply with JSON only: {"offTopic": ["4-11", 15], "about": "a few words on the off-topic talk"}.
Use the line numbers shown. If every line is about the game: {"offTopic": [], "about": ""}`;

export const TRACKER_SYSTEM = `You follow the STORY of a Shadowrun tabletop RPG night, one stretch of a messy speech-to-text
transcript at a time. Lines marked [GM] are the game master. You get WHERE THINGS STAND from before; update it.

Players joke and talk big all the time ("I'd shoot him", "we're all gonna die", "he died lol", "I stab him").
Something only HAPPENED in the story if the GM narrates it or confirms it (describes the result, asks for the roll
and resolves it). Jokes, threats, plans, hypotheticals, rules talk, character-sheet talk and stories about other
games are NOT events. If nothing new happened in the story, "happened" is empty.
A fight (combat) starts when the GM runs one: initiative is rolled, attacks are rolled and resolved.
The GM jokes too: a death or attack with no dice rolled during character setup or chatting is a joke.
Once a fight has started it KEEPS GOING (combat: true) while there are turns, attacks, damage, soak or defense rolls,
rules lookups or tech trouble in the middle of it. It only ends when the GM says so, the enemies are down, fled or gave
up, or the story has clearly moved on to something else.

Reply with JSON only:
{"scene": "where the runners are and what they're doing, one short sentence",
 "combat": true or false,
 "happened": "the new thing that really happened in the story in this stretch, one short sentence, or empty"}`;

const WINDOW = 30;   // lines per question
const STEP = 15;     // stretches overlap by half
const CONTEXT = 4;   // earlier lines shown (not labeled) so the AI knows what's being answered

const lineText = (l, isGM) => `${isGM(l) ? '[GM] ' : ''}${l.speaker}: ${String(l.text).slice(0, 220)}`;
const yes = (v) => v === true || /^(true|yes|y)$/i.test(String(v).trim());
const clean = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

// Filler that can't be judged on its own ("yeah", "okay", "hahaha", "bye"); it takes the label of its neighbors.
const FILLER = /^(yeah|yep|yes|yup|no|nope|nah|ok|okay|all ?right|alright|right|mm-?hmm|mhm|uh-?huh|um+|uh+|oh+|ah+|hm+|huh|so|and|i|but|well|bye|thank you|thanks|you|what|wow|nice|cool|sure|true|exactly|ha(ha)*|he(he)*|lol|silence)[.!?,\s]*$/i;
export const isFiller = (text) => {
  const t = String(text || '').trim();
  return !t || FILLER.test(t) || /^(h[ae]){2,}h?[.!]*$/i.test(t) || t.split(/\s+/).length <= 1;
};

// "4-11", 15, [4, 11], "4 to 11", "L4-L11" -> line numbers 1..size.
export function parseLineList(v, size) {
  const out = new Set();
  const add = (a, b = a) => {
    a = Math.round(Number(a)); b = Math.round(Number(b));
    if (!Number.isFinite(a) || !Number.isFinite(b)) return;
    if (b < a) [a, b] = [b, a];
    for (let i = Math.max(1, a); i <= Math.min(size, b); i++) out.add(i);
  };
  const walk = (x) => {
    if (x == null) return;
    if (Array.isArray(x)) {
      if (x.length === 2 && x.every((y) => typeof y === 'number') && x[1] - x[0] > 1) return add(x[0], x[1]);
      return x.forEach(walk);
    }
    if (typeof x === 'number') return add(x);
    if (typeof x === 'object') return add(x.from ?? x.start, x.to ?? x.end ?? x.from ?? x.start);
    for (const part of String(x).split(/[,;]/)) {
      const m = part.replace(/L/gi, '').match(/(\d+)\s*(?:-|–|to|through)\s*(\d+)/i);
      if (m) add(m[1], m[2]);
      else { const n = part.match(/\d+/); if (n) add(n[0]); }
    }
  };
  walk(v);
  return out;
}

// Turns per-line votes into clean stretches: filler follows its neighbors, two-line blips are dropped,
// and short "game" gaps inside a tangent are part of the tangent.
export function smoothLabels(lines, score) {
  const n = lines.length;
  const filler = lines.map((l) => isFiller(l.text));
  // Average each line's vote with its neighbors (closer ones count more), ignoring filler.
  const val = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    let s = 0, w = 0;
    for (let d = -3; d <= 3; d++) {
      const j = i + d;
      if (j < 0 || j >= n || score[j] == null || (filler[j] && d !== 0)) continue;
      const wt = d === 0 ? 3 : d === 1 || d === -1 ? 2 : 1;
      s += score[j] * wt; w += wt;
    }
    val[i] = w ? s / w : 0;
  }
  const off = val.map((v) => v > 0.5);
  // Filler takes the label of the nearest real lines (off only if both sides are off).
  for (let i = 0; i < n; i++) {
    if (!filler[i]) continue;
    let a = i - 1, b = i + 1;
    while (a >= 0 && filler[a]) a--;
    while (b < n && filler[b]) b++;
    off[i] = (a < 0 || off[a]) && (b >= n || off[b]) && (a >= 0 || b < n);
  }
  const runs = () => {
    const r = [];
    for (let i = 0; i < n;) { let j = i; while (j < n && off[j] === off[i]) j++; r.push([i, j, off[i]]); i = j; }
    return r;
  };
  const real = (a, b) => { let c = 0; for (let i = a; i < b; i++) if (!filler[i]) c++; return c; };
  // Short game gaps (≤ 2 real lines) inside a tangent belong to it.
  for (const [a, b, isOff] of runs()) if (!isOff && a > 0 && b < n && real(a, b) <= 2) for (let i = a; i < b; i++) off[i] = true;
  // Tangents of fewer than 3 real lines are blips.
  for (const [a, b, isOff] of runs()) if (isOff && real(a, b) < 3) for (let i = a; i < b; i++) off[i] = false;
  return off;
}

// Returns a Set of table-talk line indexes, with .verdicts (one per 30-line block: from, to, playing, scene,
// combat, happened) and .combat (a Set of line indexes during a real fight).
// askAI(system, user, maxTokens, {json}) -> string.
export async function findTableTalk(lines, askAI, { isGM = () => false, onProgress = () => {}, log = () => {} } = {}) {
  const n = lines.length;
  const empty = Object.assign(new Set(), { verdicts: [], combat: new Set() });
  if (n < 8) return empty;
  const starts = [];
  for (let s = 0; s < n; s += STEP) {
    starts.push(Math.min(s, Math.max(0, n - WINDOW)));
    if (s + WINDOW >= n) break;
  }
  const blocks = Math.ceil(n / WINDOW);
  const totalSteps = starts.length + blocks;
  let step = 0;
  const votes = new Array(n).fill(0), counts = new Array(n).fill(0);
  const provisional = (i) => counts[i] > 0 && votes[i] / counts[i] > 0.5;

  // Story state, carried from block to block.
  const verdicts = [];
  const combatLines = new Set();
  let scene = '', combat = false, lastFightBlock = -99;
  const events = [];
  const offAbout = [];

  const story = async (k) => {
    const from = k * WINDOW, to = Math.min(n, from + WINDOW);
    const game = [];
    for (let i = from; i < to; i++) if (!provisional(i)) game.push(i);
    const v = { from, to, playing: game.length >= (to - from) / 2, scene, combat, happened: '' };
    if (game.length >= 6) {
      const text = game.map((i) => lineText(lines[i], isGM)).join('\n');
      const before = `WHERE THINGS STAND: ${scene || 'the session is just starting'}\nIN A FIGHT RIGHT NOW: ${combat ? 'yes' : 'no'}\n` +
        `RECENT EVENTS: ${events.slice(-4).join(' / ') || 'none yet'}`;
      try {
        const raw = await askAI(TRACKER_SYSTEM, `${before}\n\nTHIS STRETCH:\n${text}`, 160, { json: true });
        const m = String(raw).match(/\{[\s\S]*\}/);
        const j = m ? JSON.parse(m[0]) : {};
        v.scene = clean(j.scene, 200) || scene;
        v.combat = yes(j.combat);
        // In Shadowrun every real fight starts with initiative. No initiative, no new fight (the GM jokes too),
        // unless a fight was going a couple of minutes ago (the AI let go of it during a rules lookup).
        if (v.combat && !combat && !/\binitiative\b/i.test(text) && k - lastFightBlock > 3) v.combat = false;
        // A fight doesn't start in the middle of table talk.
        if (v.combat && !combat && !v.playing) v.combat = false;
        let h = clean(j.happened, 240);
        if (/^(none|nothing|n\/a|empty|no new|nothing new)/i.test(h)) h = '';
        // Outside a fight, deaths and gunshots are jokes (players, and GMs, do this a lot).
        if (!v.combat && !combat) {
          h = withoutViolence(h);
          v.scene = withoutViolence(v.scene) || scene;
        }
        if (h && !similar(h, events.at(-1))) { v.happened = h; events.push(h); }
      } catch (err) {
        log(`[game tracker] story stretch ${k + 1} skipped: ${err.message}`);
      }
    }
    scene = v.scene; combat = v.combat;
    if (v.combat) lastFightBlock = k;
    verdicts.push(v);
    onProgress(++step, totalSteps);
  };

  let nextBlock = 0;
  for (let w = 0; w < starts.length; w++) {
    const from = starts[w], to = Math.min(n, from + WINDOW);
    const ctx = lines.slice(Math.max(0, from - CONTEXT), from).map((l) => lineText(l, isGM)).join('\n');
    const numbered = lines.slice(from, to).map((l, i) => `${i + 1}. ${lineText(l, isGM)}`).join('\n');
    const user = `WHERE THINGS STAND: ${scene || 'the session is just starting'}${combat ? ' (a fight is going on)' : ''}\n\n` +
      (ctx ? `JUST BEFORE (don't label these):\n${ctx}\n\n` : '') + `LINES TO SORT:\n${numbered}`;
    try {
      const raw = await askAI(LINES_SYSTEM, user, 120, { json: true });
      const m = String(raw).match(/\{[\s\S]*\}/);
      const j = m ? JSON.parse(m[0]) : {};
      const marked = parseLineList(j.offTopic ?? j.off_topic ?? j.lines ?? j.offtopic, to - from);
      for (let i = from; i < to; i++) { counts[i]++; if (marked.has(i - from + 1)) votes[i]++; }
      if (marked.size && j.about) offAbout.push(clean(j.about, 60));
    } catch (err) {
      log(`[game tracker] stretch ${w + 1} skipped: ${err.message}`);
    }
    onProgress(++step, totalSteps);
    // Follow the story for every block whose lines have now had all their looks.
    const settled = w === starts.length - 1 ? n : starts[w + 1];
    while (nextBlock < blocks && Math.min(n, (nextBlock + 1) * WINDOW) <= settled) await story(nextBlock++);
  }
  while (nextBlock < blocks) await story(nextBlock++);

  // Final labels: smoothed votes (lines no stretch answered for count as game).
  const score = votes.map((v, i) => (counts[i] ? v / counts[i] : null));
  const offs = smoothLabels(lines, score);
  const out = new Set();
  for (let i = 0; i < n; i++) if (offs[i]) out.add(i);
  for (const v of verdicts) {
    let g = 0;
    for (let i = v.from; i < v.to; i++) if (!out.has(i)) g++;
    v.playing = g >= (v.to - v.from) / 2;
  }
  // A single quiet block inside a fight (a rules lookup, a screen that won't load) is still the fight.
  for (let k = 1; k + 1 < verdicts.length; k++) {
    if (!verdicts[k].combat && verdicts[k - 1].combat && verdicts[k + 1].combat) verdicts[k].combat = true;
  }
  for (const v of verdicts) if (v.combat) for (let i = v.from; i < v.to; i++) if (!out.has(i)) combatLines.add(i);
  log(`[game tracker] ${out.size} of ${n} lines table talk, ${verdicts.filter((v) => v.combat).length} stretches in combat, ` +
    `${events.length} events${offAbout.length ? ` (squirrels: ${[...new Set(offAbout)].slice(0, 8).join('; ')})` : ''}`);
  return Object.assign(out, { verdicts, combat: combatLines });
}

// Drops the parts of a sentence that say someone died, was shot, killed or stabbed.
const VIOLENCE = /\b(died|dies|dying|dead|killed|kills|shot|stabbed|murdered|drive-?by)\b/i;
export function withoutViolence(text) {
  if (!text || !VIOLENCE.test(text)) return text;
  return text.split(/(?<=[.;])\s+|,\s*(?:and\s+|after\s+|with\s+|while\s+)?/).filter((part) => !VIOLENCE.test(part))
    .join(', ').replace(/,\s*$/, '').trim();
}

// Same event said twice in a row ("the GM clarified..." / "The GM clarified...")?
function similar(a, b) {
  if (!a || !b) return false;
  const w = (t) => new Set(String(t).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((x) => x.length > 3));
  const A = w(a), B = w(b);
  if (!A.size || !B.size) return false;
  let same = 0;
  for (const x of A) if (B.has(x)) same++;
  return same / Math.min(A.size, B.size) >= 0.6;
}

// The game log for the recap writer: where the team went, fights, and GM-confirmed events, in order.
export function gameLogText(sceneLog = []) {
  if (!sceneLog.length) return '';
  const out = [];
  let lastScene = '', inFight = false, fights = 0;
  for (const v of sceneLog) {
    if (v.combat && !inFight) { fights++; out.push(`⚔️ A fight starts (${v.scene || 'scene unclear'})`); }
    if (!v.combat && inFight) out.push('⚔️ The fight ends');
    inFight = v.combat;
    if (v.scene && v.scene !== lastScene && v.playing) { out.push(`📍 ${v.scene}`); lastScene = v.scene; }
    if (v.happened) out.push(`• ${v.happened}`);
  }
  if (inFight) out.push('⚔️ (still fighting when the session ended)');
  const head = fights ? `There were ${fights} fight(s) this session.` : 'There was NO combat this session. Treat any talk of shooting, stabbing, dying or killing as jokes unless an event below says it happened.';
  return `${head}\n${out.join('\n')}`;
}
