'use strict';
const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const dice = require('./lib/dice');
const rules = require('./lib/rules');
const llm = require('./lib/llm');
const aikp = require('./lib/aikp');
const { sanitizeChar, publicChar, findTarget, num, str } = require('./lib/char');

// ---------- 配置 ----------
const ROOT = __dirname;
let fileCfg = {};
try { fileCfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8')); } catch { /* 可选 */ }

const PORT = Number(process.env.PORT || fileCfg.port || 3000);
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const KP_KEY = String(process.env.KP_KEY || fileCfg.kpKey || crypto.randomBytes(4).toString('hex'));
fs.mkdirSync(DATA_DIR, { recursive: true });

// ---------- 状态与持久化 ----------
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const LLM_FILE = path.join(DATA_DIR, 'llm.json');

let state = { players: {}, log: [], mode: 'human', scenario: '', seq: 0 };
try {
  state = { ...state, ...JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) };
} catch { /* 第一次启动 */ }

let llmCfg = {
  type: process.env.LLM_TYPE || 'openai',
  baseUrl: process.env.LLM_BASE_URL || '',
  model: process.env.LLM_MODEL || '',
  apiKey: process.env.LLM_API_KEY || '',
};
try { llmCfg = { ...llmCfg, ...JSON.parse(fs.readFileSync(LLM_FILE, 'utf8')) }; } catch { /* 可选 */ }

let saveTimer = null;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.writeFileSync(STATE_FILE, JSON.stringify(state));
    } catch (e) { console.error('保存失败：', e.message); }
  }, 400);
}
function saveLLM() {
  try { fs.writeFileSync(LLM_FILE, JSON.stringify(llmCfg), { mode: 0o600 }); } catch (e) { console.error(e.message); }
}

// ---------- 连接 ----------
const clients = new Set();
const send = (ws, msg) => { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); };
const isOnline = (pid) => [...clients].some((w) => w.joined && w.pid === pid);
const displayName = (p) => (p.char && p.char.name) || p.name;

function llmPublic() {
  return { type: llmCfg.type, baseUrl: llmCfg.baseUrl, model: llmCfg.model, hasKey: !!llmCfg.apiKey };
}

function snapshotFor(ws) {
  const players = Object.values(state.players).map((p) => ({
    id: p.id,
    name: p.name,
    online: isOnline(p.id),
    char: ws.isKP || ws.pid === p.id ? p.char : publicChar(p.char),
  }));
  const snap = { t: 'state', me: { pid: ws.pid || null, isKP: !!ws.isKP }, players, mode: state.mode, busy: llmBusy };
  if (ws.isKP) {
    snap.scenario = state.scenario;
    snap.llm = llmPublic();
  }
  return snap;
}
function broadcastState() {
  for (const ws of clients) if (ws.joined) send(ws, snapshotFor(ws));
}
function touch() { scheduleSave(); broadcastState(); }

function visible(e, ws) {
  if (e.secret) return !!ws.isKP;
  if (e.to) return !!ws.isKP || ws.pid === e.to;
  return true;
}
function addLog(entry) {
  entry.id = ++state.seq;
  entry.ts = Date.now();
  state.log.push(entry);
  if (state.log.length > 600) state.log.splice(0, state.log.length - 600);
  for (const ws of clients) if (ws.joined && visible(entry, ws)) send(ws, { t: 'log', entry });
  scheduleSave();
  return entry;
}
const sys = (text) => addLog({ kind: 'system', text });

// ---------- 游戏逻辑 ----------
function findPlayerByName(name) {
  const n = String(name || '').trim();
  const all = Object.values(state.players);
  return all.find((p) => p.char && p.char.name === n) || all.find((p) => p.name === n)
    || all.find((p) => p.char && n && p.char.name.includes(n));
}

function doCheck(p, skill, bonus = 0, secret = false, via = 'player') {
  if (!p.char) throw new Error(`${p.name} 还没有角色卡`);
  const t = findTarget(p.char, skill);
  if (!t) throw new Error(`${displayName(p)} 的角色卡上找不到「${skill}」`);
  const r = dice.skillCheck(t.value, bonus);
  return addLog({
    kind: 'roll', pid: p.id, who: displayName(p), skill: t.name, target: t.value,
    value: r.value, level: r.level, bonus, candidates: r.candidates, secret: !!secret, via,
  });
}

