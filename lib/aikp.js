'use strict';
// AI-KP 的提示词构造与“动作标签”解析。
// AI 在回复里写 [[CHECK 角色|技能|奖励骰|secret]]、[[SAN 角色|0/1d6]]、[[HP 角色|-2]]，
// 服务器负责真正掷骰和改数值，再把结果写回日志，AI 在下一轮据此继续叙述。
const { LEVEL_LABEL } = require('./dice');

const SYSTEM_PROMPT = `你是《克苏鲁的呼唤》第7版的守秘人（KP），正在局域网里带几位朋友玩一场约3小时的短团。玩家大多是新手。

【叙述风格】
- 每次回复 2–6 句，中文，场景感强但简洁；用细节、暗示和未知制造恐怖，不要堆砌血腥。
- 绝不替玩家的角色说话、行动或做决定。结尾给出情境，让玩家决定下一步（可以隐含选项，不必列清单）。
- 如果玩家消息以「（场外）」标记，那是玩家在闲聊，除非在问规则，否则不用回应。
- 不要使用 markdown 标题或列表，不要解释你是AI，不要透露剧本里的KP专属信息，直到调查员发现它。

【推进节奏】
- 目标：约 3 小时内走完「调查 → 集齐关键物品/线索 → 高潮对抗/逃离 → 结局」。玩家卡住或拖沓时，主动给出新线索、新事件或压力。
- 关键线索不要放在需要掷骰的门后面；掷骰失败应带来「代价」（时间、噪音、受伤、理智）而不是剧情停滞。
- 只在结果有风险或不确定时才要求检定，能直接叙述的就直接叙述。

【动作标签】服务器会自动执行并把结果写回，格式严格如下，可放在回复末尾，每次回复最多 2 个：
- [[CHECK 角色名|技能名]] 让该角色做技能检定。可选第3项为奖励/惩罚骰数量（1 或 -1），第4项写 secret 表示暗骰。例：[[CHECK 林恩|侦查|1]]。
- [[SAN 角色名|成功损失/失败损失]] 理智检定。例：[[SAN 林恩|0/1d6]]。
- [[HP 角色名|-2]] 增减生命值（受伤为负数，治疗为正数）。
发出 CHECK 或 SAN 标签后，不要自己编造结果，也不要继续写后续剧情，等下一条消息里出现结算结果再继续。
角色名必须与下方「调查员」列表里的名字完全一致，技能名必须是该角色卡上有的技能。`;

function charLine(p) {
  const c = p.char;
  if (!c) return `- ${p.name}（玩家，尚未创建角色）`;
  const top = Object.entries(c.skills)
    .filter(([, v]) => v >= 40)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([k, v]) => `${k}${v}`)
    .join(' ');
  return `- ${c.name}（${c.occupation || '调查员'}，${c.age}岁）｜HP ${c.hp.cur}/${c.hp.max} SAN ${c.san.cur} MP ${c.mp.cur} 幸运 ${c.luck.cur}｜较高技能：${top || '无'}`
    + (c.backstory?.story ? `｜背景：${c.backstory.story}` : '');
}

function buildSystem(state) {
  const players = Object.values(state.players);
  let s = SYSTEM_PROMPT;
  s += '\n\n【调查员】\n' + (players.length ? players.map(charLine).join('\n') : '（还没有玩家加入）');
  s += '\n\n【剧本 / KP 笔记】\n' + (state.scenario?.trim() || '（KP 还没有提供剧本。请你自行设计一个适合新手的1920年代短篇恐怖调查，并保持前后一致。）');
  return s;
}

function entryLine(e) {
  const lv = (x) => LEVEL_LABEL[x] || x;
  switch (e.kind) {
    case 'chat': return `${e.ooc ? '（场外）' : ''}${e.who}：${e.text}`;
    case 'narration': return `KP：${e.text}`;
    case 'npc': return `NPC ${e.who}：${e.text}`;
    case 'roll': {
      const b = e.bonus > 0 ? `（奖励骰×${e.bonus}）` : e.bonus < 0 ? `（惩罚骰×${-e.bonus}）` : '';
      return `【${e.secret ? '暗骰' : '检定'}】${e.who} ${e.skill}(${e.target})${b} 掷出 ${e.value} → ${lv(e.level)}`;
    }
    case 'san':
      return `【理智检定】${e.who} 理智${e.target} 掷出 ${e.value} → ${lv(e.level)}，损失 ${e.loss}（${e.lossExpr}），理智现为 ${e.after}`;
    case 'dice': return `【掷骰】${e.who} ${e.expr} = ${e.total}`;
    case 'system': return `【系统】${e.text}`;
    default: return null;
  }
}

function buildUser(state, note = '') {
  const lines = state.log.slice(-40).map(entryLine).filter(Boolean);
  let s = lines.length
    ? '以下是到目前为止的对话记录（越靠后越新）：\n\n' + lines.join('\n')
    : '团刚刚开始，还没有任何记录。请用一段开场白引入场景，然后让调查员们自我介绍或开始行动。';
  s += '\n\n现在轮到你（KP）。' + note;
  return s;
}

const TAG_RE = /\[\[\s*(CHECK|SAN|HP)\s+([^\]]*?)\s*\]\]/gi;

/** 把回复拆成「给玩家看的叙述」和「要执行的动作」 */
function parseActions(text) {
  const actions = [];
  const clean = String(text || '')
    .replace(TAG_RE, (_, kind, args) => {
      actions.push({ kind: kind.toUpperCase(), args: args.split('|').map((x) => x.trim()) });
      return '';
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { clean, actions };
}

module.exports = { buildSystem, buildUser, parseActions, entryLine };
