// The game's gear: which pieces there are and who can wear them (the outfit picker's list), and what the pieces worn
// together show and hide of each other and of the body (hair under a hat, gloves under a sleeve).

import {sheet} from './excel.js';
import {raceCode} from './appearance.js';

const ITEM_NAME = 9, ITEM_ICON = 10, ITEM_SLOT = 17, ITEM_DYES = 28, ITEM_MODEL = 47;  // Item columns
export const SLOTS = ['met', 'top', 'glv', 'dwn', 'sho'];  // head, body, hands, legs, feet: as model names have them
const SLOT_COLUMNS = [2, 3, 4, 6, 7];  // EquipSlotCategory: 1 in the slot a piece is worn in, -1 in those it keeps empty
const pad4 = n => String(n).padStart(4, '0');

/** EquipSlotCategory's rows for these five slots: id -> {slot, covers: bits of the slots that stay empty under the piece
 *  (a robe's hands, legs and feet; a suit's hat)}. */
async function slotCategories(repo) {
  const s = await sheet(repo, 'EquipSlotCategory'), out = new Map();
  for (const id of s.rows.keys()) {
    const v = s.row(id), slot = SLOT_COLUMNS.findIndex(c => v[c] === 1);
    if (slot >= 0) out.set(id, {slot, covers: SLOT_COLUMNS.reduce((n, c, i) => v[c] === -1 ? n | 1 << i : n, 0)});
  }
  return out;
}

/** Whether a character can wear a piece, from its `wearers`: 1 it has a model for men, 2 for women (3 both), 4 a hat the
 *  game doesn't show on a Hrothgar, 8 one it doesn't show on a Viera, 16 made for women but not for a Lalafell; or the one race code
 *  (501 up) it has a model for, as the races' starting clothes. A woman can wear
 *  what is made for a Hyur woman or man, reshaped to her (a Lalafell what is made for a Hyur man, or for Lalafell), a man only
 *  what is made for a man. (The game also keeps some for one race or gender, Item column 42:
 *  not asked for here, a glamour plugin puts them on all the same, and Moon's own drawers are a lord's.) */
export const canWear = (wearers, customize) => wearers > 500 ? wearers === raceCode(customize) : !!(wearers & (customize[1] ? 2 : 1)) && !(wearers & ({3: 16, 7: 4, 8: 8}[customize[0]] ?? 0));

/** Every piece the five slots can wear, newest first: [item id, name, icon, slot (0-4: see SLOTS), dyes it takes (0-2),
 *  wearers (see canWear), covers (bits of the slots that stay empty under it), look, set]. Pieces with the same
 *  look number are drawn the same on the same people (the game has many looks several times over); `set`: the model set's
 *  number, the same for pieces made to go together. */
export async function gearList(repo) {
  const item = await sheet(repo, 'Item'), slots = await slotCategories(repo), out = [], looks = new Map(), made = new Map();
  const wearers = async (set, e, slot) => {
    const has = c => repo.exists(`chara/equipment/${e}/model/c${c}${e}_${slot}.mdl`);
    const who = await has('0101') ? 3 : await has('0201') ? 2 : 0;
    if (!who) { for (let code = 501; code < 1900; code += 100) if (await has(pad4(code))) return code; return 0; }
    const flags = slot === 'met' ? await setFlags(repo, set) ?? NO_FLAGS : ~0n;
    return who | (flags >> 56n & 1n ? 0 : 4) | (flags >> 57n & 1n ? 0 : 8) | (who === 2 && !await has('1201') ? 16 : 0);
  };
  for (const id of item.rows.keys()) {
    const slot = slots.get(item.cell(id, ITEM_SLOT)), model = item.cell(id, ITEM_MODEL);
    if (!slot || !model) continue;
    const name = item.cell(id, ITEM_NAME).trim();
    if (!name) continue;
    const dyes = item.cell(id, ITEM_DYES), set = Number(BigInt(model) & 0xFFFFn), e = `e${pad4(set)}`, part = SLOTS[slot.slot];
    if (!made.has(e + part)) made.set(e + part, await wearers(set, e, part));
    const who = made.get(e + part);
    if (!who) continue;
    const look = `${slot.slot}|${BigInt(model) & 0xFFFFFFFFn}|${dyes}|${who}|${slot.covers}`;
    if (!looks.has(look)) looks.set(look, looks.size);
    out.push([id, name, item.cell(id, ITEM_ICON), slot.slot, dyes, who, slot.covers, looks.get(look), set]);
  }
  return out.reverse();
}

