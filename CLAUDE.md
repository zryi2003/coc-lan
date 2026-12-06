@AGENTS.md

# CLAUDE.md

Claude-specific notes. Everything shared with other agents lives in `AGENTS.md` (imported above); read it first.

## Working style

- For any change touching more than one file, outline the plan briefly before editing, then keep a task list and tick items off as you go.
- Prefer editing existing files over creating new ones. Do not add runtime dependencies or a build step without asking the owner.
- Keep UI strings in Simplified Chinese; write code, commit messages, and PR descriptions in English.
- Before declaring a task done: `npm test` passes, and for UI work you have looked at the result in a phone-sized and a desktop-sized browser viewport with no console errors.
- When a request is ambiguous about game rules, state the assumption and flag it in the PR/commit body so the owner can check it against the rulebook. Never invent rules text; use data only.
- Never commit `node_modules/`, `data/`, or `config.json` (already in `.gitignore`).

## Useful starting points

- Add a WebSocket message: handle it in `handle()` in `server.js`, send it from `public/app.js`, and add a case to `test/smoke.js`.
- Change visibility or redaction: `visible()` and `snapshotFor()` in `server.js`, plus `publicChar()` in `lib/char.js`. Add a regression assertion.
- Change AI Keeper behavior: `lib/aikp.js` (prompt, tag parser) and `execActions()`/`runLLM()` in `server.js`.
- Change character creation: `public/wizard.js`; rules data in `lib/rules.js`; server-side validation in `lib/char.js`.