function doSan(p, lossStr, via = 'player') {
  if (!p.char) throw new Error(`${p.name} 还没有角色卡`);
  const c = p.char;
  const r = dice.sanCheck(c.san.cur, lossStr);
  const before = c.san.cur;
  c.san.cur = Math.max(0, before - r.loss);
  const e = addLog({
    kind: 'san', pid: p.id, who: displayName(p), target: before, value: r.value, level: r.level,
    ok: r.ok, loss: r.loss, lossExpr: r.lossExpr, after: c.san.cur, bonus: 0, via,
  });
  if (r.loss >= 5) sys(`${displayName(p)} 单次损失 ${r.loss} 点理智（≥5）：KP 可要求一次智力检定，判定是否陷入临时疯狂。`);
  if (c.san.cur === 0) sys(`${displayName(p)} 的理智归零，陷入永久疯狂。`);
  touch();
  return e;
}

const FIELD_LABEL = { hp: '生命', mp: '魔法', san: '理智', luck: '幸运' };
function adjust(p, field, { value, delta }, reason = '') {
  const c = p.char;
  if (!c || !FIELD_LABEL[field]) throw new Error('无法调整该数值');
  const obj = c[field];
  const max = field === 'hp' || field === 'mp' ? obj.max : 99;
  const before = obj.cur;
  const target = value !== undefined ? Number(value) : before + Number(delta || 0);
  obj.cur = num(target, 0, max, before);
  if (obj.cur !== before) {
    sys(`${displayName(p)} ${FIELD_LABEL[field]} ${before} → ${obj.cur}${reason ? '（' + reason + '）' : ''}`);
    if (field === 'hp' && obj.cur === 0) sys(`${displayName(p)} 生命值归零，倒下了。`);
  }
  touch();
}

// ---------- AI-KP ----------
let llmBusy = false;
let llmPending = false;
let llmTimer = null;

function scheduleLLM(delay = 2500) {
  if (state.mode !== 'llm') return;
  clearTimeout(llmTimer);
  llmTimer = setTimeout(runLLM, delay);
}

function llmReady() {
  if (!llmCfg.model) throw new Error('AI-KP 还没配置：请在 KP 面板里填写接口和模型');
}

function execActions(actions) {
  let needsFollowUp = false;
  for (const a of actions.slice(0, 3)) {
    try {
      const p = findPlayerByName(a.args[0]);
      if (!p || !p.char) throw new Error(`找不到调查员「${a.args[0]}」`);
      if (a.kind === 'CHECK') {
        const b = Number(a.args[2]);
        const secret = a.args.slice(2).some((x) => /^secret$/i.test(x));
        doCheck(p, a.args[1], Number.isFinite(b) ? Math.max(-2, Math.min(2, b)) : 0, secret, 'llm');
        needsFollowUp = true;
      } else if (a.kind === 'SAN') {
        doSan(p, a.args[1], 'llm');
        needsFollowUp = true;
      } else if (a.kind === 'HP') {
        adjust(p, 'hp', { delta: Number(a.args[1]) }, 'KP');
      }
    } catch (e) {
      sys('AI-KP 的请求无法执行：' + e.message);
      needsFollowUp = true; // 让它看到报错后修正
    }
  }
  return needsFollowUp;
}

async function runLLM() {
  if (llmBusy) { llmPending = true; return; }
  llmBusy = true;
  broadcastState();
  try {
    llmReady();
    let note = '';
    for (let i = 0; i < 3; i++) {
      const text = await llm.chat(llmCfg, aikp.buildSystem(state), aikp.buildUser(state, note));
      const { clean, actions } = aikp.parseActions(text);
      if (clean) addLog({ kind: 'narration', who: 'KP', text: clean, via: 'llm' });
      if (!actions.length) break;
      const follow = execActions(actions);
      if (!follow || i === 2) break;
      note = '（上面的检定/数值已经结算，请根据结果继续叙述；不要重复发起同一个检定。）';
    }
  } catch (e) {
    sys('AI-KP 出错：' + e.message);
  } finally {
    llmBusy = false;
    broadcastState();
    if (llmPending) { llmPending = false; scheduleLLM(500); }
  }
}

async function draftLLM(ws) {
  llmReady();
  const text = await llm.chat(
    llmCfg,
    aikp.buildSystem(state),
    aikp.buildUser(state, '（这是给真人KP的草稿，只会显示给KP本人。直接给出叙述，不要使用标签；如果需要检定，在末尾用「〔建议检定：角色名 技能〕」注明。）'),
  );
  send(ws, { t: 'draft', text: text.replace(/\[\[[^\]]*\]\]/g, '').trim() });
}

// ---------- 消息处理 ----------
function uniqueName(raw) {
  const base = str(raw, 16).trim() || '玩家';
  const taken = new Set(Object.values(state.players).map((p) => p.name));
  if (!taken.has(base)) return base;
  let i = 2;
  while (taken.has(base + i)) i++;
  return base + i;
}

