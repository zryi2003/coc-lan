'use strict';
// 骰子与 CoC 7 版检定。使用 crypto.randomInt，服务端权威。
const crypto = require('crypto');

const rnd = (n) => crypto.randomInt(n); // 0..n-1
const d = (sides) => rnd(sides) + 1;

const LEVEL_LABEL = {
  critical: '大成功',
  extreme: '极难成功',
  hard: '困难成功',
  success: '成功',
  fail: '失败',
  fumble: '大失败',
};
const SUCCESS_LEVELS = ['critical', 'extreme', 'hard', 'success'];

/** 通用骰子表达式：1d6+1、2d4、3d6-2、5 */
function rollExpr(expr, { max = false } = {}) {
  const s = String(expr).replace(/\s+/g, '').toLowerCase();
  if (!/^[+-]?(\d+d\d+|\d+)([+-](\d+d\d+|\d+))*$/.test(s)) {
    throw new Error('骰子表达式无法解析：' + expr);
  }
  const parts = s.match(/[+-]?(\d+d\d+|\d+)/g);
  let total = 0;
  const detail = [];
  for (const p of parts) {
    const sign = p[0] === '-' ? -1 : 1;
    const body = p.replace(/^[+-]/, '');
    const prefix = sign < 0 ? '-' : detail.length ? '+' : '';
    if (body.includes('d')) {
      const [n, m] = body.split('d').map(Number);
      if (n < 1 || n > 50 || m < 2 || m > 1000) throw new Error('骰子数量或面数超出范围：' + body);
      const rolls = Array.from({ length: n }, () => (max ? m : d(m)));
      total += sign * rolls.reduce((a, b) => a + b, 0);
      detail.push(`${prefix}${n}d${m}[${rolls.join(',')}]`);
    } else {
      total += sign * Number(body);
      detail.push(`${prefix}${body}`);
    }
  }
  return { expr: s, total, detail: detail.join('') };
}

/**
 * d100，带奖励/惩罚骰。bonus>0 奖励骰数量，bonus<0 惩罚骰数量（最多2个）。
 * 个位骰只有一个；十位骰多掷几个，奖励取最小、惩罚取最大。
 */
function d100(bonus = 0) {
  const units = rnd(10);
  const extra = Math.min(Math.abs(bonus), 2);
  const tens = [rnd(10)];
  for (let i = 0; i < extra; i++) tens.push(rnd(10));
  const candidates = tens.map((t) => {
    const v = t * 10 + units;
    return v === 0 ? 100 : v;
  });
  let value = candidates[0];
  if (bonus > 0) value = Math.min(...candidates);
  else if (bonus < 0) value = Math.max(...candidates);
  return { value, candidates };
}

/** 技能检定，返回等级 */
function skillCheck(target, bonus = 0) {
  const r = d100(bonus);
  const v = r.value;
  const fumble = target < 50 ? v >= 96 : v === 100;
  let level;
  if (fumble) level = 'fumble';
  else if (v === 1) level = 'critical';
  else if (v <= Math.floor(target / 5)) level = 'extreme';
  else if (v <= Math.floor(target / 2)) level = 'hard';
  else if (v <= target) level = 'success';
  else level = 'fail';
  return { value: v, candidates: r.candidates, target, level, bonus };
}

/** 理智检定：loss 形如 "0/1d6"（成功损失/失败损失），大失败取失败损失的最大值 */
function sanCheck(current, lossStr) {
  const [a, b] = String(lossStr).split('/');
  if (b === undefined || !a.trim() || !b.trim()) {
    throw new Error('理智损失格式应为「成功损失/失败损失」，例如 0/1d6');
  }
  const chk = skillCheck(current, 0);
  const ok = SUCCESS_LEVELS.includes(chk.level);
  const expr = (ok ? a : b).trim();
  const lossRoll = rollExpr(expr, { max: chk.level === 'fumble' });
  return { ...chk, ok, loss: Math.max(0, lossRoll.total), lossExpr: expr, lossDetail: lossRoll.detail };
}

module.exports = { rollExpr, d100, skillCheck, sanCheck, LEVEL_LABEL, SUCCESS_LEVELS };
