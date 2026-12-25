import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Point the host half at a throwaway DSH_HOME before importing it.
const home = mkdtempSync(join(tmpdir(), 'dsh-subagent-picker-test-'));
process.env.DSH_HOME = home;
const { apply } = await import('../src/host.js');

test.after(() => rmSync(home, { recursive: true, force: true }));

function setState(sessions) {
  writeFileSync(join(home, 'subagent-picker.json'), JSON.stringify({ sessions }), 'utf8');
}

function load(toolNames = ['subagent_codex', 'subagent_claude_code', 'subagent', 'subagent_fork', 'bash', 'ask_user_question']) {
  const sections = [];
  const guards = [];
  const routes = [];
  const cleanups = [];
  const tools = {
    guard(callback) {
      guards.push(callback);
      return () => {};
    },
    getAll() {
      return toolNames.map((name) => ({ name }));
    },
    get(name) {
      return toolNames.includes(name) ? { name } : undefined;
    },
  };
  const ctx = {
    get(name) {
      if (name === 'systemPrompt') {
        return {
          section(section) {
            sections.push(section);
            return () => {};
          },
        };
      }
      if (name === 'tools') return tools;
      if (name === 'webServer') {
        return {
          register(route) {
            routes.push(route);
            return () => {};
          },
        };
      }
      return undefined;
    },
    effect(fn) {
      cleanups.push(fn);
    },
    on() {},
  };
  apply(ctx);
  assert.equal(sections.length, 1, 'prompt section registered');
  assert.equal(guards.length, 1, 'tool guard registered');
  assert.equal(routes.length, 1, 'HTTP route registered');
  assert.equal(routes[0].path, '/dsh-subagent-picker/api');
  const text = (sessionId) => sections[0].text({ session: { id: sessionId } });
  const guard = (toolName, sessionId) => guards[0]({ name: toolName, agent: { id: sessionId } });
  const route = routes[0];
  // Drive the real HTTP route handler with a minimal local request/response.
  const callApi = (body) =>
    new Promise((resolve, reject) => {
      const payload = JSON.stringify(body);
      const listeners = {};
      const req = {
        method: 'POST',
        headers: { host: '127.0.0.1:55838', 'content-type': 'application/json' },
        socket: { remoteAddress: '127.0.0.1' },
        on(event, callback) {
          listeners[event] = callback;
          if (event === 'end') {
            queueMicrotask(() => {
              try {
                if (listeners.data) listeners.data(Buffer.from(payload));
                if (listeners.end) listeners.end();
              } catch (err) {
                reject(err);
              }
            });
          }
          return req;
        },
        destroy() {},
      };
      const res = {
        statusCode: 200,
        writeHead(code) {
          this.statusCode = code;
        },
        end(raw) {
          try {
            resolve({ status: this.statusCode, body: JSON.parse(raw) });
          } catch (err) {
            reject(err);
          }
        },
      };
      Promise.resolve(route.handler(req, res)).catch(reject);
    });
  const api = async (body) => (await callApi(body)).body;
  return {
    sections,
    guards,
    text,
    guard,
    route,
    api,
    alive: (sessionId) => api({ op: 'alive', sessionId }),
    bye: (sessionId) => api({ op: 'bye', sessionId }),
  };
}

test('auto mode leaves the prompt and tools untouched', () => {
  setState({});
  const plugin = load();
  assert.equal(plugin.text('s-auto'), '');
  assert.equal(plugin.guard('subagent_codex', 's-auto'), undefined);
  assert.equal(plugin.guard('bash', 's-auto'), undefined);
});

test('off mode injects a stop directive and blocks every delegating tool', async () => {
  setState({ 's-off': 'off' });
  const plugin = load();
  // No picker heartbeat yet: the stored mode is not enforced.
  assert.equal(plugin.text('s-off'), '');
  assert.equal(plugin.guard('subagent', 's-off'), undefined);
  assert.equal((await plugin.alive('s-off')).ok, true);
  const directive = plugin.text('s-off');
  assert.match(directive, /子智能体已由用户关闭/);
  assert.match(directive, /不要调用 subagent/);
  for (const tool of ['subagent', 'subagent_fork', 'subagent_codex', 'subagent_claude_code', 'workflow']) {
    const denial = plugin.guard(tool, 's-off');
    assert.equal(typeof denial, 'string', `${tool} must be blocked`);
    assert.match(denial, /子智能体已被用户关闭/);
    assert.ok(denial.includes(tool));
  }
  assert.equal(plugin.guard('bash', 's-off'), undefined);
  assert.equal(plugin.guard('read_file', 's-off'), undefined);
  assert.equal(plugin.guard('ask_user_question', 's-off'), undefined);
  // Calls without an agent (cron, internal API) are never blocked.
  assert.equal(plugin.guards[0]({ name: 'subagent' }), undefined);
});