function onHello(ws, msg) {
  if (msg.kpKey && String(msg.kpKey) === KP_KEY) ws.isKP = true;
  let p = msg.token && Object.values(state.players).find((x) => x.token === msg.token);
  if (!p && msg.name && !ws.isKP) {
    const id = crypto.randomBytes(4).toString('hex');
    p = { id, name: uniqueName(msg.name), token: crypto.randomBytes(12).toString('hex'), char: null };
    state.players[id] = p;
    sys(`${p.name} 加入了房间`);
  }
  if (p) ws.pid = p.id;
  if (!ws.pid && !ws.isKP) return send(ws, { t: 'need', what: 'name' });
  ws.joined = true;
  send(ws, { t: 'welcome', pid: ws.pid || null, token: p ? p.token : null, isKP: !!ws.isKP });
  send(ws, { t: 'logs', entries: state.log.filter((e) => visible(e, ws)) });
  scheduleSave();
  broadcastState();
}

function handle(ws, msg) {
  if (msg.t === 'hello') return onHello(ws, msg);
  if (!ws.joined) return;
  const me = state.players[ws.pid];
  const needKP = () => { if (!ws.isKP) throw new Error('只有 KP 可以这样做'); };
  const target = (pid) => {
    const id = ws.isKP && pid ? pid : ws.pid;
    if (id !== ws.pid) needKP();
    const p = state.players[id];
    if (!p) throw new Error('找不到该玩家');
    return p;
  };

  switch (msg.t) {
    case 'chat': {
      if (!me) return;
      let text = str(msg.text, 1000).trim();
      if (!text) return;
      const ooc = text.startsWith('//');
      if (ooc) text = text.slice(2).trim();
      if (!text) return;
      addLog({ kind: 'chat', pid: me.id, who: displayName(me), text, ooc });
      if (!ooc) scheduleLLM();
      break;
    }
    case 'roll': {
      if (!me && ws.isKP && msg.kind === 'expr') {
        const r = dice.rollExpr(msg.expr);
        addLog({ kind: 'dice', who: 'KP', expr: r.expr, total: r.total, detail: r.detail });
        return;
      }
      if (!me) return;
      if (msg.kind === 'expr') {
        const r = dice.rollExpr(msg.expr);
        addLog({ kind: 'dice', pid: me.id, who: displayName(me), expr: r.expr, total: r.total, detail: r.detail });
      } else if (msg.kind === 'skill') {
        doCheck(me, msg.skill, num(msg.bonus, -2, 2, 0), false, 'player');
        scheduleLLM();
      } else if (msg.kind === 'san') {
        doSan(me, msg.loss, 'player');
        scheduleLLM();
      }
      break;
    }
    case 'saveChar': {
      const p = target(msg.pid);
      const had = !!p.char;
      p.char = sanitizeChar(msg.char);
      if (!p.char.name) p.char.name = p.name;
      sys(had ? `${p.char.name} 更新了角色卡` : `${p.char.name}（${p.char.occupation || '调查员'}）加入了调查`);
      touch();
      break;
    }
    case 'adjust': {
      const p = target(msg.pid);
      adjust(p, msg.field, { value: msg.value, delta: msg.delta }, ws.isKP ? 'KP' : '');
      break;
    }
    case 'skill': {
      const p = target(msg.pid);
      if (!p.char) throw new Error('还没有角色卡');
      const name = str(msg.name, 30).trim();
      if (!name) return;
      if (!(name in p.char.skills) && Object.keys(p.char.skills).length >= 90) throw new Error('技能数量太多了');
      p.char.skills[name] = num(msg.value, 0, 99, 0);
      touch();
      break;
    }
    case 'skillDel': {
      const p = target(msg.pid);
      if (p.char) delete p.char.skills[str(msg.name, 30)];
      touch();
      break;
    }
    case 'notes': {
      const p = target(msg.pid);
      if (!p.char) return;
      if (msg.notes !== undefined) p.char.notes = str(msg.notes, 2000);
      if (msg.inventory !== undefined) p.char.inventory = str(msg.inventory, 2000);
      touch();
      break;
    }

    // ----- KP 专用 -----
    case 'kpSay': {
      needKP();
      const text = str(msg.text, 3000).trim();
      if (!text) return;
      const to = msg.to && state.players[msg.to] ? msg.to : undefined;
      if (msg.as === 'npc') {
        addLog({ kind: 'npc', who: str(msg.npc, 20).trim() || 'NPC', text, to });
      } else {
        addLog({ kind: 'narration', who: 'KP', text, to, whisper: !!to });
      }
      break;
    }
    case 'kpRoll': {
      needKP();
      const p = state.players[msg.pid];
      if (!p) throw new Error('找不到该玩家');
      doCheck(p, msg.skill, num(msg.bonus, -2, 2, 0), !!msg.secret, 'kp');
      break;
    }
    case 'kpMode': {
      needKP();
      state.mode = msg.mode === 'llm' ? 'llm' : 'human';
      sys(state.mode === 'llm' ? 'KP 切换为 AI 主持' : 'KP 切换为真人主持');
      touch();
      break;
    }
    case 'kpScenario': {
      needKP();
      state.scenario = str(msg.text, 20000);
      touch();
      break;
    }
    case 'kpLoadSample': {
      needKP();
      state.scenario = fs.readFileSync(path.join(ROOT, 'scenarios', 'rainy-night-house.md'), 'utf8');
      touch();
      break;
    }
    case 'kpLLMConfig': {
      needKP();
      const c = msg.cfg || {};
      llmCfg.type = c.type === 'anthropic' ? 'anthropic' : 'openai';
      llmCfg.baseUrl = str(c.baseUrl, 300).trim();
      llmCfg.model = str(c.model, 100).trim();
      if (typeof c.apiKey === 'string' && c.apiKey.trim()) llmCfg.apiKey = c.apiKey.trim();
      if (c.clearKey) llmCfg.apiKey = '';
      saveLLM();
      send(ws, { t: 'toast', text: 'AI 接口配置已保存' });
      broadcastState();
      break;
    }
    case 'kpLLMTest': {
      needKP();
      llm.chat(llmCfg, '你是测试助手。', '只回复两个字：连通', { maxTokens: 30, timeoutMs: 30000 })
        .then((t) => send(ws, { t: 'toast', text: '接口正常，模型回复：' + t.slice(0, 40) }))
        .catch((e) => send(ws, { t: 'toast', text: '接口测试失败：' + e.message, level: 'error' }));
      break;
    }
    case 'kpDraft': {
      needKP();
      draftLLM(ws).catch((e) => send(ws, { t: 'toast', text: 'AI 起草失败：' + e.message, level: 'error' }));
      break;
    }
    case 'kpNow': {
      needKP();
      runLLM();
      break;
    }
    case 'kpClearLog': {
      needKP();
      state.log = [];
      for (const w of clients) if (w.joined) send(w, { t: 'logs', entries: [] });
      scheduleSave();
      break;
    }
    case 'kpRemove': {
      needKP();
      const p = state.players[msg.pid];
      if (!p) return;
      delete state.players[msg.pid];
      for (const w of clients) if (w.pid === msg.pid) { send(w, { t: 'kicked' }); w.pid = null; w.joined = false; }
      sys(`${p.name} 离开了房间`);
      touch();
      break;
    }
    default:
      break;
  }
}

