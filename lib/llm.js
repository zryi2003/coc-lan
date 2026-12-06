'use strict';
// 标准 LLM 接口封装：OpenAI 兼容（/chat/completions）和 Anthropic（/v1/messages）。
// 只用 Node 18+ 自带的 fetch，不需要额外依赖。

const DEFAULT_BASE = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com',
};

function normalize(cfg) {
  const type = cfg.type === 'anthropic' ? 'anthropic' : 'openai';
  const base = String(cfg.baseUrl || DEFAULT_BASE[type]).trim().replace(/\/+$/, '');
  return { type, base, apiKey: cfg.apiKey || '', model: cfg.model || '' };
}

async function post(url, headers, body, signal) {
  const res = await fetch(url, {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { res, text };
}

/** 单轮调用：一段 system + 一条 user，返回文本 */
async function chat(cfgIn, system, userText, opts = {}) {
  const cfg = normalize(cfgIn);
  if (!cfg.model) throw new Error('还没有填写模型名');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs || 120000);
  const maxTokens = opts.maxTokens || 1000;
  try {
    if (cfg.type === 'anthropic') {
      const url = /\/v1$/.test(cfg.base) ? cfg.base + '/messages' : cfg.base + '/v1/messages';
      const { res, text } = await post(
        url,
        { 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01' },
        { model: cfg.model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: userText }] },
        ctrl.signal,
      );
      if (!res.ok) throw new Error(`接口返回 ${res.status}：${text.slice(0, 300)}`);
      const data = JSON.parse(text);
      return (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
    }

    const url = cfg.base + '/chat/completions';
    const headers = cfg.apiKey ? { authorization: 'Bearer ' + cfg.apiKey } : {};
    const body = {
      model: cfg.model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: userText },
      ],
      max_tokens: maxTokens,
      temperature: opts.temperature ?? 0.8,
    };
    // 不同厂商对参数的兼容性不一样，遇到明确的参数报错就去掉/改名重试
    for (let attempt = 0; attempt < 3; attempt++) {
      const { res, text } = await post(url, headers, body, ctrl.signal);
      if (res.ok) {
        const data = JSON.parse(text);
        return String(data.choices?.[0]?.message?.content ?? '').trim();
      }
      if (res.status === 400 && /max_completion_tokens/.test(text) && body.max_tokens) {
        body.max_completion_tokens = body.max_tokens;
        delete body.max_tokens;
        continue;
      }
      if (res.status === 400 && /temperature/.test(text) && 'temperature' in body) {
        delete body.temperature;
        continue;
      }
      throw new Error(`接口返回 ${res.status}：${text.slice(0, 300)}`);
    }
    throw new Error('接口参数不兼容，请检查模型名和接口类型');
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('请求超时（120秒）');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { chat };
