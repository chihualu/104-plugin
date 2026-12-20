import axios from 'axios';

// The browser owns the HttpOnly cookie. This flag is a UI hint only.
try { localStorage.removeItem('ehr_jwt'); } catch {}
export function hasSession() {
  try { return localStorage.getItem('ehr_session') === '1'; } catch { return false; }
}
export function markSession() {
  try { localStorage.setItem('ehr_session', '1'); } catch {}
  try { localStorage.setItem('ehr_session_v2_notice', 'done'); } catch {}
}
export function showUpgradeNotice() {
  try { return localStorage.getItem('ehr_session_v2_notice') === 'pending'; } catch { return false; }
}
export function clearSession() {
  try { localStorage.removeItem('ehr_session'); } catch {}
}
export function pauseLogin(cachedRejected = false) {
  try {
    if (cachedRejected && hasSession() && !localStorage.getItem('ehr_session_v2_notice')) {
      localStorage.setItem('ehr_session_v2_notice', 'pending');
    }
  } catch {}
  try { localStorage.setItem('ehr_session', 'signed_out'); } catch {}
}
export function loginPaused() {
  try { return localStorage.getItem('ehr_session') === 'signed_out'; } catch { return false; }
}

const LINE_UID_KEY = 'ehr_line_uid';

export function getLineUid(): string | null {
  try {
    return localStorage.getItem(LINE_UID_KEY);
  } catch {
    return null;
  }
}

export function setLineUid(uid?: string | null): void {
  if (!uid) return;
  try {
    localStorage.setItem(LINE_UID_KEY, uid);
  } catch {
    /* ignore */
  }
}

export function clearLineUid(): void {
  try {
    localStorage.removeItem(LINE_UID_KEY);
  } catch {
    /* ignore */
  }
}

export function authHeader() {
  return { 'X-EHR-Client': '1' };
}

export function installAuthInterceptor() {
  axios.interceptors.request.use(config => {
    if (new URL(config.url || '/', window.location.href).origin === location.origin) {
      config.headers.set('X-EHR-Client', '1');
    }
    return config;
  });
}
