import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, '..', 'client', 'client.js'), 'utf8');

function loadPicker() {
  let definition = null;
  const runtime = {
    fetch: () => Promise.resolve({ json: async () => ({ ok: false }) }),
    setInterval: () => 1,
    clearInterval: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const windowListeners = {};
  const windowObject = {
    __ModuleLoader__: {
      load(def) {
        definition = def;
      },
    },
    addEventListener(type, fn) {
      windowListeners[type] = fn;
      runtime.addEventListener(type, fn);
    },
    removeEventListener(type, fn) {
      delete windowListeners[type];
      runtime.removeEventListener(type, fn);
    },
  };
  const context = vm.createContext({
    window: windowObject,
    console,
    fetch: (...args) => runtime.fetch(...args),
    setInterval: (...args) => runtime.setInterval(...args),
    clearInterval: (...args) => runtime.clearInterval(...args),
  });
  vm.runInContext(source, context, { filename: 'client.js' });
  assert.ok(definition && definition.id === 'dsh-subagent-picker');

  const hooks = [];
  let index = 0;
  const React = {
    createElement(type, props, ...children) {
      return { type, props: props || {}, children };
    },
    useState(initial) {
      const i = index++;
      if (!(i in hooks)) {
        hooks[i] = { type: 'state', value: typeof initial === 'function' ? initial() : initial };
      }
      return [
        hooks[i].value,
        (next) => {
          hooks[i].value = typeof next === 'function' ? next(hooks[i].value) : next;
        },
      ];
    },
    useEffect(effect, deps) {
      const i = index++;
      if (!(i in hooks)) hooks[i] = { type: 'effect' };
      hooks[i].effect = effect;
      hooks[i].deps = deps;
    },
    useRef(initial) {
      const i = index++;
      if (!(i in hooks)) hooks[i] = { type: 'ref', current: initial };
      return hooks[i];
    },
    useCallback(fn, deps) {
      const i = index++;
      if (!(i in hooks)) hooks[i] = { type: 'callback', fn, deps };
      else {
        hooks[i].fn = fn;
        hooks[i].deps = deps;
      }
      return fn;
    },
  };
  const module = definition.factory((id) => {
    if (id === 'react') return React;
    if (id === 'react-dom') return undefined;
    throw new Error('unexpected require: ' + id);
  });

  function runEffects() {
    for (const slot of hooks) {
      if (!slot || slot.type !== 'effect' || typeof slot.effect !== 'function') continue;
      const deps = slot.deps;
      const changed =
        slot.ran !== true ||
        !deps ||
        !slot.ranDeps ||
        deps.length !== slot.ranDeps.length ||
        deps.some((value, i) => !Object.is(value, slot.ranDeps[i]));
      if (!changed) continue;
      if (typeof slot.cleanup === 'function') slot.cleanup();
      slot.ran = true;
      slot.ranDeps = Array.isArray(deps) ? deps.slice() : deps;
      const result = slot.effect();
      slot.cleanup = typeof result === 'function' ? result : undefined;
    }
  }

  function cleanupEffects() {
    for (const slot of hooks) {
      if (!slot || slot.type !== 'effect' || typeof slot.cleanup !== 'function') continue;
      const cleanup = slot.cleanup;
      slot.cleanup = undefined;
      cleanup();
    }
  }

  return {
    hooks,
    Picker: module.Picker,
    configure(next) {
      Object.assign(runtime, next);
    },
    render(props) {
      index = 0;
      return module.Picker(props);
    },
    runEffects,
    cleanupEffects,
  };
}

function findTrigger(tree) {
  const children = tree && tree.children ? tree.children : [];
  return children.find((child) => child && child.props && child.props.className === 'dsp-trigger');
}

test('picker renders from the standard sessionId prop and never calls useSession', () => {
  const picker = loadPicker();
  let useSessionCalls = 0;
  const props = {
    sessionId: 'session-1',
    useSession() {
      useSessionCalls += 1;
      throw new Error('useSession() requires a selector');
    },
  };
  const tree = picker.render(props);
  assert.equal(useSessionCalls, 0, 'props.useSession must not be called');
  assert.equal(tree.type, 'div');
  assert.equal(tree.props.className, 'dsp-root');
  const trigger = findTrigger(tree);
  assert.ok(trigger, 'trigger button is rendered');
  assert.equal(trigger.props.disabled, false);
  const label = trigger.children.find((child) => child && child.props && child.props.className === 'dsp-trigger-label');
  assert.equal(label.children[0], '子智能体：自动');

  const hookCount = picker.hooks.length;
  picker.render({ sessionId: 'session-2' });
  assert.equal(picker.hooks.length, hookCount, 'hook count stays stable across sessions');
  picker.render({});
  assert.equal(picker.hooks.length, hookCount, 'hook count stays stable without a session id');
});

test('picker sends an alive heartbeat while mounted and bye on unmount', async () => {
  const picker = loadPicker();
  const calls = [];
  const intervals = [];
  picker.configure({
    fetch: async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body), options });
      return { json: async () => ({ ok: true, mode: 'claude' }) };
    },
    setInterval: (fn, ms) => {
      intervals.push({ fn, ms });
      return intervals.length;
    },
    clearInterval: () => {},
  });
  picker.render({ sessionId: 's-hb' });
  picker.runEffects();
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));

  const alive = () => calls.filter((call) => call.body.op === 'alive');
  assert.equal(alive().length, 1, 'sends alive immediately on mount');
  assert.equal(alive()[0].url, '/dsh-subagent-picker/api');
  assert.equal(alive()[0].body.sessionId, 's-hb');
  assert.equal(alive()[0].options.method, 'POST');
  assert.equal(alive()[0].options.keepalive, true);
  assert.equal(intervals.length, 1);
  assert.equal(intervals[0].ms, 4000);

  intervals[0].fn();
  assert.equal(alive().length, 2, 'periodic heartbeat');

  picker.cleanupEffects();
  const bye = calls.filter((call) => call.body.op === 'bye');
  assert.equal(bye.length, 1, 'sends bye on unmount');
  assert.equal(bye[0].body.sessionId, 's-hb');
});

test('picker without a session id is disabled and sends no heartbeat', async () => {
  const picker = loadPicker();
  const calls = [];
  picker.configure({
    fetch: async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body) });
      return { json: async () => ({ ok: true }) };
    },
  });
  const tree = picker.render({});
  const trigger = findTrigger(tree);
  assert.ok(trigger);
  assert.equal(trigger.props.disabled, true);
  picker.runEffects();
  await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 0);
});