// ---------- HTTP / WebSocket ----------
const app = express();
app.use(express.static(path.join(ROOT, 'public')));
app.get('/api/rules', (_req, res) => res.json({
  stats: rules.STATS,
  skills: rules.SKILLS,
  occupations: rules.OCCUPATIONS,
  quick: rules.QUICK,
  common: rules.COMMON_INTEREST,
}));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, maxPayload: 256 * 1024 });

wss.on('connection', (ws) => {
  ws.alive = true;
  clients.add(ws);
  ws.on('pong', () => { ws.alive = true; });
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    try {
      handle(ws, msg);
    } catch (e) {
      send(ws, { t: 'toast', text: e.message, level: 'error' });
    }
  });
  ws.on('close', () => {
    clients.delete(ws);
    broadcastState();
  });
});

setInterval(() => {
  for (const ws of clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    ws.ping();
  }
}, 30000).unref();

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) if (i.family === 'IPv4' && !i.internal) out.push(i.address);
  }
  return out;
}

if (require.main === module) {
  server.listen(PORT, '0.0.0.0', () => {
    const ips = lanAddresses();
    console.log('\n=== CoC 局域网跑团 已启动 ===');
    console.log('把下面的地址发给朋友（需在同一个 Wi-Fi / 局域网）：');
    for (const ip of ips.length ? ips : ['localhost']) console.log(`  玩家入口：http://${ip}:${PORT}`);
    console.log('\nKP 专用入口（不要发给玩家）：');
    for (const ip of ips.length ? ips : ['localhost']) console.log(`  http://${ip}:${PORT}/?kp=${KP_KEY}`);
    console.log('\n数据保存在 data/ 目录。按 Ctrl+C 停止。\n');
  });
}

module.exports = { server, KP_KEY };
