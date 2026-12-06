'use strict';
// 主界面：连接、日志、角色卡、队伍、KP 面板。无外部依赖。

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LEVEL = { critical: '大成功', extreme: '极难成功', hard: '困难成功', success: '成功', fail: '失败', fumble: '大失败' };
const STAT_LABEL = { str: '力量', con: '体质', siz: '体型', dex: '敏捷', app: '外貌', int: '智力', pow: '意志', edu: '教育' };
const PRESETS = {
  openai: { type: 'openai', baseUrl: 'https://api.openai.com/v1' },
  anthropic: { type: 'anthropic', baseUrl: 'https://api.anthropic.com' },
  deepseek: { type: 'openai', baseUrl: 'https://api.deepseek.com/v1' },
  ollama: { type: 'openai', baseUrl: 'http://localhost:11434/v1' },
  lmstudio: { type: 'openai', baseUrl: 'http://localhost:1234/v1' },
};

let ws = null;
let R = null; // 规则数据
let S = null; // 服务器状态快照
let ME = { pid: null, isKP: false };
let LOG = [];
let tab = 'game';
let pendingName = null;
let kpBuilt = false;
let tabsKey = '';
const editing = {}; // pid -> 是否在编辑技能
let bonusSel = 0;
let sanLoss = '0/1d6';
let skillFilter = '';
let kpSel = null;

const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* 忽略 */ } },
  del: (k) => { try { localStorage.removeItem(k); } catch { /* 忽略 */ } },
};

// KP 入口：?kp=xxxx
{
  const k = new URLSearchParams(location.search).get('kp');
  if (k) { store.set('coc.kp', k); history.replaceState(null, '', location.pathname); }
}

// ---------- 连接 ----------
const send = (m) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); };

