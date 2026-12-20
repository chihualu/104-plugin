export type AppState = 'INIT' | 'BINDING' | 'DASHBOARD' | 'CHECK_IN' | 'CHECK_IN_NOW' | 'AUDIT' | 'INBOX' | 'SETTINGS' | 'USAGES' | 'SALARY' | 'TEAM_ATTENDANCE' | 'SCHEDULE' | 'DELEGATE';
export type BindingMode = 'login' | 'cached' | 'resume';

const directPages: AppState[] = ['CHECK_IN', 'CHECK_IN_NOW', 'AUDIT', 'INBOX', 'SETTINGS', 'SALARY', 'TEAM_ATTENDANCE', 'SCHEDULE'];

export function bindingNavigation(mode: BindingMode, bound: boolean): AppState | undefined {
  if (!bound) {
    window.history.replaceState({ page: 'BINDING' }, '', '#binding');
    return 'BINDING';
  }
  // A visibility change must not consume a deep link or replace a pushed entry.
  if (mode === 'resume') return;

  const resume = sessionStorage.getItem('resumePage');
  sessionStorage.removeItem('resumePage');
  const page = (resume || window.location.hash).substring(1).toUpperCase() as AppState;
  if (directPages.includes(page)) {
    const task = sessionStorage.getItem('openTask');
    sessionStorage.removeItem('openTask');
    const query = page === 'SCHEDULE' && task ? '?task=' + task : '';
    window.history.replaceState({ page, direct: true }, '', location.pathname + query + '#' + page.toLowerCase());
    return page;
  }
  window.history.replaceState({ page: 'DASHBOARD' }, '', '#dashboard');
  return 'DASHBOARD';
}
