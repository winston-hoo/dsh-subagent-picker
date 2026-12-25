// dsh-subagent-picker — client half
// Adds a compact "Subagent" picker to the right side of the composer input bar
// (next to the model selector). The choice is stored per session by the host
// half, which turns it into a system-prompt directive plus a tool guard.
window.__ModuleLoader__.load({
  id: 'dsh-subagent-picker',
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useRef, useCallback } = React;

    let createPortal = null;
    try {
      const rdom = require('react-dom');
      createPortal = rdom && (rdom.createPortal || (rdom.default && rdom.default.createPortal));
    } catch (err) {
      createPortal = null;
    }

    const API_PATH = '/dsh-subagent-picker/api';
    const STYLE_ID = 'dsh-subagent-picker-style';

    const OPTIONS = [
      {
        value: 'auto',
        zh: '自动调度',
        en: 'Auto',
        zhDesc: '由主模型按任务自行决定是否委派（默认）',
        enDesc: 'The main model decides on its own (default)',
        shortZh: '自动',
        shortEn: 'Auto',
      },
      {
        value: 'codex',
        zh: 'Codex 子智能体',
        en: 'Codex subagent',
        zhDesc: '主模型把任务交给 Codex 子智能体执行',
        enDesc: 'Main model hands the task to the Codex subagent',
        shortZh: 'Codex',
        shortEn: 'Codex',
      },
      {
        value: 'claude',
        zh: 'Claude Code 子智能体',
        en: 'Claude Code subagent',
        zhDesc: '主模型把任务交给 Claude Code 子智能体执行',
        enDesc: 'Main model hands the task to the Claude Code subagent',
        shortZh: 'Claude Code',
        shortEn: 'Claude Code',
      },
      {
        value: 'off',
        zh: '关闭子智能体',
        en: 'Subagents off',
        zhDesc: '禁止任何委派，由主模型直接完成',
        enDesc: 'No delegation; the main model does everything itself',
        shortZh: '关闭',
        shortEn: 'Off',
      },
    ];
    const MODES = new Set(OPTIONS.map((option) => option.value));
    const OPTION_BY_VALUE = {};
    for (const option of OPTIONS) OPTION_BY_VALUE[option.value] = option;

    const CSS = [
      '.dsp-root{position:relative;display:inline-flex;align-items:center;min-width:0;font-family:inherit;vertical-align:middle}',
      '.dsp-trigger{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 8px;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary,var(--dsw-alias-label-primary,#4b5563));font-size:13px;line-height:1;font-weight:500;cursor:pointer;white-space:nowrap;font-family:inherit;transition:background-color .12s ease,color .12s ease;box-sizing:border-box}',
      '.dsp-trigger:hover,.dsp-trigger[aria-expanded="true"]{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));color:var(--dsw-alias-label-primary,#1f2328)}',
      '.dsp-trigger:focus-visible,.dsp-item:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#3b82f6);outline-offset:-2px}',
      '.dsp-trigger:disabled{opacity:.5;cursor:default}',
      '.dsp-trigger-icon{display:inline-flex;width:16px;height:16px;flex:0 0 16px;align-items:center;justify-content:center;color:var(--dsw-alias-brand-primary,#3b82f6)}',
      '.dsp-trigger-label{overflow:hidden;text-overflow:ellipsis}',
      '.dsp-trigger-caret{display:inline-flex;width:12px;height:12px;flex:0 0 12px;align-items:center;justify-content:center;opacity:.65;transition:transform .12s ease}',
      '.dsp-trigger[aria-expanded="true"] .dsp-trigger-caret{transform:rotate(180deg)}',
      '.dsp-dot{width:6px;height:6px;border-radius:50%;flex:0 0 6px;background:var(--dsw-alias-label-tertiary,#9ca3af);display:inline-block}',
      '.dsp-dot[data-mode="codex"]{background:#10a37f}',
      '.dsp-dot[data-mode="claude"]{background:#d97757}',
      '.dsp-dot[data-mode="off"]{background:#ef4444}',
      '.dsp-menu{box-sizing:border-box;width:268px;max-width:calc(100vw - 16px);padding:6px;border:1px solid var(--dsw-alias-border-l2,var(--dsw-alias-border-l1,rgba(127,127,127,.25)));border-radius:12px;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1,#ffffff));color:var(--dsw-alias-label-primary,#1f2328);box-shadow:0 10px 32px rgba(0,0,0,.16),0 2px 8px rgba(0,0,0,.08);font-family:inherit;z-index:2147483000;text-align:left}',
      '.dsp-menu.dsp-portal{position:fixed}',
      '.dsp-menu.dsp-inline{position:absolute;right:0;bottom:calc(100% + 8px);z-index:50}',
      '.dsp-menu-title{padding:6px 10px 4px;font-size:11px;font-weight:600;letter-spacing:.02em;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,#6b7280));white-space:nowrap}',
      '.dsp-item{display:flex;align-items:flex-start;gap:8px;width:100%;box-sizing:border-box;padding:8px 10px;border:0;border-radius:8px;background:transparent;color:inherit;text-align:left;font-family:inherit;font-size:13px;line-height:18px;cursor:pointer;margin:0}',
      '.dsp-item:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12))}',
      '.dsp-item[aria-selected="true"]{background:var(--dsw-alias-interactive-bg-selected,rgba(59,130,246,.12))}',
      '.dsp-item-main{display:flex;flex-direction:column;gap:2px;flex:1 1 auto;min-width:0}',
      '.dsp-item-title{display:flex;align-items:center;gap:6px;font-weight:500;color:var(--dsw-alias-label-primary,#1f2328);white-space:nowrap}',
      '.dsp-item-desc{font-size:11.5px;line-height:16px;color:var(--dsw-alias-label-secondary,#6b7280);white-space:normal}',
      '.dsp-item-check{display:inline-flex;width:16px;height:16px;flex:0 0 16px;margin-top:1px;align-items:center;justify-content:center;color:var(--dsw-alias-brand-primary,#3b82f6);visibility:hidden}',
      '.dsp-item[aria-selected="true"] .dsp-item-check{visibility:visible}',
      '.dsp-error{padding:4px 10px 6px;font-size:11.5px;line-height:16px;color:var(--dsw-alias-danger,#dc2626);word-break:break-word}',
    ].join('\n');

    function ensureStyle() {
      if (typeof document === 'undefined' || !document.head) return () => {};
      let el = document.getElementById(STYLE_ID);
      if (!el) {
        el = document.createElement('style');
        el.id = STYLE_ID;
        el.textContent = CSS;
        document.head.appendChild(el);
      }
      return () => {
        try {
          if (el && el.parentNode) el.parentNode.removeChild(el);
        } catch (err) {
          /* ignore */
        }
      };
    }

    function isChinese() {
      try {
        const lang =
          (typeof document !== 'undefined' && document.documentElement && document.documentElement.lang) ||
          (typeof navigator !== 'undefined' && (navigator.language || (navigator.languages && navigator.languages[0]))) ||
          '';
        if (lang) return /^zh/i.test(String(lang));
      } catch (err) {
        /* ignore */
      }
      return true;
    }

    function sessionIdFromProps(props) {
      if (!props || typeof props !== 'object') return '';
      // Standard slot props carry the session id; be tolerant of minor shape
      // differences between DSH releases. Never call the slot's
      // `props.useSession` here: it is a selector hook and must be called with
      // a selector; calling it without one throws and used to crash the slot.
      const candidates = [
        props.sessionId,
        props.sessionID,
        props.session && props.session.id,
        props.session && props.session.sessionId,
        props.conversation && props.conversation.sessionId,
        props.chat && props.chat.sessionId,
      ];
      for (const value of candidates) {
        if (typeof value === 'string' && value.trim()) return value.trim();
      }
      return '';
    }

    function AgentIcon() {
      return h(
        'svg',
        { viewBox: '0 0 16 16', width: 16, height: 16, fill: 'none', 'aria-hidden': 'true' },
        h('circle', { cx: 8, cy: 4, r: 2.1, fill: 'currentColor' }),
        h('circle', { cx: 3.6, cy: 11.4, r: 2.1, fill: 'currentColor' }),
        h('circle', { cx: 12.4, cy: 11.4, r: 2.1, fill: 'currentColor' }),
        h('path', {
          d: 'M8 6.1v2.2M4.9 9.9l2-1.1M11.1 9.9l-2-1.1',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinecap: 'round',
        }),
      );
    }

    function CaretIcon() {
      return h(
        'svg',
        { viewBox: '0 0 12 12', width: 12, height: 12, fill: 'none', 'aria-hidden': 'true' },
        h('path', {
          d: 'M2.6 4.4L6 7.8l3.4-3.4',
          stroke: 'currentColor',
          strokeWidth: 1.5,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      );
    }

    function CheckIcon() {
      return h(
        'svg',
        { viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', 'aria-hidden': 'true' },
        h('path', {
          d: 'M3.2 8.4l3.1 3.1 6.5-7',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      );
    }

    function SubagentPicker(props) {
      const zh = isChinese();
      const sessionId = sessionIdFromProps(props);
      const [mode, setMode] = useState('auto');
      const [open, setOpen] = useState(false);
      const [error, setError] = useState('');
      const [pos, setPos] = useState(null);
      const rootRef = useRef(null);
      const triggerRef = useRef(null);
      const menuRef = useRef(null);
      const seqRef = useRef(0);

      // Load the persisted choice for this session.
      useEffect(() => {
        if (!sessionId) return undefined;
        const seq = ++seqRef.current;
        let cancelled = false;
        setError('');
        (async () => {
          try {
            const res = await fetch(API_PATH, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ op: 'get', sessionId }),
            });
            const data = await res.json();
            if (cancelled || seq !== seqRef.current) return;
            if (data && data.ok && MODES.has(data.mode)) setMode(data.mode);
          } catch (err) {
            /* host API not ready yet — keep default */
          }
        })();
        return () => {
          cancelled = true;
        };
      }, [sessionId]);

      // Tell the host that the picker for this session is actually mounted.
      // The host only enforces a non-auto mode while this heartbeat is fresh,
      // so a missing/crashed picker can never lock the main agent out.
      useEffect(() => {
        if (!sessionId) return undefined;
        const ping = (op) => {
          try {
            fetch(API_PATH, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ op, sessionId }),
              keepalive: true,
            }).catch(() => {});
          } catch (err) {
            /* host API not ready yet — the next heartbeat retries */
          }
        };
        ping('alive');
        const timer = setInterval(() => ping('alive'), 4000);
        const onVisible = () => {
          if (typeof document !== 'undefined' && document.visibilityState === 'visible') ping('alive');
        };
        const onPageHide = () => ping('bye');
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
        if (typeof window !== 'undefined') {
          window.addEventListener('focus', onVisible);
          window.addEventListener('pagehide', onPageHide);
        }
        return () => {
          clearInterval(timer);
          if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
          if (typeof window !== 'undefined') {
            window.removeEventListener('focus', onVisible);
            window.removeEventListener('pagehide', onPageHide);
          }
          ping('bye');
        };
      }, [sessionId]);

      const place = useCallback(() => {
        const el = triggerRef.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        const width = Math.min(268, Math.max(180, window.innerWidth - 16));
        let left = rect.left;
        if (left + width > window.innerWidth - 8) left = window.innerWidth - width - 8;
        if (left < 8) left = 8;
        const estimatedHeight = 272;
        if (rect.top >= estimatedHeight + 8) {
          setPos({ left, bottom: window.innerHeight - rect.top + 8, width, maxHeight: rect.top - 16 });
        } else {
          setPos({ left, top: rect.bottom + 8, width, maxHeight: Math.max(160, window.innerHeight - rect.bottom - 16) });
        }
      }, []);

      useEffect(() => {
        if (!open) return undefined;
        place();
        const onResize = () => place();
        const onScroll = () => place();
        window.addEventListener('resize', onResize);
        window.addEventListener('scroll', onScroll, true);
        return () => {
          window.removeEventListener('resize', onResize);
          window.removeEventListener('scroll', onScroll, true);
        };
      }, [open, place]);

      useEffect(() => {
        if (!open) return undefined;
        const onDown = (event) => {
          const target = event.target;
          if (rootRef.current && rootRef.current.contains(target)) return;
          if (menuRef.current && menuRef.current.contains(target)) return;
          setOpen(false);
        };
        const onKey = (event) => {
          if (event.key === 'Escape') {
            setOpen(false);
            if (triggerRef.current) {
              try {
                triggerRef.current.focus();
              } catch (err) {
                /* ignore */
              }
            }
          }
        };
        document.addEventListener('mousedown', onDown, true);
        document.addEventListener('keydown', onKey, true);
        return () => {
          document.removeEventListener('mousedown', onDown, true);
          document.removeEventListener('keydown', onKey, true);
        };
      }, [open]);

      const choose = useCallback(
        async (next) => {
          if (!sessionId || !MODES.has(next)) return;
          const previous = mode;
          if (next === previous) {
            setOpen(false);
            return;
          }
          const seq = ++seqRef.current;
          setMode(next);
          setOpen(false);
          setError('');
          try {
            const res = await fetch(API_PATH, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ op: 'set', sessionId, mode: next }),
            });
            const data = await res.json();
            if (seq !== seqRef.current) return;
            if (!data || !data.ok || data.mode !== next) {
              throw new Error((data && data.error) || 'save failed');
            }
          } catch (err) {
            if (seq !== seqRef.current) return;
            setMode(previous);
            setError((zh ? '保存失败：' : 'Failed to save: ') + (err && err.message ? err.message : String(err)));
            setOpen(true);
          }
        },
        [sessionId, mode, zh],
      );

      const current = OPTION_BY_VALUE[mode] || OPTION_BY_VALUE.auto;
      const disabled = !sessionId;
      const labelText = zh
        ? '子智能体：' + current.shortZh
        : 'Subagent: ' + current.shortEn;

      let menu = null;
      if (open && !disabled) {
        const items = OPTIONS.map((option) =>
          h(
            'button',
            {
              key: option.value,
              type: 'button',
              className: 'dsp-item',
              role: 'option',
              'aria-selected': option.value === mode ? 'true' : 'false',
              onClick: () => {
                choose(option.value);
              },
            },
            h(
              'span',
              { className: 'dsp-item-main' },
              h(
                'span',
                { className: 'dsp-item-title' },
                h('span', { className: 'dsp-dot', 'data-mode': option.value }),
                zh ? option.zh : option.en,
              ),
              h('span', { className: 'dsp-item-desc' }, zh ? option.zhDesc : option.enDesc),
            ),
            h('span', { className: 'dsp-item-check' }, h(CheckIcon)),
          ),
        );
        const menuStyle = createPortal
          ? Object.assign(
              {
                left: pos ? pos.left + 'px' : undefined,
                top: pos && pos.top != null ? pos.top + 'px' : undefined,
                bottom: pos && pos.bottom != null ? pos.bottom + 'px' : undefined,
                maxHeight: pos ? pos.maxHeight + 'px' : undefined,
                overflowY: 'auto',
                visibility: pos ? 'visible' : 'hidden',
              },
              pos ? { width: pos.width + 'px' } : null,
            )
          : undefined;
        const menuNode = h(
          'div',
          {
            ref: menuRef,
            className: 'dsp-menu ' + (createPortal ? 'dsp-portal' : 'dsp-inline'),
            role: 'listbox',
            'aria-label': zh ? '选择子智能体' : 'Choose subagent',
            style: menuStyle,
            tabIndex: -1,
          },
          h('div', { className: 'dsp-menu-title' }, zh ? '本会话交给谁执行' : 'Who runs this session'),
          items,
          error ? h('div', { className: 'dsp-error' }, error) : null,
        );
        menu = createPortal ? createPortal(menuNode, document.body) : menuNode;
      }

      return h(
        'div',
        { className: 'dsp-root', ref: rootRef },
        h(
          'button',
          {
            ref: triggerRef,
            type: 'button',
            className: 'dsp-trigger',
            disabled,
            'aria-haspopup': 'listbox',
            'aria-expanded': open && !disabled ? 'true' : 'false',
            title: zh
              ? '主动选择本会话使用哪个子智能体：自动调度 / Codex / Claude Code / 关闭'
              : 'Choose which subagent this session should use',
            onClick: () => {
              if (disabled) return;
              setOpen((value) => !value);
            },
          },
          h('span', { className: 'dsp-trigger-icon' }, h(AgentIcon)),
          h('span', { className: 'dsp-trigger-label' }, labelText),
          h('span', { className: 'dsp-trigger-caret' }, h(CaretIcon)),
        ),
        createPortal ? menu : open ? menu : null,
      );
    }

    const inject = ['slots'];

    function apply(ctx) {
      const slots = ctx.get('slots');
      if (slots === undefined || !slots || typeof slots.register !== 'function') return;
      const disposeStyle = ensureStyle();
      const register = () =>
        slots.register(
          {
            name: 'conversation.input.right',
            id: 'dsh-subagent-picker',
            order: 20,
            locale: { zh: '子智能体', en: 'Subagent' },
          },
          SubagentPicker,
        );
      let disposeSlot;
      try {
        disposeSlot = typeof slots.inject === 'function' ? slots.inject('conversation.input.right', register) : register();
      } catch (err) {
        disposeSlot = register();
      }
      const cleanup = () => {
        try {
          if (typeof disposeSlot === 'function') disposeSlot();
        } catch (err) {
          /* ignore */
        }
        disposeStyle();
      };
      if (ctx && typeof ctx.effect === 'function') ctx.effect(() => cleanup);
    }

    exports.apply = apply;
    exports.inject = inject;
    exports.Picker = SubagentPicker;
    return module.exports;
  },
});