test('codex mode forces subagent_codex and denies other tools', async () => {
  setState({ 's-codex': 'codex' });
  const plugin = load();
  assert.equal((await plugin.alive('s-codex')).ok, true);
  const directive = plugin.text('s-codex');
  assert.match(directive, /Codex 子智能体/);
  assert.ok(directive.includes('subagent_codex'));
  assert.equal(plugin.guard('subagent_codex', 's-codex'), undefined);
  assert.equal(plugin.guard('ask_user_question', 's-codex'), undefined);
  for (const tool of ['subagent', 'subagent_fork', 'subagent_claude_code', 'bash', 'read_file']) {
    const denial = plugin.guard(tool, 's-codex');
    assert.equal(typeof denial, 'string', `${tool} must be blocked`);
    assert.match(denial, /主智能体不能调用/);
    assert.ok(denial.includes('subagent_codex'));
  }
});

test('claude mode forces subagent_claude_code and denies other tools', async () => {
  setState({ 's-claude': 'claude' });
  const plugin = load();
  assert.equal((await plugin.alive('s-claude')).ok, true);
  const directive = plugin.text('s-claude');
  assert.match(directive, /Claude Code 子智能体/);
  assert.ok(directive.includes('subagent_claude_code'));
  assert.equal(plugin.guard('subagent_claude_code', 's-claude'), undefined);
  assert.equal(plugin.guard('ask_user_question', 's-claude'), undefined);
  for (const tool of ['subagent', 'subagent_fork', 'subagent_codex', 'bash']) {
    const denial = plugin.guard(tool, 's-claude');
    assert.equal(typeof denial, 'string', `${tool} must be blocked`);
    assert.ok(denial.includes('subagent_claude_code'));
  }
});

test('forced mode does not lock the model out when the chosen tool is unavailable', async () => {
  setState({ 's-codex': 'codex' });
  const plugin = load(['bash', 'ask_user_question']);
  assert.equal((await plugin.alive('s-codex')).ok, true);
  assert.match(plugin.text('s-codex'), /若 `subagent_codex` 工具不可用或启动失败，如实告诉用户/);
  // The prompt still asks the model to report the failure; the guard steps
  // aside so a broken subagent installation cannot brick the session.
  assert.equal(plugin.guard('bash', 's-codex'), undefined);
  assert.equal(plugin.guard('subagent', 's-codex'), undefined);
});

test('unknown sessions and modes fall back to auto', async () => {
  setState({ 's-bad': 'bogus' });
  const plugin = load();
  await plugin.alive('s-unknown');
  await plugin.alive('s-bad');
  assert.equal(plugin.text('s-unknown'), '');
  assert.equal(plugin.text('s-bad'), '');
  assert.equal(plugin.guard('subagent_codex', 's-unknown'), undefined);
});

test('picker heartbeat controls enforcement and expires after the TTL', async () => {
  setState({ 's-live': 'claude' });
  const plugin = load();
  // A stored forced mode without a live picker must behave like auto.
  assert.equal(plugin.text('s-live'), '');
  assert.equal(plugin.guard('bash', 's-live'), undefined);
  assert.equal(plugin.guard('subagent', 's-live'), undefined);

  const realNow = Date.now;
  let now = 1700000000000;
  Date.now = () => now;
  try {
    await plugin.alive('s-live');
    assert.match(plugin.text('s-live'), /Claude Code 子智能体/);
    assert.equal(typeof plugin.guard('bash', 's-live'), 'string');

    now += 10000;
    await plugin.alive('s-live');
    now += 10000; // 10s since the refresh: still fresh (TTL is 15s)
    assert.match(plugin.text('s-live'), /Claude Code 子智能体/);
    assert.equal(typeof plugin.guard('bash', 's-live'), 'string');

    now += 6000; // 16s since the refresh: heartbeat expired
    assert.equal(plugin.text('s-live'), '');
    assert.equal(plugin.guard('bash', 's-live'), undefined);
    assert.equal(plugin.guard('subagent', 's-live'), undefined);
  } finally {
    Date.now = realNow;
  }
});

test('bye disables enforcement immediately; get and set refresh liveness', async () => {
  setState({});
  const plugin = load();
  const set = await plugin.api({ op: 'set', sessionId: 's-api', mode: 'codex' });
  assert.ok(set.ok);
  assert.match(plugin.text('s-api'), /Codex 子智能体/);
  assert.equal(typeof plugin.guard('bash', 's-api'), 'string');

  const bye = await plugin.bye('s-api');
  assert.equal(bye.ok, true);
  assert.equal(plugin.text('s-api'), '');
  assert.equal(plugin.guard('bash', 's-api'), undefined);

  const got = await plugin.api({ op: 'get', sessionId: 's-api' });
  assert.equal(got.mode, 'codex');
  assert.match(plugin.text('s-api'), /Codex 子智能体/);
  assert.equal(typeof plugin.guard('bash', 's-api'), 'string');
});
