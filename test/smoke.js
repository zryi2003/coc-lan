'use strict';
// 端到端冒烟测试：起一个假的 OpenAI 兼容 LLM 服务器 + 真服务器 + 两个 WebSocket 客户端。
// 运行：npm test
const http = require('http');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { once } = require('events');
const WebSocket = require('ws');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coc-test-'));
process.env.DATA_DIR = dataDir;
process.env.KP_KEY = 'testkey';
const { server } = require('../server');

let pass = 0;
function ok(cond, msg) {
  if (!cond) { console.error('✗ 失败：' + msg); process.exit(1); }
  pass++;
  console.log('✓ ' + msg);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 假 LLM ----
let llmCalls = 0;
let lastAuth = '';
const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    llmCalls++;
    lastAuth = req.headers.authorization || '';
    const j = JSON.parse(body);
    const user = j.messages[1].content;
    const reply = user.includes('已经结算')
      ? '你借着火光看清了地板上的湿脚印，一路通向地下室的门。门后传来轻轻的敲击声。你们怎么做？'
      : '玄关里一片漆黑，雨声盖过了一切。你觉得墙角有什么东西在动。\n[[CHECK 林恩|侦查]]';
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: reply } }] }));
  });
});

function client() {
  const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
  const msgs = [];
  ws.on('message', (d) => msgs.push(JSON.parse(d.toString())));
  ws.sendJ = (m) => ws.send(JSON.stringify(m));
  ws.msgs = msgs;
  return ws;
}
const find = (ws, pred) => ws.msgs.find(pred);
const logs = (ws) => ws.msgs.filter((m) => m.t === 'log').map((m) => m.entry);

(async () => {
  fake.listen(0);
  await once(fake, 'listening');
  server.listen(0);
  await once(server, 'listening');

  const kp = client();
  const al = client();
  await Promise.all([once(kp, 'open'), once(al, 'open')]);

  kp.sendJ({ t: 'hello', kpKey: 'testkey' });
  al.sendJ({ t: 'hello', name: '小林' });
  await sleep(200);
  ok(find(kp, (m) => m.t === 'welcome' && m.isKP), 'KP 凭密钥进入');
  const w = find(al, (m) => m.t === 'welcome');
  ok(w && !w.isKP && w.token, '玩家加入并拿到 token');

  // 角色卡
  const char = {
    name: '林恩', occupation: '记者', age: 28,
    stats: { str: 50, con: 60, siz: 60, dex: 60, app: 70, int: 80, pow: 50, edu: 80 },
    skills: { 侦查: 60, 图书馆使用: 70, 心理学: 45, 闪避: 30 },
    hp: { cur: 12, max: 12 }, mp: { cur: 10, max: 10 }, san: { cur: 50, start: 50 }, luck: { cur: 55, start: 55 },
  };
  al.sendJ({ t: 'saveChar', char });
  await sleep(200);
  const st = () => al.msgs.filter((m) => m.t === 'state').pop();
  ok(st().players[0].char.skills['侦查'] === 60, '角色卡保存成功');

  // 非 KP 不能用 KP 功能
  al.sendJ({ t: 'kpSay', text: 'hack' });
  await sleep(150);
  ok(al.msgs.some((m) => m.t === 'toast' && m.level === 'error'), '玩家无法使用 KP 功能');

  // 玩家检定
  al.sendJ({ t: 'roll', kind: 'skill', skill: '侦查', bonus: 0 });
  al.sendJ({ t: 'roll', kind: 'expr', expr: '2d6+1' });
  al.sendJ({ t: 'roll', kind: 'san', loss: '0/1d6' });
  await sleep(300);
  const L = logs(al);
  const roll = L.find((e) => e.kind === 'roll');
  ok(roll && roll.value >= 1 && roll.value <= 100 && roll.target === 60, '技能检定写入日志');
  ok(L.some((e) => e.kind === 'dice' && e.total >= 3 && e.total <= 13), '骰子表达式有效');
  const san = L.find((e) => e.kind === 'san');
  ok(san && san.after === 50 - san.loss, '理智检定扣除理智');

  // 密语与暗骰对其他人不可见
  kp.sendJ({ t: 'kpRoll', pid: w.pid, skill: '心理学', secret: true });
  kp.sendJ({ t: 'kpSay', text: '只有你听见了脚步声', to: w.pid });
  await sleep(300);
  ok(logs(kp).some((e) => e.secret), 'KP 看得到暗骰');
  ok(!logs(al).some((e) => e.secret), '玩家看不到暗骰');
  ok(logs(al).some((e) => e.whisper && e.to === w.pid), '被密语的玩家收到密语');

  // 公开状态里不能泄露 API Key，也不能给别人看技能
  kp.sendJ({
    t: 'kpLLMConfig',
    cfg: { type: 'openai', baseUrl: `http://127.0.0.1:${fake.address().port}/v1`, model: 'fake', apiKey: 'sk-secret' },
  });
  await sleep(200);
  ok(!JSON.stringify(al.msgs).includes('sk-secret') && !JSON.stringify(kp.msgs).includes('sk-secret'), 'API Key 不会广播');

  // 第二个玩家看不到别人的详细卡
  const bob = client();
  await once(bob, 'open');
  bob.sendJ({ t: 'hello', name: '阿杰' });
  await sleep(200);
  const bobState = bob.msgs.filter((m) => m.t === 'state').pop();
  const other = bobState.players.find((p) => p.name === '小林');
  ok(other.char && !other.char.skills && !other.char.san, '其他玩家看不到你的技能/理智');

  // AI-KP：玩家说话 → AI 叙述 + 自动检定 → AI 根据结果继续
  kp.sendJ({ t: 'kpMode', mode: 'llm' });
  await sleep(100);
  al.sendJ({ t: 'chat', text: '我推开门，举着煤油灯往里看。' });
  await sleep(6500);
  const L2 = logs(al);
  const narr = L2.filter((e) => e.kind === 'narration' && e.via === 'llm');
  ok(narr.length === 2, `AI-KP 叙述了两段（实际 ${narr.length}）`);
  const aiRoll = L2.find((e) => e.kind === 'roll' && e.via === 'llm');
  ok(aiRoll && aiRoll.skill === '侦查' && aiRoll.who === '林恩', 'AI-KP 的检定标签被服务器执行');
  ok(!narr.some((e) => e.text.includes('[[')), '标签没有出现在玩家可见文本里');
  ok(llmCalls === 2, `LLM 被调用 2 次（实际 ${llmCalls}）`);
  ok(lastAuth === 'Bearer sk-secret', 'Authorization 头正确');

  // 场外消息不触发 AI
  al.sendJ({ t: 'chat', text: '// 我去倒杯水' });
  await sleep(3200);
  ok(llmCalls === 2, '场外消息不会触发 AI');

  console.log(`\n全部通过（${pass} 项）`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