/** A list of worn pieces ([item id, first dye, second dye] each) as it's kept and sent: nothing in it but what
 *  belongs there (it may come from a friend's page or the browser's storage), and the same pieces always written the same. */
export function cleanGear(list) {
  const whole = (n, below) => Number.isInteger(n) && n >= 0 && n < below;
  return (Array.isArray(list) ? list : []).slice(0, 10).flatMap(p => {
    if (!Array.isArray(p) || !whole(p[0], 1e6)) return [];
    const out = [p[0], ...p.slice(1, 3).map(d => whole(d, 256) ? d : 0)];
    while (out.length > 1 && !out.at(-1)) out.pop();
    return [out];
  });
}

/** The slots that stay empty under the pieces worn ({slot: 0-4, covers}): slot -> the piece over it. The body's piece counts
 *  first, then the legs': one that is covered itself covers nothing. */
export function coveredSlots(pieces) {
  const out = new Map();
  for (const s of [1, 3, 2, 4, 0]) {
    const p = pieces.find(p => p.slot === s);
    if (p && !out.has(s)) for (let i = 0; i < SLOTS.length; i++) if (p.covers >> i & 1) out.set(i, p);
  }
  return out;
}

/** The pieces worn, by slot (met, top, ...), from [item id, dye, dye] lists: {set, variant, dyes, name}
 *  (ModelMain: the set in bits 0-15, the variant in 16-31), without those another piece covers. `fits(piece, slot)` (async)
 *  says whether there is a model of the piece for the character: without one it's left out. */
export async function gearPieces(repo, list, warnings, fits = async () => true) {
  const worn = new Map();
  if (!list.length) return worn;
  const item = await sheet(repo, 'Item'), slots = await slotCategories(repo);
  for (const [id, ...dyes] of list) {
    if (!item.has(id)) { warnings.push(`no item ${id}`); continue; }
    const at = slots.get(item.cell(id, ITEM_SLOT)), model = BigInt(item.cell(id, ITEM_MODEL)), name = item.cell(id, ITEM_NAME);
    if (!at || !model) { warnings.push(`${name || id}: not gear for the body`); continue; }
    const piece = {...at, set: Number(model & 0xFFFFn), variant: Number(model >> 16n & 0xFFFFn), dyes, name};
    if (!await fits(piece, SLOTS[at.slot])) { warnings.push(`${name}: no model for this character`); continue; }
    worn.set(SLOTS[at.slot], piece);
  }
  for (const s of coveredSlots([...worn.values()]).keys()) worn.delete(SLOTS[s]);
  return worn;
}

// What worn pieces hide of each other and of the body, as the game has it (the functions at 0x448000-0x449F73 of
// ffxiv_dx11.exe, one per model). Models carry attributes (atr_…, on the parts that can go: a shirt's forearms, a
// hairstyle's top) and shape keys (shp_…, the same part pressed flat to fit under something); which are switched is
// decided by flags per model set:
//
// chara/xls/equipmentParameter/equipmentParameter.eqp: a u64 per set, in blocks of 160 sets. The first u64 is no set's
// but a mask of the blocks the file has (bit 0: sets 0-159), which follow each other. Set 0 (nothing worn) reads as 1.
// Bits 0-15 belong to the body's piece, 16-23 the legs', 24-31 the hands', 32-39 the feet's, 40-63 the head's: bit n is
// on(n) below.
const EQP = 'chara/xls/equipmentParameter/equipmentParameter.eqp', EQP_BLOCK = 160;
const NO_FLAGS = 0x003FE00070603F00n;  // what the game starts from, and keeps for a set the file doesn't have
const eqpFiles = new WeakMap();

