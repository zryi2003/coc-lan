'use strict';
// 引导式车卡：4 步（基本信息 → 属性 → 技能 → 完成）。
// 目标是把“自由度太大”变成“每一步只做一个小决定，并且有一键推荐”。
const Wiz = (() => {
  let W = null;
  let R = null;
  let onDone = null;

  const root = () => document.getElementById('wizard');
  const STEP_NAMES = ['基本信息', '属性', '技能', '完成'];
  const CAP = 75; // 创建时单项技能上限（信用评级除外）

  const wesc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  const d6 = () => 1 + Math.floor(Math.random() * 6);

  // ---------- 规则计算 ----------
  const occ = () => R.occupations.find((o) => o.id === W.occ);
  const statName = (k) => R.stats.find((s) => s.k === k).n;
  const allSkills = () => R.skills.concat(W.custom);
  const skillDef = (n) => allSkills().find((s) => s.n === n);
  const baseOf = (def, st) => (def.b === 'dex/2' ? Math.floor(st.dex / 2) : def.b === 'edu' ? st.edu : def.b);
  const evalPts = (formula, st) => sum(formula.map(([k, m]) => {
    if (k.startsWith('max:')) return Math.max(...k.slice(4).split(',').map((x) => st[x])) * m;
    return st[k] * m;
  }));
  const formulaText = (formula) => formula.map(([k, m]) => {
    const names = k.startsWith('max:') ? k.slice(4).split(',').map(statName).join('或') : statName(k);
    return `${names}×${m}`;
  }).join(' + ');
  const dbBuild = (t) => (t <= 64 ? { db: '-2', build: -2 } : t <= 84 ? { db: '-1', build: -1 }
    : t <= 124 ? { db: '0', build: 0 } : t <= 164 ? { db: '+1d4', build: 1 }
      : t <= 204 ? { db: '+1d6', build: 2 } : { db: '+2d6', build: 3 });
  const movOf = (st) => (st.dex < st.siz && st.str < st.siz ? 7 : st.dex > st.siz && st.str > st.siz ? 9 : 8);
  const rollLuck = () => (d6() + d6() + d6()) * 5;

  // 年龄修正（第7版）：deduct 点从 from 里的属性中任意分配扣除；app 为外貌减少；edu 为教育直接修正；mov 为移动力减少；checks 为教育增强检定次数
  function ageRule(age) {
    if (age <= 19) return { note: '15–19 岁：力量和体型合计扣 5 点，教育 −5，幸运掷两次取较高值', deduct: 5, from: ['str', 'siz'], app: 0, edu: -5, mov: 0, checks: 0 };
    if (age <= 39) return { note: '20–39 岁：做 1 次教育增强检定', deduct: 0, from: [], app: 0, edu: 0, mov: 0, checks: 1 };
    if (age <= 49) return { note: '40–49 岁：力量/体质/敏捷合计扣 5 点，外貌 −5，移动力 −1，做 2 次教育增强检定', deduct: 5, from: ['str', 'con', 'dex'], app: 5, edu: 0, mov: 1, checks: 2 };
    if (age <= 59) return { note: '50–59 岁：力量/体质/敏捷合计扣 10 点，外貌 −10，移动力 −2，做 3 次教育增强检定', deduct: 10, from: ['str', 'con', 'dex'], app: 10, edu: 0, mov: 2, checks: 3 };
    if (age <= 69) return { note: '60–69 岁：力量/体质/敏捷合计扣 20 点，外貌 −15，移动力 −3，做 4 次教育增强检定', deduct: 20, from: ['str', 'con', 'dex'], app: 15, edu: 0, mov: 3, checks: 4 };
    if (age <= 79) return { note: '70–79 岁：力量/体质/敏捷合计扣 40 点，外貌 −20，移动力 −4，做 4 次教育增强检定', deduct: 40, from: ['str', 'con', 'dex'], app: 20, edu: 0, mov: 4, checks: 4 };
    return { note: '80–89 岁：力量/体质/敏捷合计扣 80 点，外貌 −25，移动力 −5，做 4 次教育增强检定', deduct: 80, from: ['str', 'con', 'dex'], app: 25, edu: 0, mov: 5, checks: 4 };
  }
  // 最终属性 = 快速分配的值 − 年龄扣除 + 教育增强
  function fin() {
    const r = ageRule(W.age);
    const s = { ...W.stats };
    for (const k of ['str', 'con', 'siz', 'dex']) s[k] = Math.max(1, s[k] - (W.ageAdj[k] || 0));
    s.app = Math.max(1, s.app - r.app);
    s.edu = Math.max(1, Math.min(99, s.edu + r.edu + W.eduGain));
    return s;
  }
  const movFinal = (st) => Math.max(1, movOf(st) - ageRule(W.age).mov);
  function ageOk() {
    const r = ageRule(W.age);
    const used = sum(r.from.map((k) => W.ageAdj[k] || 0));
    return used === r.deduct && (r.checks === 0 || W.eduDone);
  }

  function statsReady() {
    const vals = R.stats.map((s) => W.stats[s.k]);
    if (vals.some((v) => !v)) return false;
    return [...vals].sort().join() === [...R.quick].sort().join();
  }

  function pools() {
    const o = occ();
    const st = fin();
    const occSet = new Set([...o.skills, '信用评级']);
    const occTotal = evalPts(o.pts, st);
    const intTotal = st.int * 2;
    let occSpent = 0;
    let nonOcc = 0;
    for (const [n, v] of Object.entries(W.adds)) {
      if (!v) continue;
      if (occSet.has(n)) occSpent += v; else nonOcc += v;
    }
    const overflow = Math.max(0, occSpent - occTotal); // 职业点用完后自动占用兴趣点
    const intSpent = nonOcc + overflow;
    return { occTotal, occLeft: occTotal - occSpent, intTotal, intLeft: intTotal - intSpent };
  }

  function skillErrors() {
    const errs = [];
    const warns = [];
    const o = occ();
    const p = pools();
    if (p.intLeft < 0) errs.push(`兴趣点超支 ${-p.intLeft} 点`);
    const credit = W.adds['信用评级'] || 0;
    if (credit < o.credit[0] || credit > o.credit[1]) errs.push(`信用评级需要在 ${o.credit[0]}–${o.credit[1]} 之间（现在 ${credit}）`);
    for (const def of allSkills()) {
      if (def.n === '信用评级' || def.n === '克苏鲁神话') continue;
      const add = W.adds[def.n] || 0;
      const f = baseOf(def, fin()) + add;
      if (add > 0 && f > CAP) errs.push(`「${def.n}」超过创建上限 ${CAP}（现在 ${f}）`);
    }
    if (p.occLeft > 0) warns.push(`还有 ${p.occLeft} 点职业技能点没用`);
    if (p.intLeft > 0) warns.push(`还有 ${p.intLeft} 点兴趣点没用`);
    return { errs, warns };
  }

  // ---------- 一键推荐 ----------
  function autoStats() {
    const order = occ().attrs;
    W.stats = {};
    order.forEach((k, i) => { W.stats[k] = R.quick[i]; });
  }
  function randomStats() {
    const vals = [...R.quick].sort(() => Math.random() - 0.5);
    W.stats = {};
    R.stats.forEach((s, i) => { W.stats[s.k] = vals[i]; });
  }

  // 把 total 点按权重分给 names，每项不超过 cap，尽量取 5 的倍数，剩余点数依次补齐
  function distribute(total, names, weights, caps) {
    const wsum = sum(weights);
    const out = names.map((_, i) => Math.max(0, Math.min(caps[i], Math.floor((total * weights[i]) / wsum / 5) * 5)));
    let left = total - sum(out);
    for (let pass = 0; pass < 6 && left > 0; pass++) {
      names.forEach((_, i) => {
        const g = Math.min(caps[i] - out[i], left);
        if (g > 0) { out[i] += g; left -= g; }
      });
    }
    return out;
  }

  function autoSkills() {
    const o = occ();
    const st = fin();
    W.adds = {};
    const base = (n) => baseOf(skillDef(n), st);
    // 职业点：信用评级取区间下三分之一处，其余按优先级加权分配
    const occTotal = evalPts(o.pts, st);
    const credit = Math.round(o.credit[0] + (o.credit[1] - o.credit[0]) / 3);
    W.adds['信用评级'] = credit;
    const occW = [5, 4, 4, 3, 3, 3, 2].slice(0, o.skills.length);
    const occAdds = distribute(occTotal - credit, o.skills, occW, o.skills.map((n) => CAP - base(n)));
    o.skills.forEach((n, i) => { W.adds[n] = occAdds[i]; });
    // 兴趣点：挑 4 个通用技能
    const picks = R.common.filter((n) => !o.skills.includes(n)).slice(0, 4);
    const intAdds = distribute(st.int * 2, picks, [3, 3, 2, 2], picks.map((n) => CAP - base(n)));
    picks.forEach((n, i) => { W.adds[n] = intAdds[i]; });
  }

  // ---------- 入口 ----------
  function open(rules, playerName, done) {
    R = rules;
    onDone = done;
    W = { step: 0, name: playerName || '', age: 28, occ: '', stats: {}, luck: rollLuck(), adds: {}, custom: [], story: {}, filter: '', ageAdj: {}, eduGain: 0, eduDone: false, eduLog: [], ageAt: null, luckAged: false };
    root().classList.remove('hidden');
    render();
  }
  function close() { root().classList.add('hidden'); root().innerHTML = ''; W = null; }

  // ---------- 渲染 ----------
  function header() {
    return `<div class="wiz"><h2>创建调查员</h2>
      <div class="steps">${STEP_NAMES.map((n, i) => `<span class="${i === W.step ? 'on' : i < W.step ? 'done' : ''}">${i + 1}. ${n}</span>`).join('')}</div>`;
  }
  function navBar(nextLabel, nextId = 'next') {
    return `<div class="nav">
      <button data-act="${W.step === 0 ? 'cancel' : 'back'}">${W.step === 0 ? '取消' : '← 上一步'}</button>
      <button class="primary" id="${nextId}" data-act="next">${nextLabel}</button></div></div>`;
  }

  function render() {
    const html = [step0, step1, step2, step3][W.step]();
    root().innerHTML = html;
    bind();
    if (W.step === 1) refreshStats();
    if (W.step === 2) refreshSkills();
    if (W.step === 0) refreshStep0();
    root().scrollTop = 0;
  }

  function step0() {
    const o = W.occ ? occ() : null;
    return header() + `
      <label>角色名字</label>
      <input id="w-name" maxlength="20" value="${wesc(W.name)}" placeholder="例如：林恩·哈珀">
      <label>年龄（15–89；年龄会带来属性修正，第 2 步里会一步步帮你算。新手建议 20–39，修正最少）</label>
      <input id="w-age" type="number" min="15" max="89" value="${W.age}">
      <label>选择职业——决定了你的“专长技能”，选哪个都行，先选一个有感觉的</label>
      <div class="occgrid">${R.occupations.map((x) => `
        <button class="occ ${x.id === W.occ ? 'sel' : ''}" data-act="occ" data-id="${x.id}"><b>${wesc(x.n)}</b><small>${wesc(x.hint)}</small></button>`).join('')}
      </div>
      ${o ? `<div class="card" style="margin-top:10px"><b>${wesc(o.n)}</b>
        <div class="muted">职业技能点：${formulaText(o.pts)}　·　信用评级 ${o.credit[0]}–${o.credit[1]}</div>
        <div class="muted">推荐职业技能：${o.skills.map(wesc).join('、')}</div></div>
        <button data-act="auto-all" style="width:100%">🎲 不想纠结：一键生成整张卡（之后每一步都还能改）</button>` : ''}
      <div id="s0err" class="errs"></div>` + navBar('下一步：分配属性 →');
  }
  function refreshStep0() {
    const ok = W.name.trim() && W.occ && W.age >= 15 && W.age <= 89;
    const b = document.getElementById('next');
    if (b) b.disabled = !ok;
    const e = document.getElementById('s0err');
    if (e) e.textContent = ok ? '' : (!W.name.trim() ? '先给角色起个名字' : !W.occ ? '先选一个职业' : '年龄需在 15–89');
  }

  function step1() {
    const opts = [...new Set(R.quick)].sort((a, b) => b - a);
    return header() + `
      <div class="card">把这 8 个数分给 8 项属性（每个数只能用一次）：<b>${R.quick.join(' / ')}</b>
        <div class="muted" style="margin-top:4px">数值是百分制：属性越高，用到它的检定成功率越高。拿不准就点“按职业推荐”。</div></div>
      <div class="row" style="margin-bottom:10px">
        <button data-act="stats-auto" class="primary">按职业推荐</button>
        <button data-act="stats-random">随机分配</button>
      </div>
      <div class="stat-assign">${R.stats.map((s) => `
        <div><span>${s.n}</span>
          <select data-stat="${s.k}"><option value="">—</option>${opts.map((v) => `<option value="${v}" ${W.stats[s.k] === v ? 'selected' : ''}>${v}</option>`).join('')}</select>
        </div>`).join('')}</div>
      <div id="stat-status" class="warn"></div>
      <div id="age-box"></div>
      <div id="derived" class="derived"></div>
      <div class="muted" style="margin-top:8px">幸运值：<b>${W.luck}</b>（3d6×5 已经帮你掷好了）</div>` + navBar('下一步：分配技能 →');
  }
  function refreshStats() {
    const need = [...R.quick];
    const vals = R.stats.map((s) => W.stats[s.k]).filter(Boolean);
    const rest = [...need];
    const extra = [];
    for (const v of vals) { const i = rest.indexOf(v); if (i >= 0) rest.splice(i, 1); else extra.push(v); }
    const ok = statsReady();
    const st = document.getElementById('stat-status');
    if (ok) { st.className = ''; st.textContent = '✓ 分配完成'; }
    else {
      st.className = 'warn';
      st.textContent = (extra.length ? `用多了：${extra.join('、')}　` : '') + (rest.length ? `还没用：${rest.join('、')}` : '');
    }
    document.getElementById('next').disabled = !(ok && ageOk());
    renderAgeBox(ok);
    const dv = document.getElementById('derived');
    if (ok) {
      const s = fin();
      const { db, build } = dbBuild(s.str + s.siz);
      dv.innerHTML = [
        ['生命值', Math.floor((s.con + s.siz) / 10)], ['魔法值', Math.floor(s.pow / 5)], ['理智', s.pow],
        ['伤害加值', db], ['体格', build], ['移动力', movFinal(s)],
      ].map(([k, v]) => `<div><span class="muted">${k}</span><b>${v}</b></div>`).join('');
    } else dv.innerHTML = '';
  }

  // 从数值最高的属性开始，一点一点轮流扣
  function applyAgeAuto() {
    const r = ageRule(W.age);
    W.ageAdj = {};
    let left = r.deduct;
    while (left > 0) {
      const k = [...r.from].sort((a, b) => (W.stats[b] - (W.ageAdj[b] || 0)) - (W.stats[a] - (W.ageAdj[a] || 0)))[0];
      if (W.stats[k] - (W.ageAdj[k] || 0) <= 1) break;
      W.ageAdj[k] = (W.ageAdj[k] || 0) + 1;
      left--;
    }
  }
  function applyEduRoll() {
    const r = ageRule(W.age);
    let edu = W.stats.edu + r.edu;
    W.eduLog = [];
    for (let i = 0; i < r.checks; i++) {
      const roll = 1 + Math.floor(Math.random() * 100);
      if (roll > edu) {
        const gain = 1 + Math.floor(Math.random() * 10);
        edu = Math.min(99, edu + gain);
        W.eduLog.push(`第${i + 1}次掷出 ${roll}，教育 +${gain}`);
      } else W.eduLog.push(`第${i + 1}次掷出 ${roll}，没有增长`);
    }
    W.eduGain = edu - (W.stats.edu + r.edu);
    W.eduDone = true;
  }

  function renderAgeBox(ready) {
    const box = document.getElementById('age-box');
    const r = ageRule(W.age);
    if (!ready) { box.innerHTML = ''; return; }
    const s = fin();
    let h = `<div class="card" style="margin-top:10px"><b>年龄修正（${W.age} 岁）</b><div class="muted">${wesc(r.note)}</div>`;
    if (r.deduct > 0) {
      const used = sum(r.from.map((k) => W.ageAdj[k] || 0));
      h += `<div style="margin-top:8px">要扣的点数：<b>${used}</b> / ${r.deduct}　<button class="small" data-act="age-auto">自动分配</button></div>`;
      h += r.from.map((k) => `<div class="srow"><span class="sn">${statName(k)}（${W.stats[k]} → <b>${s[k]}</b>）</span>
        <button data-act="age-adj" data-k="${k}" data-d="-1">−1</button><span class="sf">${W.ageAdj[k] || 0}</span>
        <button data-act="age-adj" data-k="${k}" data-d="1">+1</button><button data-act="age-adj" data-k="${k}" data-d="5">+5</button></div>`).join('');
      if (used !== r.deduct) h += `<div class="warn">还需要${used < r.deduct ? '再扣 ' + (r.deduct - used) : '少扣 ' + (used - r.deduct)} 点</div>`;
    }
    if (r.checks > 0) {
      h += `<div style="margin-top:8px">教育增强检定 ×${r.checks}：`;
      if (W.eduDone) h += `已完成，教育 ${W.stats.edu} → <b>${s.edu}</b><div class="muted">${W.eduLog.map(wesc).join('；')}</div>`;
      else h += `<button class="primary small" data-act="edu-roll">掷骰（掷出大于当前教育则 +1d10）</button>`;
      h += '</div>';
    }
    if (r.app) h += `<div class="muted" style="margin-top:6px">外貌 ${W.stats.app} → ${s.app}；移动力 −${r.mov}（已计入下方）</div>`;
    if (r.edu) h += `<div class="muted" style="margin-top:6px">教育 ${W.stats.edu} → ${s.edu}</div>`;
    box.innerHTML = h + '</div>';
  }

  function skillRow(def, i) {
    const base = baseOf(def, fin());
    return `<div class="srow" data-i="${i}" data-n="${wesc(def.n)}">
      <span class="sn">${wesc(def.n)}</span><span class="sb">${base}</span>
      <button data-act="dec" data-i="${i}">−</button>
      <input class="sadd" type="number" min="0" step="1" value="${W.adds[def.n] || 0}" data-i="${i}">
      <button data-act="inc" data-i="${i}">+</button>
      <span class="sf">${base + (W.adds[def.n] || 0)}</span></div>`;
  }

  function step2() {
    const o = occ();
    const occNames = ['信用评级', ...o.skills];
    const occDefs = occNames.map(skillDef);
    const others = allSkills().filter((s) => !occNames.includes(s.n) && s.n !== '克苏鲁神话');
    W.list = [...occDefs, ...others].map((d) => d.n);
    return header() + `
      <div class="pool">
        <div id="pool-occ"></div><div id="pool-int"></div>
      </div>
      <div class="card" style="margin-top:8px">每个技能有“基础值”，加点后得到最终值（越高越容易成功）。<b>职业技能</b>用职业点，其他技能用兴趣点；职业点用完会自动占用兴趣点。
        <div class="muted">单项最高 ${CAP}（信用评级例外，要在 ${o.credit[0]}–${o.credit[1]}）。拿不准就点下面的按钮。</div></div>
      <div class="row" style="margin-bottom:8px">
        <button class="primary" data-act="skills-auto">一键推荐分配</button>
        <button data-act="skills-clear">清空重来</button>
        <input id="w-filter" placeholder="搜索技能" value="${wesc(W.filter)}" style="flex:1;min-width:100px">
      </div>
      <h3 style="margin:10px 0 2px">职业技能</h3>
      ${occDefs.map((d, i) => skillRow(d, i)).join('')}
      <h3 style="margin:14px 0 2px">其他技能（兴趣）</h3>
      ${others.map((d, i) => skillRow(d, occDefs.length + i)).join('')}
      <div class="card" style="margin-top:12px"><b>自定义技能</b>（比如“艺术/手艺”想写成“摄影”）
        <div class="row" style="margin-top:6px"><input id="w-cname" placeholder="技能名" style="flex:1"><input id="w-cbase" type="number" value="1" min="0" max="50">
        <button data-act="custom-add">添加</button></div></div>
      <div id="s2err" class="errs"></div><div id="s2warn" class="warn"></div>` + navBar('下一步：确认 →');
  }
  function refreshSkills() {
    const p = pools();
    const a = document.getElementById('pool-occ');
    const b = document.getElementById('pool-int');
    a.className = p.occLeft < 0 ? 'neg' : '';
    b.className = p.intLeft < 0 ? 'neg' : '';
    a.innerHTML = `<small>职业点剩余</small><br><b>${p.occLeft}</b> / ${p.occTotal}`;
    b.innerHTML = `<small>兴趣点剩余</small><br><b>${p.intLeft}</b> / ${p.intTotal}`;
    root().querySelectorAll('.srow').forEach((row) => {
      const n = W.list[Number(row.dataset.i)];
      const def = skillDef(n);
      const base = baseOf(def, fin());
      const add = W.adds[n] || 0;
      const f = base + add;
      row.querySelector('.sadd').value = add;
      row.querySelector('.sf').textContent = f;
      row.classList.toggle('over', n !== '信用评级' && add > 0 && f > CAP);
      row.style.display = !W.filter || n.includes(W.filter) ? '' : 'none';
    });
    const { errs, warns } = skillErrors();
    document.getElementById('s2err').innerHTML = errs.map(wesc).join('<br>');
    document.getElementById('s2warn').innerHTML = warns.map(wesc).join('<br>');
    document.getElementById('next').disabled = errs.length > 0;
  }

  function step3() {
    const o = occ();
    const st = fin();
    const { db, build } = dbBuild(st.str + st.siz);
    const top = allSkills().filter((s) => s.n !== '克苏鲁神话')
      .map((s) => [s.n, baseOf(s, st) + (W.adds[s.n] || 0)]).sort((a, b) => b[1] - a[1]).slice(0, 10);
    const bs = W.story;
    const fld = (k, label, ph) => `<label>${label}</label><textarea data-bs="${k}" rows="2" maxlength="300" placeholder="${ph}">${wesc(bs[k] || '')}</textarea>`;
    return header() + `
      <div class="card"><h3>${wesc(W.name)}（${wesc(o.n)}，${W.age}岁）</h3>
        <div>${R.stats.map((s) => `${s.n} <b>${st[s.k]}</b>`).join('　')}</div>
        <div class="muted" style="margin-top:6px">生命 ${Math.floor((st.con + st.siz) / 10)}　魔法 ${Math.floor(st.pow / 5)}　理智 ${st.pow}　幸运 ${W.luck}　伤害加值 ${db}　体格 ${build}　移动 ${movFinal(st)}</div>
        <div style="margin-top:6px">最高技能：${top.map(([n, v]) => `${wesc(n)} ${v}`).join('、')}</div></div>
      <div class="card"><b>背景故事（选填，一句话就行，给 KP 一点可用的钩子）</b>
        ${fld('story', '角色是谁、为什么会卷进这些事', '例如：波士顿晨报的跑腿记者，想靠一篇大稿子翻身')}
        ${fld('beliefs', '信念', '例如：相信一切怪事背后都有人为原因')}
        ${fld('people', '重要的人', '例如：住在灰岬镇的妹妹')}
        ${fld('treasures', '珍视之物', '例如：父亲留下的旧怀表')}
        ${fld('traits', '特质', '例如：好奇、爱说话、怕黑')}
      </div>` + navBar('✓ 完成，创建角色');
  }

  // ---------- 完成 ----------
  function buildChar() {
    const st = fin();
    const o = occ();
    const { db, build } = dbBuild(st.str + st.siz);
    const skills = {};
    for (const def of allSkills()) {
      if (def.n === '克苏鲁神话') continue;
      skills[def.n] = Math.min(99, baseOf(def, st) + (W.adds[def.n] || 0));
    }
    const hp = Math.floor((st.con + st.siz) / 10);
    const mp = Math.floor(st.pow / 5);
    return {
      name: W.name.trim(), occupation: o.n, age: W.age, stats: { ...st }, skills,
      hp: { cur: hp, max: hp }, mp: { cur: mp, max: mp },
      san: { cur: st.pow, start: st.pow }, luck: { cur: W.luck, start: W.luck },
      build, db, mov: movFinal(st), backstory: { ...W.story }, notes: '', inventory: '',
    };
  }

  // ---------- 事件 ----------
  let bound = false;
  function bind() {
    if (bound) return;
    bound = true;
    const r = root();

    r.addEventListener('click', (ev) => {
      const t = ev.target.closest('[data-act]');
      if (!t || !W) return;
      const act = t.dataset.act;
      if (act === 'cancel') return close();
      if (act === 'back') { W.step--; return render(); }
      if (act === 'next') {
        if (W.step === 0) {
          if (W.ageAt !== W.age) { W.ageAdj = {}; W.eduGain = 0; W.eduDone = false; W.eduLog = []; W.ageAt = W.age; }
          if (W.age <= 19 && !W.luckAged) { W.luck = Math.max(W.luck, rollLuck()); W.luckAged = true; }
        }
        if (W.step === 3) { const c = buildChar(); close(); return onDone(c); }
        W.step++;
        return render();
      }
      if (act === 'occ') { W.occ = t.dataset.id; W.adds = {}; return render(); }
      if (act === 'auto-all') {
        autoStats();
        W.ageAdj = {}; W.eduGain = 0; W.eduDone = false; W.eduLog = []; W.ageAt = W.age;
        if (W.age <= 19 && !W.luckAged) { W.luck = Math.max(W.luck, rollLuck()); W.luckAged = true; }
        applyAgeAuto();
        if (ageRule(W.age).checks > 0) applyEduRoll();
        autoSkills(); W.step = 3; return render();
      }
      if (act === 'age-adj') {
        const k = t.dataset.k;
        const r = ageRule(W.age);
        const used = sum(r.from.map((x) => W.ageAdj[x] || 0));
        const d = Number(t.dataset.d);
        const next = Math.max(0, Math.min((W.ageAdj[k] || 0) + d, W.stats[k] - 1, (W.ageAdj[k] || 0) + (r.deduct - used)));
        W.ageAdj[k] = next;
        return refreshStats();
      }
      if (act === 'age-auto') { applyAgeAuto(); return refreshStats(); }
      if (act === 'edu-roll') { applyEduRoll(); return refreshStats(); }
      if (act === 'stats-auto') { autoStats(); W.ageAdj = {}; W.eduGain = 0; W.eduDone = false; W.eduLog = []; return render(); }
      if (act === 'stats-random') { randomStats(); W.ageAdj = {}; W.eduGain = 0; W.eduDone = false; W.eduLog = []; return render(); }
      if (act === 'skills-auto') { autoSkills(); return refreshSkills(); }
      if (act === 'skills-clear') { W.adds = {}; return refreshSkills(); }
      if (act === 'inc' || act === 'dec') {
        const n = W.list[Number(t.dataset.i)];
        const cur = W.adds[n] || 0;
        W.adds[n] = Math.max(0, cur + (act === 'inc' ? 5 : -5));
        return refreshSkills();
      }
      if (act === 'custom-add') {
        const n = document.getElementById('w-cname').value.trim().slice(0, 30);
        const b = Math.max(0, Math.min(50, Number(document.getElementById('w-cbase').value) || 1));
        if (!n || allSkills().some((s) => s.n === n)) return;
        W.custom.push({ n, b });
        return render();
      }
    });

    r.addEventListener('input', (ev) => {
      if (!W) return;
      const t = ev.target;
      if (t.id === 'w-name') { W.name = t.value; refreshStep0(); }
      else if (t.id === 'w-age') { W.age = Number(t.value) || 0; refreshStep0(); }
      else if (t.id === 'w-filter') { W.filter = t.value.trim(); refreshSkills(); }
      else if (t.dataset && t.dataset.bs) W.story[t.dataset.bs] = t.value;
    });

    r.addEventListener('change', (ev) => {
      if (!W) return;
      const t = ev.target;
      if (t.dataset && t.dataset.stat !== undefined) {
        W.stats[t.dataset.stat] = Number(t.value) || undefined;
        W.ageAdj = {}; W.eduGain = 0; W.eduDone = false; W.eduLog = [];
        refreshStats();
      } else if (t.classList.contains('sadd')) {
        const n = W.list[Number(t.dataset.i)];
        W.adds[n] = Math.max(0, Math.round(Number(t.value) || 0));
        refreshSkills();
      }
    });
  }

  return { open };
})();
