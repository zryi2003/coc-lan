'use strict';
// 角色卡的校验/清洗，以及检定目标查找。

const STAT_KEYS = ['str', 'con', 'siz', 'dex', 'app', 'int', 'pow', 'edu'];
const STAT_NAMES = {
  str: '力量', con: '体质', siz: '体型', dex: '敏捷',
  app: '外貌', int: '智力', pow: '意志', edu: '教育',
};
const STAT_BY_LABEL = {};
for (const k of STAT_KEYS) {
  STAT_BY_LABEL[STAT_NAMES[k]] = k;
  STAT_BY_LABEL[k.toUpperCase()] = k;
}

const num = (v, min, max, def = 0) => {
  v = Number(v);
  if (!Number.isFinite(v)) return def;
  return Math.max(min, Math.min(max, Math.round(v)));
};
const str = (v, n = 200) => String(v ?? '').slice(0, n);

function sanitizeChar(c) {
  c = c && typeof c === 'object' ? c : {};
  const stats = {};
  for (const k of STAT_KEYS) stats[k] = num(c.stats?.[k], 1, 999, 50);

  const skills = {};
  let count = 0;
  for (const [k, v] of Object.entries(c.skills || {})) {
    if (count >= 90) break;
    const name = str(k, 30).trim();
    if (!name) continue;
    skills[name] = num(v, 0, 99, 0);
    count++;
  }

  const hpMax = num(c.hp?.max, 1, 99, Math.max(1, Math.floor((stats.con + stats.siz) / 10)));
  const mpMax = num(c.mp?.max, 0, 99, Math.floor(stats.pow / 5));
  const bs = c.backstory || {};
  return {
    name: str(c.name, 20).trim(),
    occupation: str(c.occupation, 20),
    age: num(c.age, 10, 120, 28),
    stats,
    skills,
    hp: { cur: num(c.hp?.cur, 0, hpMax, hpMax), max: hpMax },
    mp: { cur: num(c.mp?.cur, 0, mpMax, mpMax), max: mpMax },
    san: { cur: num(c.san?.cur, 0, 99, stats.pow), start: num(c.san?.start, 0, 99, stats.pow) },
    luck: { cur: num(c.luck?.cur, 0, 99, 50), start: num(c.luck?.start, 0, 99, 50) },
    build: num(c.build, -2, 10, 0),
    db: str(c.db, 10) || '0',
    mov: num(c.mov, 1, 20, 8),
    backstory: {
      story: str(bs.story, 500),
      appearance: str(bs.appearance, 300),
      beliefs: str(bs.beliefs, 300),
      people: str(bs.people, 300),
      places: str(bs.places, 300),
      treasures: str(bs.treasures, 300),
      traits: str(bs.traits, 300),
    },
    notes: str(c.notes, 2000),
    inventory: str(c.inventory, 2000),
  };
}

/** 其他玩家只能看到的公开信息 */
function publicChar(c) {
  if (!c) return null;
  return {
    name: c.name,
    occupation: c.occupation,
    age: c.age,
    hp: { cur: c.hp.cur, max: c.hp.max },
  };
}

/** 按名字找检定目标：技能 > 属性 > 幸运/理智，最后做模糊匹配 */
function findTarget(char, rawName) {
  if (!char) return null;
  const name = String(rawName || '').trim();
  if (!name) return null;
  if (name in char.skills) return { name, value: char.skills[name] };
  const sk = STAT_BY_LABEL[name] || STAT_BY_LABEL[name.toUpperCase()];
  if (sk) return { name: STAT_NAMES[sk], value: char.stats[sk] };
  if (name === '幸运' || name.toUpperCase() === 'LUCK') return { name: '幸运', value: char.luck.cur };
  if (name === '理智' || name.toUpperCase() === 'SAN') return { name: '理智', value: char.san.cur };
  const keys = Object.keys(char.skills);
  const hit = keys.find((k) => k.startsWith(name)) || keys.find((k) => k.includes(name))
    || (name.length >= 2 ? keys.find((k) => name.includes(k) && k.length >= 2) : null);
  if (hit) return { name: hit, value: char.skills[hit] };
  return null;
}

module.exports = { sanitizeChar, publicChar, findTarget, STAT_KEYS, STAT_NAMES, num, str };
