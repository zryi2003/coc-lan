# AGENTS.md

Guidance for AI coding agents (and humans) working in this repository.

## Project

**coc-lan** is an unofficial, LAN-only web app for playing *Call of Cthulhu* (7th edition) with friends.
One person runs the server on their computer; everyone else joins from a phone or laptop browser on the same network.
No internet, accounts, or cloud services are required (except the optional AI Keeper, which calls an LLM API).

This is a hobby project for a small friend group. It is **developed entirely by AI agents**; the human owner sets direction and playtests.
Optimize for: works on a phone, easy for newcomers, simple to run (`node server.js`), small and readable code.

Not affiliated with or endorsed by Chaosium Inc.

## Tech stack

- Node.js >= 18 (CommonJS), Express 4, `ws` for WebSocket. Only two runtime dependencies; ask before adding more.
- Frontend: plain HTML/CSS/vanilla JS in `public/`. **No build step, no framework, no CDN.** The app must work fully offline on a LAN.
- State: in memory, persisted to `data/state.json` (debounced). LLM settings in `data/llm.json` (mode 0600).
- UI language is Simplified Chinese. Keep all user-facing strings in Chinese. Code identifiers are English; existing comments are mostly Chinese, so match the surrounding file.

## Commands

```bash
npm install        # install dependencies
npm start          # run the server (default port 3000)
npm test           # end-to-end smoke test (fake LLM server + 3 WebSocket clients)
```

Environment variables: `PORT`, `KP_KEY` (fixed KP passphrase; otherwise random per start), `DATA_DIR`,
`LLM_TYPE` (`openai` | `anthropic`), `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY`. Optional `config.json` (see `config.example.json`).

## Layout

```
server.js            HTTP + WebSocket server, game state, roll/SAN/HP logic, AI-KP loop
lib/dice.js          Dice expressions, d100 with bonus/penalty dice, skill levels, SAN checks (uses crypto.randomInt)
lib/char.js          Character sanitizing, public (redacted) view, skill/stat lookup by name
lib/rules.js         Rules DATA only: stats, skill base values, occupation templates, quick-fire array
lib/llm.js           LLM client: OpenAI-compatible /chat/completions and Anthropic /v1/messages (global fetch)
lib/aikp.js          AI Keeper prompt building and action-tag parsing
public/index.html    Single page shell
public/app.js        Connection, log, character sheet, party, KP panel
public/wizard.js     4-step guided character creation
public/style.css     Mobile-first dark theme
scenarios/           Original sample scenario(s) as Markdown
test/smoke.js        End-to-end test
data/                Runtime data (gitignored)
```

## Architecture notes

- **Server is authoritative** for all dice rolls, SAN loss, and HP changes. Clients only send intents.
- **Transport:** one WebSocket per client, JSON messages `{ t: <type>, ... }`.
  - Client to server: `hello, chat, roll (kind: expr|skill|san), saveChar, adjust, skill, skillDel, notes, kpSay, kpRoll, kpMode, kpScenario, kpLoadSample, kpLLMConfig, kpLLMTest, kpDraft, kpNow, kpClearLog, kpRemove`.
  - Server to client: `need, welcome, kicked, state, logs, log, draft, toast`.
  - `state` is a per-client snapshot (full resend on change); log entries are streamed incrementally (`log`) after an initial `logs`.
- **Roles:** players identify by a token stored in `localStorage`. KP is anyone who presents the KP key (`/?kp=KEY`). There is no real auth; it is a trusted LAN.
- **Visibility rules (must not regress):**
  - Log entries with `secret: true` are KP-only. Entries with `to: <pid>` are visible only to KP and that player.
  - Other players only receive `publicChar()` (name, occupation, age, HP). Full sheets go to the owner and KP only.
  - The LLM API key is never included in any snapshot (`llmPublic()` exposes `hasKey` only).
- **AI Keeper:** in `llm` mode, a player message (not starting with `//`) schedules a debounced LLM call. The model may emit tags
  `[[CHECK name|skill|bonus|secret]]`, `[[SAN name|success/fail]]`, `[[HP name|delta]]`. The server strips tags from visible text,
  executes them, logs the results, and calls the model again (max 3 iterations) so it can narrate the outcome. Keep the tag grammar in sync between `lib/aikp.js` (prompt + parser) and `server.js` (`execActions`).
- **Character wizard:** `W.stats` holds the raw quick-fire assignment; **always use `fin()`** for final stats (age deductions and EDU improvement are applied there). Skill points: occupation pool first, overflow spills into the interest pool. Creation cap is 75 per skill (Credit Rating excepted; Own Language may start above 75 from EDU if no points are added).
- **Frontend re-render safety:** the sheet and KP panel skip re-rendering while an input inside them has focus (`focusedIn`) and re-render on blur. Preserve this when editing those views, and escape all user text with `esc()`.

## Conventions

- Keep it dependency-light and readable. Prefer small functions over abstractions. No TypeScript/bundler unless the owner asks.
- Validate and clamp everything that arrives over WebSocket (see `lib/char.js` helpers `num`/`str`). Never trust client values.
- Skills and stats are keyed by their Chinese display names (e.g. `侦查`). Do not rename keys without a migration for saved `data/state.json`.
- Commit messages: short imperative subject (`Add scene image panel`), optional body explaining why. Small, focused commits.
- Agent-authored commits should keep the `Co-Authored-By` trailer provided by the tooling.

## Testing and verification

- Run `npm test` before every commit. Add or extend assertions in `test/smoke.js` when changing protocol, visibility rules, or AI-KP behavior.
- For UI changes, verify in a real browser (e.g. headless Chromium via Playwright): one phone-sized viewport (~390x800) and one desktop viewport (~1200x850), and check the console for errors. Walk through the wizard end to end after touching `wizard.js`.
- Dice changes: sanity-check distributions over many rolls (success levels, fumble thresholds, bonus/penalty dice).

## Content and legal rules

- **Do not paste or paraphrase-at-length text from the Call of Cthulhu rulebooks or other copyrighted sources.**
  `lib/rules.js` is data only (names, numbers, formulas). Occupation templates are simplified recommendations until the owner supplies verified data.
- If the owner provides rulebook material, extract only game data (skill lists, point formulas, credit rating ranges) into `lib/rules.js`.
- Scenarios in `scenarios/` must be original.
- Keep the "unofficial / not affiliated with Chaosium" notice in the README.

## Security notes

- The server binds to `0.0.0.0` for LAN use. Do not add features that expose the host machine (file access, shell, arbitrary URL fetch from client input).
- LLM requests go only to the base URL configured by the KP. Never log API keys.

## Roadmap (owner-approved direction)

1. Verified occupation data (owner will supply rulebook data; see content rules).
2. Scene image panel: KP sets an image shown to all players.
3. Pressure clocks: KP-controlled progress bars (for example "the Gatekeeper approaches, 2/3").
4. Minimal combat helper: DEX initiative order, attack/dodge/fight-back buttons, weapon damage presets; KP applies results.
5. Non-goals for now: full automated combat, grid maps with tokens, user accounts, cloud hosting.
