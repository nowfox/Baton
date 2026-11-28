// Windows desktop alerts: poll the account's notification feed (same as the Android
// AlertService) and show a toast with the system sound. Other platforms get no-ops.

#[tauri::command]
pub fn desktop_alerts_start(app: tauri::AppHandle, server: String, api_key: String) -> bool {
  #[cfg(windows)]
  {
    imp::start(app, server, api_key);
    true
  }
  #[cfg(not(windows))]
  {
    let _ = (app, server, api_key);
    false
  }
}

#[tauri::command]
pub fn desktop_alerts_stop() {
  #[cfg(windows)]
  imp::stop();
}

#[tauri::command]
pub fn desktop_alerts_set_open(session_id: String) {
  #[cfg(windows)]
  imp::set_open(session_id);
  #[cfg(not(windows))]
  let _ = session_id;
}

/// The last tapped alert, if the page has not taken it yet.
#[tauri::command]
pub fn desktop_alerts_take_pending() -> Option<serde_json::Value> {
  #[cfg(windows)]
  {
    imp::take_pending()
  }
  #[cfg(not(windows))]
  {
    None
  }
}

#[cfg(windows)]
mod imp {
  use reqwest::blocking::Client;
  use serde_json::Value;
  use std::sync::{Mutex, MutexGuard};
  use std::time::Duration;
  use tauri::{AppHandle, Emitter, Manager};
  use tauri_winrt_notification::{Sound, Toast};

  struct State {
    server: String,
    key: String,
    running: bool,
    // Bumped on every start/stop; a poller whose generation is stale exits.
    generation: u64,
    open_session: String,
    pending: Option<Value>,
  }

  static STATE: Mutex<State> = Mutex::new(State {
    server: String::new(),
    key: String::new(),
    running: false,
    generation: 0,
    open_session: String::new(),
    pending: None,
  });

  fn state() -> MutexGuard<'static, State> {
    STATE.lock().unwrap_or_else(|e| e.into_inner())
  }

  pub fn start(app: AppHandle, server: String, key: String) {
    let generation = {
      let mut s = state();
      let server = server.trim_end_matches('/').to_string();
      // Every page load calls start; keep the running poller and its cursor.
      if s.running && s.server == server && s.key == key {
        return;
      }
      s.server = server;
      s.key = key;
      s.running = true;
      s.generation += 1;
      s.generation
    };
    std::thread::spawn(move || poll(app, generation));
  }

  pub fn stop() {
    let mut s = state();
    s.running = false;
    s.generation += 1;
    s.key.clear();
  }

  pub fn set_open(session: String) {
    state().open_session = session;
  }

  pub fn take_pending() -> Option<Value> {
    state().pending.take()
  }

  fn focused(app: &AppHandle) -> bool {
    app.webview_windows().values().any(|w| w.is_focused().unwrap_or(false))
  }

  fn poll(app: AppHandle, generation: u64) {
    let client = match Client::builder()
      .connect_timeout(Duration::from_secs(10))
      .timeout(Duration::from_secs(15))
      .build()
    {
      Ok(client) => client,
      Err(e) => return log::warn!("desktop alerts: {e}"),
    };
    let mut cursor = String::new();
    loop {
      let (server, key) = {
        let s = state();
        if s.generation != generation {
          return;
        }
        (s.server.clone(), s.key.clone())
      };
      match fetch(&client, &server, &key, &cursor) {
        Ok(Some((next, events))) => {
          // The first request (no cursor) only returns a baseline, so nothing is replayed.
          if !cursor.is_empty() {
            for event in events {
              show(&app, event);
            }
          }
          cursor = next;
        }
        Ok(None) => {
          // Signed out, rotated key, or a server without notifications.
          let mut s = state();
          if s.generation == generation {
            s.running = false;
          }
          return;
        }
        Err(_) => {} // Offline or a server error: retry on the next tick.
      }
      std::thread::sleep(Duration::from_secs(if focused(&app) { 5 } else { 15 }));
    }
  }

  fn fetch(client: &Client, server: &str, key: &str, cursor: &str) -> Result<Option<(String, Vec<Value>)>, ()> {
    // Cursors are `EVENT#<digits>#<hex|~>`: only `#` needs escaping.
    let query = if cursor.is_empty() { String::new() } else { format!("?cursor={}", cursor.replace('#', "%23")) };
    let response = client
      .get(format!("{server}/api/notifications/events{query}"))
      .header("x-api-key", key)
      .send()
      .map_err(|_| ())?;
    match response.status().as_u16() {
      200 => {}
      401 | 403 | 404 => return Ok(None),
      _ => return Err(()),
    }
    let body: Value = serde_json::from_slice(&response.bytes().map_err(|_| ())?).map_err(|_| ())?;
    let next = body["cursor"].as_str().unwrap_or(cursor).to_string();
    let events = body["events"].as_array().cloned().unwrap_or_default();
    Ok(Some((next, events)))
  }

  fn text(event: &Value, key: &str) -> String {
    event[key].as_str().unwrap_or_default().to_string()
  }

  fn show(app: &AppHandle, event: Value) {
    // The session already on screen needs no alert.
    let root = text(&event, "rootSessionId");
    if !root.is_empty() && focused(app) && state().open_session == root {
      return;
    }
    let mut title = text(&event, "sessionTitle");
    if title.is_empty() {
      title = text(&event, "title");
    }
    let handle = app.clone();
    // The installer's Start menu shortcut registers the bundle identifier as the AppUserModelID.
    let result = Toast::new(&app.config().identifier)
      .title(&title)
      .text1(&text(&event, "body"))
      .text2(&text(&event, "projectName"))
      .sound(Some(Sound::Default))
      .on_activated(move |_| {
        state().pending = Some(event.clone());
        if let Some(window) = handle.get_webview_window("main") {
          let _ = window.unminimize();
          let _ = window.show();
          let _ = window.set_focus();
        }
        let _ = handle.emit("desktop-alert-open", ());
        Ok(())
      })
      .show();
    if let Err(e) = result {
      log::warn!("desktop alerts: toast failed: {e}");
    }
  }
}