function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`);
  ws.onopen = () => { $('#conn').classList.remove('off'); sendHello(); };
  ws.onclose = () => { $('#conn').classList.add('off'); setTimeout(connect, 1500); };
  ws.onmessage = (ev) => onMsg(JSON.parse(ev.data));
}
function sendHello() {
  send({ t: 'hello', token: store.get('coc.token'), kpKey: store.get('coc.kp'), name: pendingName });
}

async function loadRules() {
  if (!R) R = await (await fetch('/api/rules')).json();
}

function onMsg(m) {
  switch (m.t) {
    case 'need':
      $('#join').classList.remove('hidden');
      $('#joinname').focus();
      break;
    case 'welcome':
      $('#join').classList.add('hidden');
      if (m.token) store.set('coc.token', m.token);
      ME = { pid: m.pid, isKP: m.isKP };
      loadRules();
      break;
    case 'kicked':
      store.del('coc.token');
      pendingName = null;
      $('#join').classList.remove('hidden');
      break;
    case 'state':
      S = m;
      ME = m.me;
      renderAll();
      break;
    case 'logs':
      LOG = m.entries;
      renderLog();
      break;
    case 'log':
      LOG.push(m.entry);
      if (LOG.length > 700) LOG.shift();
      appendEntry(m.entry);
      break;
    case 'draft':
      if ($('#kp-text')) { $('#kp-text').value = m.text; toast('AI 草稿已填入发言框，可以修改后发送'); }
      break;
    case 'toast':
      toast(m.text, m.level);
      break;
    default:
      break;
  }
}

let toastTimer = null;
function toast(text, level) {
  const el = $('#toast');
  el.textContent = text;
  el.className = 'toast' + (level === 'error' ? ' error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 4000);
}

// ---------- 总渲染 ----------
const myPlayer = () => S && S.players.find((p) => p.id === ME.pid);
const isWide = () => window.matchMedia('(min-width: 900px)').matches;

function renderAll() {
  $('#who').textContent = ME.isKP ? 'KP' + (myPlayer() ? '' : '') : (myPlayer() ? myPlayer().name : '');
  $('#typing').classList.toggle('hidden', !S.busy);
  setupTabs();
  renderSheet();
  renderParty();
  if (ME.isKP) { buildKP(); updateKP(); }
  const ph = ME.isKP && !ME.pid ? '以 KP 身份发言（旁白）…' : '说话或描述你的行动…（// 开头 = 场外）';
  $('#chatin').placeholder = ph;
}

function setupTabs() {
  const list = [['game', '游戏'], ['sheet', '角色卡'], ['party', '队伍']];
  if (ME.isKP) list.push(['kp', 'KP']);
  const key = list.map((x) => x[0]).join();
  if (key !== tabsKey) {
    tabsKey = key;
    $('#tabs').innerHTML = list.map(([id, n]) => `<button data-tab="${id}">${n}</button>`).join('');
  }
  applyTab();
}
function applyTab() {
  let cur = tab;
  if (isWide() && cur === 'game') cur = 'sheet';
  if (cur === 'kp' && !ME.isKP) cur = 'game';
  $$('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === (isWide() && tab === 'game' ? 'sheet' : tab)));
  $$('.panel').forEach((p) => p.classList.toggle('active', p.id === 'p-' + cur));
  if (cur === 'game' || isWide()) scrollLog(true);
}
window.addEventListener('resize', applyTab);
$('#tabs').addEventListener('click', (ev) => {
  const b = ev.target.closest('button[data-tab]');
  if (!b) return;
  tab = b.dataset.tab;
  applyTab();
});

// ---------- 日志 ----------
function levelHtml(level, value) { return `<b class="lv-${level}">${value}　${LEVEL[level]}</b>`; }

function entryEl(e) {
  const d = document.createElement('div');
  d.className = `e e-${e.kind}`;
  if (e.secret) d.classList.add('secret');
  if (e.whisper) d.classList.add('whisper');
  if (e.ooc) d.classList.add('ooc');
  if (e.pid && e.pid === ME.pid) d.classList.add('mine');
  const bonus = e.bonus > 0 ? ` · 奖励骰×${e.bonus}` : e.bonus < 0 ? ` · 惩罚骰×${-e.bonus}` : '';
  switch (e.kind) {
    case 'chat':
      d.innerHTML = `<span class="who">${esc(e.who)}</span>${e.ooc ? '（场外）' : ''}${esc(e.text)}`;
      break;
    case 'narration':
      d.innerHTML = `<div class="tag">${e.whisper ? 'KP 密语（只有你看得到）' : 'KP'}${e.via === 'llm' ? ' · AI' : ''}</div>${esc(e.text)}`;
      break;
    case 'npc':
      d.innerHTML = `<div class="tag">${esc(e.who)}${e.to ? ' · 密语' : ''}</div>${esc(e.text)}`;
      break;
    case 'roll':
      d.innerHTML = `<span class="who">${esc(e.who)}</span>${e.secret ? '🔒暗骰 ' : ''}${esc(e.skill)} <small>(${e.target}${bonus})</small> → ${levelHtml(e.level, e.value)}`
        + (e.candidates && e.candidates.length > 1 ? ` <small>[${e.candidates.join('/')}]</small>` : '');
      break;
    case 'san':
      d.innerHTML = `<span class="who">${esc(e.who)}</span>理智检定 <small>(${e.target})</small> → ${levelHtml(e.level, e.value)} · 损失 <b>${e.loss}</b> <small>(${esc(e.lossExpr)})</small> → 理智 ${e.after}`;
      break;
    case 'dice':
      d.innerHTML = `<span class="who">${esc(e.who)}</span>掷 ${esc(e.expr)}：${esc(e.detail)} = <b>${e.total}</b>`;
      break;
    default:
      d.textContent = e.text || '';
  }
  return d;
}
function scrollLog(force) {
  const l = $('#log');
  if (force) l.scrollTop = l.scrollHeight;
}
function appendEntry(e) {
  const l = $('#log');
  const near = l.scrollHeight - l.scrollTop - l.clientHeight < 120;
  l.appendChild(entryEl(e));
  while (l.children.length > 700) l.removeChild(l.firstChild);
  if (near) scrollLog(true);
}
function renderLog() {
  const l = $('#log');
  l.innerHTML = '';
  LOG.forEach((e) => l.appendChild(entryEl(e)));
  scrollLog(true);
}

function entryText(e) {
  const t = new Date(e.ts).toLocaleTimeString('zh-CN', { hour12: false });
  const bonus = e.bonus > 0 ? `(奖励骰×${e.bonus})` : e.bonus < 0 ? `(惩罚骰×${-e.bonus})` : '';
  switch (e.kind) {
    case 'chat': return `[${t}] ${e.who}${e.ooc ? '（场外）' : ''}：${e.text}`;
    case 'narration': return `[${t}] KP${e.whisper ? '（密语）' : ''}：${e.text}`;
    case 'npc': return `[${t}] ${e.who}：${e.text}`;
    case 'roll': return `[${t}] ${e.who} ${e.secret ? '暗骰 ' : ''}${e.skill}(${e.target})${bonus} → ${e.value} ${LEVEL[e.level]}`;
    case 'san': return `[${t}] ${e.who} 理智检定(${e.target}) → ${e.value} ${LEVEL[e.level]}，损失 ${e.loss}，理智 ${e.after}`;
    case 'dice': return `[${t}] ${e.who} 掷 ${e.expr} = ${e.total}`;
    default: return `[${t}] — ${e.text}`;
  }
}
function exportLog() {
  const blob = new Blob([LOG.map(entryText).join('\n')], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `跑团记录-${new Date().toISOString().slice(0, 10)}.txt`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ---------- 输入区 ----------
$('#chatform').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const ta = $('#chatin');
  const text = ta.value.trim();
  if (!text) return;
  if (ME.isKP && !ME.pid) send({ t: 'kpSay', text, as: 'narration' });
  else send({ t: 'chat', text });
  ta.value = '';
  ta.style.height = 'auto';
});
$('#chatin').addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing && !/Mobi|Android/i.test(navigator.userAgent)) {
    ev.preventDefault();
    $('#chatform').requestSubmit();
  }
});
$('#chatin').addEventListener('input', (ev) => {
  ev.target.style.height = 'auto';
  ev.target.style.height = Math.min(ev.target.scrollHeight, 120) + 'px';
});
$('.dicebar').addEventListener('click', (ev) => {
  const b = ev.target.closest('button');
  if (!b) return;
  if (b.id === 'diceroll') {
    const v = $('#diceexpr').value.trim();
    if (v) send({ t: 'roll', kind: 'expr', expr: v });
  } else if (b.dataset.d) send({ t: 'roll', kind: 'expr', expr: b.dataset.d });
});
$('#joinform').addEventListener('submit', (ev) => {
  ev.preventDefault();
  pendingName = $('#joinname').value.trim();
  if (pendingName) sendHello();
});

// ---------- 角色卡 ----------
function vitalBox(p, key, label, cur, max) {
  const low = key === 'hp' && cur <= Math.ceil(max / 3);
  return `<div class="vital ${low ? 'low' : ''}"><div class="lbl">${label}${max ? ` / ${max}` : ''}</div>
    <div class="val"><input type="number" value="${cur}" data-schange="adjust" data-field="${key}" data-pid="${p.id}"></div>
    <div class="ctl"><button class="small" data-sact="adj" data-field="${key}" data-delta="-1" data-pid="${p.id}">−1</button>
    <button class="small" data-sact="adj" data-field="${key}" data-delta="1" data-pid="${p.id}">+1</button></div></div>`;
}

function sheetHTML(p) {
  if (!p) return '<div class="card muted">还没有加入房间。</div>';
  const c = p.char;
  const mine = p.id === ME.pid;
  if (!c) {
    return `<div class="card"><h3>${esc(p.name)} 还没有角色卡</h3>
      <p class="muted">向导大约 5 分钟：选职业 → 点“按职业推荐” → 点“一键推荐分配”，随后随便改。</p>
      <button class="primary" data-sact="create" data-pid="${p.id}">开始创建角色</button></div>`;
  }
  if (!c.stats) {
    return `<div class="card"><h3>${esc(c.name)}（${esc(c.occupation)}）</h3><p class="muted">生命 ${c.hp.cur}/${c.hp.max}（其他信息仅 KP 可见）</p></div>`;
  }
  const ed = !!editing[p.id];
  const skills = Object.entries(c.skills).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const bs = c.backstory || {};
  const bsLines = [['story', '背景'], ['beliefs', '信念'], ['people', '重要的人'], ['treasures', '珍视之物'], ['traits', '特质']]
    .filter(([k]) => bs[k]).map(([k, n]) => `<div><small>${n}</small> ${esc(bs[k])}</div>`).join('');
  const bonusOpt = [[-2, '惩罚骰×2'], [-1, '惩罚骰×1'], [0, '普通'], [1, '奖励骰×1'], [2, '奖励骰×2']]
    .map(([v, n]) => `<option value="${v}" ${bonusSel === v ? 'selected' : ''}>${n}</option>`).join('');

  return `<div class="sheet" data-pid="${p.id}">
    <div class="card sheet-head">
      <h2>${esc(c.name)} <small>${esc(c.occupation)} · ${c.age}岁${mine ? '' : ' · 玩家 ' + esc(p.name)}</small></h2>
      <div class="vitals">
        ${vitalBox(p, 'hp', '生命', c.hp.cur, c.hp.max)}
        ${vitalBox(p, 'san', '理智', c.san.cur, 99)}
        ${vitalBox(p, 'mp', '魔法', c.mp.cur, c.mp.max)}
        ${vitalBox(p, 'luck', '幸运', c.luck.cur, 0)}
      </div>
      <div class="muted">伤害加值 ${esc(c.db)} · 体格 ${c.build} · 移动 ${c.mov}</div>
    </div>
    <div class="card"><h3>属性（点一下掷检定）</h3>
      <div class="stats">${Object.keys(STAT_LABEL).map((k) => `
        <div class="stat" data-sact="roll" data-skill="${STAT_LABEL[k]}" data-pid="${p.id}"><b>${c.stats[k]}</b>${STAT_LABEL[k]}<br><span>${Math.floor(c.stats[k] / 2)} / ${Math.floor(c.stats[k] / 5)}</span></div>`).join('')}
      </div></div>
    <div class="card"><h3>检定</h3>
      <div class="row">
        <select data-schange="bonus">${bonusOpt}</select>
        ${mine ? `<input data-schange="sanloss" value="${esc(sanLoss)}" style="width:90px" title="成功损失/失败损失">
        <button data-sact="san" data-pid="${p.id}">理智检定</button>` : ''}
        <button data-sact="roll" data-skill="幸运" data-pid="${p.id}">幸运检定</button>
      </div>
      <div class="muted" style="margin-top:4px">${mine ? '理智检定格式：成功损失/失败损失，例如 0/1d6。' : 'KP 代掷（对方可见）。'}</div>
    </div>
    <div class="card"><div class="row"><h3 style="margin:0;flex:1">技能</h3>
      <input id="skfilter" placeholder="搜索" style="width:110px" value="${esc(skillFilter)}">
      <button class="small" data-sact="edit" data-pid="${p.id}">${ed ? '完成编辑' : '编辑技能'}</button></div>
      <div class="skills" style="margin-top:8px">${skills.map(([n, v]) => `
        <div class="skill" data-n="${esc(n)}" style="${skillFilter && !n.includes(skillFilter) ? 'display:none' : ''}">
          <span class="sn">${esc(n)}</span>
          ${ed ? `<input type="number" value="${v}" min="0" max="99" data-schange="skill" data-skill="${esc(n)}" data-pid="${p.id}">
            <button class="small danger" data-sact="skdel" data-skill="${esc(n)}" data-pid="${p.id}">✕</button>`
    : `<span class="sh">${Math.floor(v / 2)}/${Math.floor(v / 5)}</span><span class="sv">${v}</span>
            <button class="small" data-sact="roll" data-skill="${esc(n)}" data-pid="${p.id}">掷</button>`}
        </div>`).join('')}</div>
      ${ed ? `<div class="row" style="margin-top:8px"><input id="newsk-n" placeholder="新技能名" style="flex:1"><input id="newsk-v" type="number" value="1" min="0" max="99">
        <button data-sact="skadd" data-pid="${p.id}">添加</button></div>` : ''}
    </div>
    <div class="card"><h3>随身物品 / 笔记</h3>
      <label>随身物品</label><textarea rows="3" data-schange="notes" data-field="inventory" data-pid="${p.id}">${esc(c.inventory)}</textarea>
      <label>线索笔记</label><textarea rows="4" data-schange="notes" data-field="notes" data-pid="${p.id}">${esc(c.notes)}</textarea>
      ${bsLines ? `<details style="margin-top:8px"><summary>背景故事</summary>${bsLines}</details>` : ''}
      <div class="row" style="margin-top:10px"><button class="small danger" data-sact="recreate" data-pid="${p.id}">重新创建角色</button></div>
    </div></div>`;
}

function focusedIn(el) {
  const a = document.activeElement;
  return a && el.contains(a) && /INPUT|TEXTAREA|SELECT/.test(a.tagName);
}
let sheetDirty = false;
function renderSheet(force) {
  const el = $('#p-sheet');
  if (!force && focusedIn(el)) { sheetDirty = true; return; }
  sheetDirty = false;
  if (!S) return;
  if (ME.isKP && !ME.pid) {
    el.innerHTML = '<div class="card muted">你是 KP，没有自己的角色卡。去「KP」页的“查看 / 修改调查员”看玩家的卡。</div>';
    return;
  }
  el.innerHTML = sheetHTML(myPlayer());
}
document.addEventListener('focusout', () => {
  setTimeout(() => {
    if (sheetDirty && !focusedIn($('#p-sheet'))) renderSheet();
    if (kpDirty && !focusedIn($('#p-kp'))) updateKP();
  }, 150);
});

// 角色卡里的点击 / 修改（同一套逻辑同时服务“我的卡”和 KP 面板里的卡）
document.addEventListener('click', (ev) => {
  const t = ev.target.closest('[data-sact]');
  if (!t) return;
  const act = t.dataset.sact;
  const pid = t.dataset.pid;
  const own = pid === ME.pid;
  if (act === 'create' || act === 'recreate') {
    if (act === 'recreate' && !confirm('重新创建会覆盖现有角色卡，确定吗？')) return;
    loadRules().then(() => {
      const pl = S.players.find((p) => p.id === pid);
      Wiz.open(R, pl && pl.char ? pl.char.name : '', (char) => send({ t: 'saveChar', pid, char }));
    });
  } else if (act === 'adj') {
    send({ t: 'adjust', pid, field: t.dataset.field, delta: Number(t.dataset.delta) });
  } else if (act === 'roll') {
    if (own) send({ t: 'roll', kind: 'skill', skill: t.dataset.skill, bonus: bonusSel });
    else send({ t: 'kpRoll', pid, skill: t.dataset.skill, bonus: bonusSel, secret: false });
  } else if (act === 'san') {
    send({ t: 'roll', kind: 'san', loss: sanLoss });
  } else if (act === 'edit') {
    editing[pid] = !editing[pid];
    renderSheet(true);
    if (ME.isKP) updateKP(true);
  } else if (act === 'skdel') {
    send({ t: 'skillDel', pid, name: t.dataset.skill });
  } else if (act === 'skadd') {
    const root = t.closest('.sheet');
    const n = $('#newsk-n', root).value.trim();
    if (n) send({ t: 'skill', pid, name: n, value: Number($('#newsk-v', root).value) || 0 });
  } else if (act === 'kpview') {
    kpSel = pid;
    tab = 'kp';
    applyTab();
    updateKP(true);
    const d = $('#kp-sheetbox');
    if (d) { d.open = true; d.scrollIntoView(); }
  }
});
document.addEventListener('change', (ev) => {
  const t = ev.target;
  const k = t.dataset && t.dataset.schange;
  if (!k) return;
  const pid = t.dataset.pid;
  if (k === 'adjust') send({ t: 'adjust', pid, field: t.dataset.field, value: Number(t.value) });
  else if (k === 'skill') send({ t: 'skill', pid, name: t.dataset.skill, value: Number(t.value) });
  else if (k === 'notes') send({ t: 'notes', pid, [t.dataset.field]: t.value });
  else if (k === 'bonus') bonusSel = Number(t.value);
  else if (k === 'sanloss') sanLoss = t.value.trim();
});
document.addEventListener('input', (ev) => {
  if (ev.target.id === 'skfilter') {
    skillFilter = ev.target.value.trim();
    $$('.skill', ev.target.closest('.sheet')).forEach((r) => { r.style.display = !skillFilter || r.dataset.n.includes(skillFilter) ? '' : 'none'; });
  }
});

// ---------- 队伍 ----------
function renderParty() {
  const el = $('#p-party');
  if (!S) return;
  const rows = S.players.map((p) => {
    const c = p.char;
    const pct = c ? Math.max(0, Math.min(100, Math.round((c.hp.cur / c.hp.max) * 100))) : 0;
    const san = c && c.san ? ` · 理智 ${c.san.cur} · 魔法 ${c.mp.cur} · 幸运 ${c.luck.cur}` : '';
    return `<div class="card pcard">
      <span class="dot ${p.online ? '' : 'off'}" title="${p.online ? '在线' : '离线'}"></span>
      <div class="grow"><b>${esc(c ? c.name : p.name)}</b> <small>${c ? esc(c.occupation) : '尚未创建角色'} · 玩家 ${esc(p.name)}</small>
        ${c ? `<div class="bar ${pct <= 33 ? 'low' : ''}" style="margin:6px 0 2px"><i style="width:${pct}%"></i></div>
        <small>生命 ${c.hp.cur}/${c.hp.max}${ME.isKP ? san : ''}</small>` : ''}</div>
      ${ME.isKP ? `<button class="small" data-sact="kpview" data-pid="${p.id}">查看</button>` : ''}</div>`;
  }).join('') || '<div class="card muted">还没有玩家加入。把页面地址发给朋友吧。</div>';
  el.innerHTML = rows + '<button id="exportlog">导出游戏记录 (.txt)</button>';
}
document.addEventListener('click', (ev) => { if (ev.target.id === 'exportlog' || ev.target.id === 'kp-export') exportLog(); });

// ---------- KP 面板 ----------
let kpDirty = false;
function buildKP() {
  if (kpBuilt) return;
  kpBuilt = true;
  const el = $('#p-kp');
  el.innerHTML = `
  <details class="card" open><summary>主持方式</summary>
    <div class="row">
      <label class="row" style="margin:0"><input type="radio" name="kpmode" value="human" style="width:auto"> 真人主持</label>
      <label class="row" style="margin:0"><input type="radio" name="kpmode" value="llm" style="width:auto"> AI 主持（自动回应玩家）</label>
    </div>
    <div class="row" style="margin-top:8px"><button id="kp-now">让 AI 现在发言</button><button id="kp-draft">AI 起草（只给我看）</button></div>
    <div id="kp-llmstate" class="muted" style="margin-top:6px"></div>
  </details>
  <details class="card" open><summary>以 KP 身份发言</summary>
    <div class="grid2"><div><label>身份</label><select id="kp-as"><option value="narration">旁白</option><option value="npc">NPC</option></select></div>
    <div><label>NPC 名字</label><input id="kp-npc" placeholder="选 NPC 时填写" maxlength="20"></div></div>
    <label>发给</label><select id="kp-to"></select>
    <label>内容</label><textarea id="kp-text" rows="4" placeholder="描述场景、NPC 台词、给某个人的私信…"></textarea>
    <div class="row" style="margin-top:8px"><button class="primary" id="kp-send">发送</button></div>
  </details>
  <details class="card"><summary>代掷检定 / 暗骰</summary>
    <div class="grid2"><div><label>调查员</label><select id="kp-rp"></select></div>
    <div><label>技能（可输入）</label><input id="kp-rs" list="skilllist" placeholder="如 侦查"><datalist id="skilllist"></datalist></div></div>
    <div class="row" style="margin-top:8px"><select id="kp-rb"><option value="0">普通</option><option value="1">奖励骰×1</option><option value="-1">惩罚骰×1</option></select>
    <label class="row" style="margin:0"><input type="checkbox" id="kp-rsec" style="width:auto"> 暗骰（只有我看到）</label>
    <button id="kp-roll">掷</button></div>
  </details>
  <details class="card"><summary>剧本 / KP 笔记（AI-KP 会读取这里）</summary>
    <textarea id="kp-scn" rows="10" placeholder="把剧本、线索、NPC、结局写在这里。失去焦点后自动保存。"></textarea>
    <div class="row" style="margin-top:8px"><button id="kp-sample">载入示例剧本《雨夜旧宅》</button></div>
  </details>
  <details class="card" id="kp-sheetbox"><summary>查看 / 修改调查员</summary>
    <select id="kp-sel"></select><div id="kp-sheet" style="margin-top:10px"></div>
  </details>
  <details class="card"><summary>AI 接口设置（OpenAI 兼容 / Anthropic）</summary>
    <label>快速预设</label>
    <select id="kp-preset"><option value="">选择…</option><option value="openai">OpenAI</option><option value="anthropic">Anthropic (Claude)</option>
      <option value="deepseek">DeepSeek</option><option value="ollama">Ollama（本机）</option><option value="lmstudio">LM Studio（本机）</option></select>
    <label>接口类型</label><select id="kp-type"><option value="openai">OpenAI 兼容 (/chat/completions)</option><option value="anthropic">Anthropic (/v1/messages)</option></select>
    <label>Base URL</label><input id="kp-url" placeholder="https://api.openai.com/v1">
    <label>模型名</label><input id="kp-model" placeholder="填写你的服务商提供的模型名">
    <label>API Key</label><input id="kp-key" type="password" placeholder="留空表示不修改" autocomplete="off">
    <div class="row" style="margin-top:8px"><button class="primary" id="kp-cfgsave">保存</button><button id="kp-cfgtest">测试连接</button></div>
    <div class="muted" style="margin-top:6px">密钥只保存在运行服务器的这台电脑上（data/llm.json），不会发给玩家。本机模型（Ollama 等）可以不填 Key。</div>
  </details>
  <details class="card"><summary>其他</summary>
    <div class="row"><button id="kp-export">导出游戏记录</button><button class="danger" id="kp-clear">清空游戏记录</button></div>
    <label>移除玩家</label><div class="row"><select id="kp-rm" class="grow"></select><button class="danger" id="kp-rmgo">移除</button></div>
  </details>`;

  $$('input[name=kpmode]', el).forEach((r) => r.addEventListener('change', () => send({ t: 'kpMode', mode: r.value })));
  $('#kp-now').onclick = () => send({ t: 'kpNow' });
  $('#kp-draft').onclick = () => { send({ t: 'kpDraft' }); toast('AI 正在起草…'); };
  $('#kp-send').onclick = () => {
    const text = $('#kp-text').value.trim();
    if (!text) return;
    send({ t: 'kpSay', text, as: $('#kp-as').value, npc: $('#kp-npc').value, to: $('#kp-to').value || undefined });
    $('#kp-text').value = '';
  };
  $('#kp-roll').onclick = () => {
    const skill = $('#kp-rs').value.trim();
    if (!skill) return toast('先填技能名', 'error');
    send({ t: 'kpRoll', pid: $('#kp-rp').value, skill, bonus: Number($('#kp-rb').value), secret: $('#kp-rsec').checked });
  };
  $('#kp-scn').addEventListener('change', (e) => send({ t: 'kpScenario', text: e.target.value }));
  $('#kp-sample').onclick = () => send({ t: 'kpLoadSample' });
  $('#kp-sel').addEventListener('change', (e) => { kpSel = e.target.value; updateKP(true); });
  $('#kp-preset').addEventListener('change', (e) => {
    const p = PRESETS[e.target.value];
    if (p) { $('#kp-type').value = p.type; $('#kp-url').value = p.baseUrl; }
  });
  const cfg = () => ({ type: $('#kp-type').value, baseUrl: $('#kp-url').value, model: $('#kp-model').value, apiKey: $('#kp-key').value });
  $('#kp-cfgsave').onclick = () => { send({ t: 'kpLLMConfig', cfg: cfg() }); $('#kp-key').value = ''; };
  $('#kp-cfgtest').onclick = () => { send({ t: 'kpLLMConfig', cfg: cfg() }); $('#kp-key').value = ''; send({ t: 'kpLLMTest' }); toast('测试中…'); };
  $('#kp-clear').onclick = () => { if (confirm('清空所有游戏记录？')) send({ t: 'kpClearLog' }); };
  $('#kp-rmgo').onclick = () => {
    const pid = $('#kp-rm').value;
    if (pid && confirm('确定移除该玩家（连同角色卡）？')) send({ t: 'kpRemove', pid });
  };
  // 技能名候选
  loadRules().then(() => { $('#skilllist').innerHTML = R.skills.map((s) => `<option value="${esc(s.n)}">`).join(''); });
}

function fillSelect(sel, options, keep) {
  const prev = keep !== undefined ? keep : sel.value;
  sel.innerHTML = options.map(([v, n]) => `<option value="${esc(v)}">${esc(n)}</option>`).join('');
  if (options.some(([v]) => v === prev)) sel.value = prev;
}

function updateKP(force) {
  if (!kpBuilt || !S || !S.llm) return;
  const el = $('#p-kp');
  if (!force && focusedIn(el)) { kpDirty = true; return; }
  kpDirty = false;
  $$('input[name=kpmode]', el).forEach((r) => { r.checked = r.value === S.mode; });
  const l = S.llm;
  $('#kp-llmstate').textContent = `接口：${l.type === 'anthropic' ? 'Anthropic' : 'OpenAI 兼容'} · 模型：${l.model || '未设置'} · ${l.hasKey ? '已保存密钥' : '未保存密钥'}${S.busy ? ' · 正在生成…' : ''}`;
  const named = S.players.map((p) => [p.id, (p.char ? p.char.name : p.name) + (p.char ? '' : '（未建卡）')]);
  fillSelect($('#kp-to'), [['', '所有人'], ...named.map(([i, n]) => [i, '密语给 ' + n])]);
  fillSelect($('#kp-rp'), named);
  fillSelect($('#kp-rm'), named);
  if (!kpSel || !S.players.some((p) => p.id === kpSel)) kpSel = S.players[0] ? S.players[0].id : null;
  fillSelect($('#kp-sel'), named, kpSel);
  const sc = $('#kp-scn');
  if (document.activeElement !== sc && sc.value !== (S.scenario || '')) sc.value = S.scenario || '';
  if (document.activeElement !== $('#kp-url')) {
    $('#kp-type').value = l.type;
    $('#kp-url').value = l.baseUrl || '';
    $('#kp-model').value = l.model || '';
    $('#kp-key').placeholder = l.hasKey ? '已保存（留空表示不修改）' : '粘贴 API Key';
  }
  const sp = S.players.find((p) => p.id === kpSel);
  $('#kp-sheet').innerHTML = sp ? sheetHTML(sp) : '<span class="muted">还没有玩家</span>';
}

// ---------- 启动 ----------
connect();
