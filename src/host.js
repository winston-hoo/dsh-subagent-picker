// dsh-subagent-picker — host half
//
// Stores the user's per-session subagent mode, exposes it to the client through
// a small local HTTP API, injects a delegation directive into the system prompt
// of the selected session, and guards the tool pipeline so the main model
// actually uses (or stops using) subagents as the user asked.
import { mkdirSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

export const name = 'dsh-subagent-picker';
export const inject = [];

const API_PATH = '/dsh-subagent-picker/api';
const STATE_FILE = 'subagent-picker.json';
const MODES = new Set(['auto', 'codex', 'claude', 'off']);
// A non-auto mode is only enforced while the picker component for that
// session has sent a heartbeat recently. The client sends one every 4s and
// sends `bye` on unmount/pagehide; the TTL covers crashes and abrupt closes.
const UI_TTL_MS = 15000;
const liveUi = new Map();
const FORCED = {
  codex: {
    tool: 'subagent_codex',
    label: 'Codex 子智能体',
    provider: 'Codex',
  },
  claude: {
    tool: 'subagent_claude_code',
    label: 'Claude Code 子智能体',
    provider: 'Claude Code',
  },
};
// Tools that delegate work to a subagent. `subagent`, `subagent_fork`,
// `subagent_codex`, `subagent_claude_code`, ... all match.
const DELEGATION_RE = /^(?:subagent(?:$|_)|workflow$)/;
// Always allowed so the main model can ask the user a clarifying question
// before delegating.
const ALWAYS_ALLOWED = new Set(['ask_user_question']);

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

function stateFile() {
  const home =
    process.env.DSH_HOME && String(process.env.DSH_HOME).trim()
      ? String(process.env.DSH_HOME).trim()
      : join(homedir(), '.dsh');
  return { home, file: join(home, STATE_FILE) };
}

function readState() {
  const { file } = stateFile();
  try {
    const raw = readFileSync(file, 'utf8');
    const data = JSON.parse(raw);
    if (data && typeof data === 'object' && data.sessions && typeof data.sessions === 'object') {
      const sessions = {};
      for (const [key, value] of Object.entries(data.sessions)) {
        if (typeof key === 'string' && MODES.has(value)) sessions[key] = value;
      }
      return { sessions };
    }
  } catch (err) {
    if (!err || err.code !== 'ENOENT') {
      console.warn('[dsh-subagent-picker] could not read state file:', err && err.message ? err.message : err);
    }
  }
  return { sessions: {} };
}

function writeState(state) {
  const { home, file } = stateFile();
  mkdirSync(home, { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
  writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
  try {
    renameSync(tmp, file);
  } catch (err) {
    // Windows can refuse a rename over a file another process is reading.
    writeFileSync(file, JSON.stringify(state, null, 2), 'utf8');
    try {
      // best-effort cleanup of the temporary file
      unlinkSync(tmp);
    } catch {}
  }
}

function getMode(sessionId) {
  if (!sessionId) return 'auto';
  const state = readState();
  const mode = state.sessions[sessionId];
  return MODES.has(mode) ? mode : 'auto';
}

function touchUi(sessionId) {
  if (sessionId) liveUi.set(sessionId, Date.now());
}

function dropUi(sessionId) {
  if (sessionId) liveUi.delete(sessionId);
}

function isUiLive(sessionId) {
  if (!sessionId) return false;
  const seen = liveUi.get(sessionId);
  return typeof seen === 'number' && Date.now() - seen <= UI_TTL_MS;
}

// Fail open to `auto` whenever the picker UI is not alive for this session.
// Without this, a crashed picker (or a closed page) would leave the stored
// mode enforcing rules the user has no way to switch off.
function getEffectiveMode(sessionId) {
  const mode = getMode(sessionId);
  if (mode === 'auto') return 'auto';
  return isUiLive(sessionId) ? mode : 'auto';
}

function setMode(sessionId, mode) {
  const state = readState();
  if (mode === 'auto') delete state.sessions[sessionId];
  else state.sessions[sessionId] = mode;
  writeState(state);
  return mode;
}

function normalizeSessionId(value) {
  if (typeof value !== 'string') return '';
  const id = value.trim();
  if (!id || id.length > 200) return '';
  // Session ids are opaque tokens; accept the usual character set only.
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(id)) return '';
  return id;
}

// ---------------------------------------------------------------------------
// Prompt directive
// ---------------------------------------------------------------------------

function directiveFor(mode) {
  if (mode === 'off') {
    return [
      '## 子智能体已由用户关闭',
      '用户已在本会话的输入栏中关闭子智能体。在用户重新开启之前，本条要求优先于本提示词中所有关于子智能体、委派或并行代理的默认指引：',
      '- 不要调用 subagent、subagent_fork、subagent_codex、subagent_claude_code 等任何子智能体委派工具，也不要尝试启动、创建或调度任何子智能体或 workflow。',
      '- 由你本人直接完成用户的任务；需要读文件、搜索、改代码、跑命令时照常使用你自己的工具。',
    ].join('\n');
  }
  const forced = FORCED[mode];
  if (!forced) return '';
  return [
    '## 子智能体强制委派（用户在输入栏中手动指定）',
    `用户已在本会话的输入栏把子智能体设为「${forced.label}」。在用户取消该选择之前，这条要求优先于本提示词中所有关于子智能体调度、并行委派、先自行调查再决定、以及调用其他工具（包括时间线/待办、读取文件、搜索、终端等）的默认指引。`,
    '',
    '主智能体的唯一职责：把用户的完整任务交给 `' + forced.tool + '` 工具，并在收到子智能体完成通知后向用户转达结果。',
    '',
    '执行规则：',
    `1. 第一步必须调用 \`${forced.tool}\`，不要先调用任何其他工具。只有用户的请求确实缺少关键信息、必须先问清楚时，才允许先调用 ask_user_question。`,
    `2. 调用 \`${forced.tool}\` 时把用户的原始请求完整写进 prompt，并附上它需要的上下文：当前工作目录、涉及的文件路径、明确约束、用户指定的名字、验收标准。让${forced.label}无需再向用户提问就能独立完成。`,
    `3. 调用成功后，用一两句话告诉用户任务已交给${forced.label}执行，然后结束本轮。不要轮询或等待，不要重复派发同一任务，不要自己继续做同一件事。`,
    `4. 子智能体完成通知到来后，把它的结果如实、完整地整理给用户；若子任务失败，说明失败原因。`,
    `5. 若 \`${forced.tool}\` 工具不可用或启动失败，如实告诉用户，不要改用其他子智能体工具（包括 subagent、subagent_fork），也不要自己直接执行任务。`,
  ].join('\n');
}

function installPromptSection(ctx, disposers) {
  let installed = false;
  const tryInstall = () => {
    if (installed) return true;
    const sp = ctx.get('systemPrompt');
    if (!sp || typeof sp.section !== 'function') return false;
    try {
      const dispose = sp.section({
        name: 'subagent-picker-directive',
        order: 9900,
        text(context) {
          const session = context && context.session;
          const id = session && session.id != null ? String(session.id) : '';
          if (!id) return '';
          return directiveFor(getEffectiveMode(id));
        },
      });
      installed = true;
      disposers.add(() => {
        try {
          if (typeof dispose === 'function') dispose();
        } catch {}
      });
      return true;
    } catch (err) {
      console.warn('[dsh-subagent-picker] failed to register prompt section:', err && err.message ? err.message : err);
      return false;
    }
  };
  if (tryInstall()) return;
  // Services may still be loading while bundles initialize; retry briefly.
  let tries = 0;
  const timer = setInterval(() => {
    tries += 1;
    if (tryInstall() || tries >= 40) clearInterval(timer);
  }, 250);
  if (timer && typeof timer.unref === 'function') timer.unref();
  disposers.add(() => clearInterval(timer));
}

// ---------------------------------------------------------------------------
// Tool guard
// ---------------------------------------------------------------------------

function isToolAvailable(tools, toolName, agent) {
  try {
    if (typeof tools.getAll === 'function') {
      const list = tools.getAll(agent);
      if (Array.isArray(list)) return list.some((tool) => tool && tool.name === toolName);
    }
  } catch {
    // Fall through to the single-tool lookup (or assume available).
  }
  try {
    if (typeof tools.get === 'function') return Boolean(tools.get(toolName, agent));
  } catch {
    // If the registry cannot be queried, fail closed: enforce the user's
    // choice, the model will see the tool result if the call fails anyway.
    return true;
  }
  return false;
}

function evaluateGuard(tools, exec) {
  if (!exec || typeof exec.name !== 'string') return undefined;
  const agent = exec.agent;
  const sessionId = agent && agent.id != null ? String(agent.id) : '';
  if (!sessionId) return undefined;
  const mode = getEffectiveMode(sessionId);
  if (mode === 'auto') return undefined;

  if (mode === 'off') {
    if (!DELEGATION_RE.test(exec.name)) return undefined;
    return (
      `子智能体已被用户关闭：不能调用 ${exec.name}。` +
      '请直接完成用户的请求，不要委派给任何子智能体，也不要调用 workflow。'
    );
  }

  const forced = FORCED[mode];
  if (!forced) return undefined;
  if (exec.name === forced.tool) return undefined;
  if (ALWAYS_ALLOWED.has(exec.name)) return undefined;
  // If the chosen subagent tool is not available to this agent (for example
  // the Codex CLI is not installed or the preset hides the tool), do not lock
  // the model out of everything else; the prompt already tells it to report
  // the failure honestly.
  if (!isToolAvailable(tools, forced.tool, agent)) return undefined;
  return (
    `用户已在本会话的输入栏选择「${forced.label}」：主智能体不能调用 ${exec.name}。` +
    `请立即改用 ${forced.tool} 工具把用户的完整任务交给${forced.label}；现在不要调用其他工具。`
  );
}

function installToolGuard(ctx, disposers) {
  let installed = false;
  const tryInstall = () => {
    if (installed) return true;
    const tools = ctx.get('tools');
    if (!tools || typeof tools.guard !== 'function') return false;
    try {
      const dispose = tools.guard((exec) => {
        try {
          return evaluateGuard(tools, exec);
        } catch (err) {
          console.warn('[dsh-subagent-picker] guard failed:', err && err.message ? err.message : err);
          return undefined;
        }
      });
      installed = true;
      disposers.add(() => {
        try {
          if (typeof dispose === 'function') dispose();
        } catch {}
      });
      return true;
    } catch (err) {
      console.warn('[dsh-subagent-picker] failed to register tool guard:', err && err.message ? err.message : err);
      return false;
    }
  };
  if (tryInstall()) return;
  let tries = 0;
  const timer = setInterval(() => {
    tries += 1;
    if (tryInstall() || tries >= 40) clearInterval(timer);
  }, 250);
  if (timer && typeof timer.unref === 'function') timer.unref();
  disposers.add(() => clearInterval(timer));
}

// ---------------------------------------------------------------------------
// Local HTTP API
// ---------------------------------------------------------------------------

function sendJson(res, code, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function isLocalAddress(address) {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function admit(req) {
  if (!req || !req.socket || !isLocalAddress(req.socket.remoteAddress)) return false;
  const headers = req.headers || {};
  const host = String(headers.host || '').toLowerCase();
  const hostname = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1') return true;
  const origin = headers.origin;
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    return parsed.host.toLowerCase() === host;
  } catch {
    return false;
  }
}

function dispatch(request) {
  if (!request || typeof request !== 'object') return { ok: false, error: '无效请求' };
  const op = String(request.op || '');
  const sessionId = normalizeSessionId(request.sessionId);
  if (!sessionId) return { ok: false, error: '无效的会话 ID' };
  if (op === 'alive') {
    touchUi(sessionId);
    return { ok: true, sessionId, alive: true };
  }
  if (op === 'bye') {
    dropUi(sessionId);
    return { ok: true, sessionId, alive: false };
  }
  if (op === 'get') {
    touchUi(sessionId);
    return { ok: true, sessionId, mode: getMode(sessionId) };
  }
  if (op === 'set') {
    const mode = String(request.mode || '');
    if (!MODES.has(mode)) return { ok: false, error: '无效的模式' };
    try {
      setMode(sessionId, mode);
      touchUi(sessionId);
      return { ok: true, sessionId, mode };
    } catch (err) {
      return { ok: false, error: '保存失败：' + (err && err.message ? err.message : String(err)) };
    }
  }
  return { ok: false, error: '未知操作' };
}

function registerApi(ctx, disposers) {
  let installed = false;
  const tryInstall = () => {
    if (installed) return true;
    const ws = ctx.get('webServer');
    if (!ws || typeof ws.register !== 'function') return false;
    try {
      const dispose = ws.register({
        kind: 'exact',
        path: API_PATH,
        handler: async (req, res) => {
          try {
            if (!admit(req)) {
              sendJson(res, 403, { ok: false, error: '仅允许本机访问' });
              return;
            }
            if (req.method !== 'POST') {
              sendJson(res, 405, { ok: false, error: '仅支持 POST' });
              return;
            }
            const raw = await readBody(req);
            let request;
            try {
              request = JSON.parse(raw || '{}');
            } catch {
              sendJson(res, 400, { ok: false, error: '无效的 JSON' });
              return;
            }
            const result = dispatch(request);
            sendJson(res, result.ok ? 200 : 400, result);
          } catch (err) {
            console.warn('[dsh-subagent-picker] API error:', err && err.message ? err.message : err);
            try {
              sendJson(res, 500, { ok: false, error: '内部错误' });
            } catch {}
          }
        },
      });
      installed = true;
      disposers.add(() => {
        try {
          if (typeof dispose === 'function') dispose();
        } catch {}
      });
      return true;
    } catch (err) {
      console.warn('[dsh-subagent-picker] failed to register API:', err && err.message ? err.message : err);
      return false;
    }
  };
  if (tryInstall()) return;
  let tries = 0;
  const timer = setInterval(() => {
    tries += 1;
    if (tryInstall() || tries >= 60) clearInterval(timer);
  }, 500);
  if (timer && typeof timer.unref === 'function') timer.unref();
  disposers.add(() => clearInterval(timer));
}

// ---------------------------------------------------------------------------
// Plugin entry
// ---------------------------------------------------------------------------

export function apply(ctx) {
  const disposers = new Set();
  installPromptSection(ctx, disposers);
  installToolGuard(ctx, disposers);
  registerApi(ctx, disposers);
  const cleanup = () => {
    liveUi.clear();
    for (const dispose of disposers) {
      try {
        dispose();
      } catch {}
    }
    disposers.clear();
  };
  if (typeof ctx.effect === 'function') ctx.effect(() => cleanup);
  else ctx.on('dispose', cleanup);
}