/** A set's flags, or null if the file has none. */
async function setFlags(repo, set) {
  if (!eqpFiles.has(repo)) {
    const file = repo.read(EQP).then(d => {
      const v = new DataView(d.buffer, d.byteOffset, d.byteLength), at = new Map();
      for (let block = 0, mask = v.getBigUint64(0, true); block < 64; block++) if (mask >> BigInt(block) & 1n) at.set(block, at.size * EQP_BLOCK);
      return {v, at};
    });
    eqpFiles.set(repo, file); file.catch(() => eqpFiles.delete(repo));  // (asked again next time)
  }
  const {v, at} = await eqpFiles.get(repo), id = set || 1, first = at.get(Math.floor(id / EQP_BLOCK));
  return first === undefined ? null : v.getBigUint64((first + id % EQP_BLOCK) * 8, true);
}

/** The flags that count for the pieces worn together ({met, top, glv, dwn, sho}: set numbers, 0 for nothing): each
 *  slot's bits from the piece in it, or from the body's piece if that takes the slot's place (a robe's own gloves, a
 *  hood), or from the legs' if they take the feet's. */
async function wornFlags(repo, sets) {
  const part = (flags, i) => flags >> BigInt(i * 8) & 0xFFn, of = slot => setFlags(repo, sets[slot] ?? 0);
  const body = await of('top'), from = async (whole, bit, slot) => whole !== null && !(whole >> bit & 1n) ? whole : of(slot);
  const head = await from(body, 10n, 'met'), hands = await from(body, 9n, 'glv'), legs = await from(body, 8n, 'dwn'), feet = await from(legs, 21n, 'sho');
  const out = [body, body, legs, hands, feet, head, head, head].map((flags, i) => part(flags ?? NO_FLAGS, i));
  // How a sleeve and a trouser leg lie against longer gloves and boots has bits of its own, which then take the place of
  // the usual ones.
  const glove = out[3] >> 1n & 3n, boot = out[4] >> 1n & 3n;
  if (glove >= 2n) out[0] = out[0] & ~0x18n | (out[0] >> (glove + 3n) & 1n) << 4n;
  if (boot >= 2n) out[2] = out[2] & ~0x0Cn | (boot === 2n ? (out[2] >> 4n & 1n) << 3n : 0n);
  return out.reduce((all, x, i) => all | x << BigInt(i * 8), 0n);
}

// The race by the first two digits of its models' number: c0101 and c0201 a Hyur man and woman, c0301 and c0401
// Highlanders, …
const PEOPLE = ['hyur', 'hyur', 'elezen', 'miqote', 'roegadyn', 'lalafell', 'aura', 'hrothgar', 'viera'];

/** What shows of each model of a character of `race` (801, …) with these sets on (see wornFlags): for the five slots and
 *  `hair`, `face`, `tail` and `ears` (a Viera's) {hidden, off: attributes whose parts go, shapes: shape keys switched on}.
 *  `own`: slot -> whether the model in it was made for this race, not reshaped from another's. Where two that meet
 *  differ a gap opens, which the game covers with a strip of skin: `strips` lists those shown (atr_cn_…). */
