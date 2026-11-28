import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { createTestServer } from './helpers/vite.mjs';

const WINDOWS_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 Edg/131.0';
const SETTINGS = '<div id="notificationSettings" hidden><input id="notificationsEnabled" type="checkbox"><span id="notificationStatus"></span></div>';

async function setup(t, commands) {
  const dom = new JSDOM(SETTINGS, { url: 'https://test/', pretendToBeVisual: true });
  const { window } = dom;
  Object.defineProperty(window.navigator, 'userAgent', { value: WINDOWS_UA });
  Object.assign(globalThis, {
    window, document: window.document, localStorage: window.localStorage,
    sessionStorage: window.sessionStorage, navigator: window.navigator,
  });
  const calls = [];
  const callbacks = new Map();
  let nextCallback = 1;
  window.__TAURI_INTERNALS__ = {
    transformCallback: callback => { callbacks.set(nextCallback, callback); return nextCallback++; },
    invoke: async (command, args) => {
      calls.push([command, args]);
      if (!(command in commands)) throw new Error(`Command ${command} not found`);
      return commands[command](args);
    },
  };
  window.api = async route => route === '/api/notifications/config' ? { accountId: 'acct', ios: false } : null;
  const vite = await createTestServer({
    root: path.resolve(import.meta.dirname, '../../web'), logLevel: 'silent',
    appType: 'custom', server: { middlewareMode: true },
  });
  const { state } = await vite.ssrLoadModule('/js/state.js');
  Object.assign(state, { SERVER: 'https://server', KEY: 'bt_key' });
  const module = await vite.ssrLoadModule('/js/mobile-notifications.js');
  t.after(async () => { await vite.close(); window.close(); });
  return { ...module, window, calls, callbacks };
}

test('Windows starts polling the alert feed and opens the tapped session', async t => {
  const event = { accountId: 'acct', device: 'pc', projectHash: 'p', sessionId: 's1', rootSessionId: 's1' };
  let pending = null;
  const ui = await setup(t, {
    desktop_alerts_take_pending: () => { const value = pending; pending = null; return value; },
    desktop_alerts_start: () => true,
    desktop_alerts_stop: () => null,
    desktop_alerts_set_open: () => null,
    'plugin:event|listen': () => 1,
  });
  const opened = [];
  ui.window.openNotificationSession = async target => { opened.push(target.sessionId); };
  await ui.mountNotificationSettings();
  assert.equal(document.getElementById('notificationSettings').hidden, false);
  assert.equal(document.getElementById('notificationsEnabled').checked, true);
  assert.deepEqual(ui.calls.find(([command]) => command === 'desktop_alerts_start')[1],
    { server: 'https://server', apiKey: 'bt_key' });

  const listen = ui.calls.find(([command]) => command === 'plugin:event|listen')[1];
  assert.equal(listen.event, 'desktop-alert-open');
  pending = event;
  ui.callbacks.get(listen.handler)({ event: 'desktop-alert-open', payload: null });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(opened, ['s1']);

  ui.window.setOpenNotificationSession('s1');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(ui.calls.at(-1), ['desktop_alerts_set_open', { sessionId: 's1' }]);
  await ui.unregisterMobileNotifications();
  assert.equal(ui.calls.at(-1)[0], 'desktop_alerts_stop');
});

test('An installer without desktop alerts keeps the switch hidden', async t => {
  const ui = await setup(t, {});
  await ui.mountNotificationSettings();
  assert.equal(document.getElementById('notificationSettings').hidden, true);
  await ui.unregisterMobileNotifications();
  assert.deepEqual(ui.calls.map(([command]) => command), ['desktop_alerts_take_pending']);
});