export async function wornParts(repo, sets, race, own = {}) {
  const flags = await wornFlags(repo, sets), on = bit => !!(flags >> BigInt(bit) & 1n), two = bit => Number(flags >> BigInt(bit) & 3n);
  const who = PEOPLE[Math.floor((Math.floor(race / 100) - 1) / 2)];
  const out = Object.fromEntries([...SLOTS, 'hair', 'face', 'tail', 'ears'].map(k => [k, {hidden: false, off: [], shapes: []}]));
  // The kind of hat (how much of the head it covers): Hrothgar and Viera have hats reshaped for their heads by it, and a
  // hooded body's piece that stands in for the hat.
  out.met.hat = Number(flags >> 41n & 7n); if (on(0) && !on(10)) out.top.hat = out.met.hat;
  const {met, top, glv, dwn, sho, hair, face, tail, ears} = out, body = on(0), legs = on(16), hands = on(24), feet = on(32);
  // A sleeve or trouser leg under a glove or boot of length 1 (short) to 3 (long) goes as far as that reaches.
  const tuck = (piece, length, cut, flat) => { if (length) { piece.off.push(...cut.slice(0, length - 1)); piece.shapes.push(flat[length - 1]); } };
  const sleeveOver = two(3) > +on(27), trousersOver = two(18) > +on(35);

  // Clothes with a hole for a tail, or without.
  for (const piece of [top, dwn]) piece.off.push(['miqote', 'aura', 'hrothgar'].includes(who) ? 'atr_tlh' : 'atr_tls');

  // The hat, and the hair, ears and horns under it. A hood of the body's piece counts as one.
  const hatFits = who === 'hrothgar' ? on(56) : who === 'viera' ? on(57) : true;
  met.hidden = !hatFits || body && !on(10);
  if (body && on(7)) met.off.push('atr_inr');  // a collar over the hat's neck piece
  if (on(40) && hatFits) {
    const hides = Number(flags >> 41n & 7n), furry = who === 'hrothgar' || who === 'viera';
    if (hides === 1 || hides === 6 || hides === 5 && !furry) { hair.off.push('atr_kam'); hair.shapes.push('shp_hib'); }  // the top of the hair
    if (hides === 6) hair.off.push('atr_bak');                                            // and its back
    if (hides === 2 || hides === 4) {
      if (who === 'miqote') hair.off.push('atr_kam', 'atr_sta'); else hair.hidden = true;  // (a Miqo'te's ears are in the hair)
    }
    if (hides === 3) { hair.hidden = true; if (who === 'aura') face.off.push('atr_kao'); else face.hidden = true; }
    if (hides === 4) face.off.push('atr_hig');                                            // the beard
    const ear = {hyur: !on(50) && 'atr_mim', roegadyn: !on(50) && 'atr_mim', elezen: !on(50) && 'atr_mim', lalafell: !on(50) && 'atr_mim',
                 miqote: !on(51) && 'atr_top', aura: !on(52) && 'atr_hrn', hrothgar: (hides ? hides !== 5 : !on(51)) && 'atr_top'}[who];
    if (ear) for (const model of [hair, face]) model.off.push(ear);
    ears.hidden = !on(59) && !on(53);
    if (on(44) && !on(7)) { top.off.push('atr_nek'); top.shapes.push('shp_nek'); }  // the collar under a helmet
  }

  // Sleeves and gloves: the one on top stays whole.
  if (hands && !sleeveOver) tuck(top, two(25), ['atr_hij', 'atr_ude'], ['shp_hij', 'shp_ude', 'shp_kat']);
  if (body) {
    if (sleeveOver) { glv.off.push('atr_arm'); glv.shapes.push('shp_arm'); }
    glv.hidden = !on(9);
  }
  // Trousers (and a long robe) and boots, the same.
  if (feet && !trousersOver) for (const piece of [top, dwn]) tuck(piece, two(33), ['atr_sne', 'atr_hiz'], ['shp_sne', 'shp_hiz', 'shp_mom']);
  const longCoat = body && two(1) === 2;  // one that reaches down the legs but leaves the waist
  if (body) {
    if (two(1)) { dwn.off.push('atr_kod'); dwn.shapes.push('shp_kos'); }  // the waist under a shirt
    dwn.hidden = !on(8);
  }
  if (longCoat) { dwn.off.push('atr_lpd'); dwn.shapes.push('shp_sho'); }
  let pads = !longCoat;  // the boots' knee pads
  if (legs) {
    pads &&= !on(17);
    if (trousersOver) { sho.off.push('atr_leg'); sho.shapes.push('shp_leg'); }
    sho.hidden = !on(21);
  }
  if (!pads) sho.shapes.push('shp_sho');
  if (!pads || legs && trousersOver) sho.off.push('atr_lpd');

  tail.hidden = body && !on(13) || legs && !on(22);

  // The strips of skin. A piece that takes another's place counts for that one too.
  const made = {top: !!own.top, glv: !!own.glv, dwn: !!own.dwn, sho: !!own.sho};
  if (!on(9)) made.glv = made.top;
  if (!on(8)) made.dwn = made.top;
  if (!on(21)) made.sho = made.dwn;
  const under = (length, over, takes) => length >= 2 && !over || takes;  // a long glove or boot, or a sleeve or trouser leg, covers the place
  out.strips = [
    !made.top && !(on(40) && on(44) && !on(7)) && 'atr_cn_neck',
    made.top !== made.dwn && 'atr_cn_waist',
    made.top !== made.glv && !under(hands ? two(25) : 0, sleeveOver, body && (sleeveOver || !on(9))) && 'atr_cn_wrist',
    made.dwn !== made.sho && !under(feet ? two(33) : 0, trousersOver, legs && (trousersOver || !on(21))) && 'atr_cn_ankle',
  ].filter(Boolean);
  return out;
}
