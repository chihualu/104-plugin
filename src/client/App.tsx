import { useEffect, useState, Suspense, lazy } from 'react';
import liff from '@line/liff';
import axios from 'axios';
import { ApiResponse } from '../shared/types';
import FullScreenLoading from './components/FullScreenLoading';
import { markSession, clearSession, hasSession, getLineUid, setLineUid, clearLineUid } from './auth';

// Lazy load pages
const InitPage = lazy(() => import('./pages/InitPage'));
const BindingPage = lazy(() => import('./pages/BindingPage'));
const DashboardPage = lazy(() => import('./pages/DashboardPage'));
const CheckInPage = lazy(() => import('./pages/CheckInPage'));
const CheckInNowPage = lazy(() => import('./pages/CheckInNowPage'));
const AuditPage = lazy(() => import('./pages/AuditPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const AdminPage = lazy(() => import('./pages/AdminPage'));
const SalaryPage = lazy(() => import('./pages/SalaryPage_Modern'));
const TeamAttendancePage = lazy(() => import('./pages/TeamAttendancePage'));
const SchedulePage = lazy(() => import('./pages/SchedulePage'));
const DelegatePage = lazy(() => import('./pages/DelegatePage'));

type AppState = 'INIT' | 'BINDING' | 'DASHBOARD' | 'CHECK_IN' | 'CHECK_IN_NOW' | 'AUDIT' | 'SETTINGS' | 'USAGES' | 'SALARY' | 'TEAM_ATTENDANCE' | 'SCHEDULE' | 'DELEGATE';

export const App = () => {
  const [state, setState] = useState<AppState>('INIT');
  const [lineUserId, setLineUserId] = useState<string>('');
  const [updateReady, setUpdateReady] = useState(false);
  useEffect(() => {
    const script = document.querySelector<HTMLScriptElement>('script[type=module][src]');
    if (!script || import.meta.env.DEV) return;
    const checkVersion = async () => {
      if (document.visibilityState !== 'visible' || !navigator.onLine) return;
      try {
        const response = await fetch('/', { cache: 'no-store' });
        if (!response.ok) return;
        const html = await response.text();
        const next = new DOMParser().parseFromString(html, 'text/html').querySelector('script[type=module][src]');
        if (next && next.getAttribute('src') !== script.getAttribute('src')) setUpdateReady(true);
      } catch { /* Offline. Check on the next foreground event. */ }
    };
    document.addEventListener('visibilitychange', checkVersion);
    return () => document.removeEventListener('visibilitychange', checkVersion);
  }, []);
  const [admin, setAdmin] = useState(false);
  const [empId, setEmpId] = useState<string>('');
  const [debugMsg, setDebugMsg] = useState<string>('Initializing...');
  // 代理模式：非 null 時，功能頁以此對象身分操作（薪資 / 個人設定除外）。
  // 注意：JWT token 仍是本人（actor），只是請求帶的 lineUserId 換成代理對象（target）。
  const [actingAs, setActingAs] = useState<{ lineUserId: string; empId: string } | null>(null);

  const effectiveLineUserId = actingAs ? actingAs.lineUserId : lineUserId;

  // Global API Error Handling (403 -> Binding)
  useEffect(() => {
    const interceptor = axios.interceptors.response.use(
      response => response,
      error => {
        const status = error.response && error.response.status;
        if (error.config?.url?.startsWith('/api/check-binding') || error.config?.url?.startsWith('/api/usages/')) return Promise.reject(error);
        if (status === 401 && !error.config?.url?.startsWith('/api/bind')) {
          clearSession();
          window.location.reload();
        } else if (status === 403 && error.response?.data?.message?.includes('綁定已失效')) {
          console.warn('403 detected, redirecting to binding page');
          setActingAs(null);
          setState('BINDING');
          window.history.replaceState({ page: 'BINDING' }, '', '#binding');
        }
        return Promise.reject(error);
      }
    );
    return () => axios.interceptors.response.eject(interceptor);
  }, []);

  // Handle Browser Back / Swipe Gestures
  useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      if (hasSession() && event.state && event.state.page) {
        setState(event.state.page);
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // Handle Re-entering the app (Foreground)
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && lineUserId && hasSession()) {
        console.log('App back to foreground, re-checking status...');
        void checkBinding(lineUserId, true).catch(() => window.location.reload());
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [lineUserId]);

  const navigate = (page: AppState) => {
    setState(page);
    window.history.pushState({ page }, '', '/#' + page.toLowerCase());
  };

  const back = () => {
    if (window.history.state?.direct) {
      window.history.replaceState({ page: 'DASHBOARD' }, '', '/#dashboard');
      setState('DASHBOARD');
      return;
    }
    window.history.back();
  };

  useEffect(() => {
    const initLiff = async () => {
      try {
        const liffId = import.meta.env.VITE_LIFF_ID;
        setDebugMsg(`LIFF ID: ${liffId?.substring(0, 5)}...`);
        
        if (!liffId || liffId === 'YOUR_LIFF_ID') {
          setDebugMsg('請設定 LINE LIFF ID');
          return;
        }

        const taskId = new URLSearchParams(location.search).get('task');
        if (taskId && /^\d+$/.test(taskId)) sessionStorage.setItem('openTask', taskId);
        if ('serviceWorker' in navigator) {
          navigator.serviceWorker.register('/sw.js').catch(() => setDebugMsg('裝置無法啟用推播'));
        }
        await liff.init({ liffId });

        const cachedUid = getLineUid();
        if (!liff.isLoggedIn() && !liff.isInClient() && cachedUid && hasSession()) {
          try {
            await checkBinding(cachedUid, true);
            setLineUserId(cachedUid);
            return;
          } catch {
            clearSession();
          }
        }
        if (!liff.isLoggedIn()) {
          if (window.location.hash) sessionStorage.setItem('resumePage', window.location.hash);
          liff.login();
          return;
        }

        const profile = await liff.getProfile();
        const userId = profile.userId;

        if (userId) {
            setLineUserId(userId);
            setLineUid(userId); // 記住，下次開啟免 LINE 登入
            checkBinding(userId);
        }

      } catch (error: any) {
        setDebugMsg(`Error: ${error.message}`);
        console.error('LIFF Init Error:', error);
      }
    };
    initLiff();
  }, []);

  const checkBinding = async (uid: string, cached = false) => {
    try {
      const res = await axios.get<ApiResponse>(`/api/check-binding?lineUserId=${uid}`, {
        headers: cached ? {} : { 'X-Line-Access': liff.getAccessToken() || '' }
      });
      if (res.data.success && res.data.data.isBound) {
        setAdmin(!!res.data.data.admin);
        setEmpId(res.data.data.empId);
        markSession();
        
        // Deep Linking Logic: Check if URL has a hash matching a page state
        const resume = sessionStorage.getItem('resumePage');
        sessionStorage.removeItem('resumePage');
        const initialHash = (resume || window.location.hash).substring(1).toUpperCase();
        const validStates: AppState[] = ['CHECK_IN', 'CHECK_IN_NOW', 'AUDIT', 'SETTINGS', 'SALARY', 'TEAM_ATTENDANCE', 'SCHEDULE'];
        
        if (validStates.includes(initialHash as any)) {
            setState(initialHash as AppState);
            const task = sessionStorage.getItem('openTask');
            sessionStorage.removeItem('openTask');
            const query = initialHash === 'SCHEDULE' && task ? '?task=' + task : '';
            window.history.replaceState({ page: initialHash, direct: true }, '', location.pathname + query + '#' + initialHash.toLowerCase());
        } else {
            setState('DASHBOARD');
            window.history.replaceState({ page: 'DASHBOARD' }, '', '#dashboard');
        }
      } else {
        setState('BINDING');
        window.history.replaceState({ page: 'BINDING' }, '', '#binding');
      }
    } catch (err: any) {
      if (cached) throw err;
      setState('INIT');
      setDebugMsg('LINE 驗證失敗，請重新整理或重新登入');
    }
  };

  return (
    <Suspense fallback={<FullScreenLoading text='載入頁面中...' />}>
      {updateReady && <button type="button" style={{ width: '100%', padding: 12, background: '#6f4e37', color: 'white' }}
        onClick={() => location.reload()}>新版已就緒，點此重新載入</button>}
      {actingAs && (
        <div style={{ position: 'sticky', top: 0, zIndex: 1000, background: '#E67E22', color: '#fff', padding: '6px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 13, fontWeight: 'bold' }}>
          <span>⚠️ 代理中：{actingAs.empId}（薪資/設定仍為本人）</span>
          <button type="button" onClick={() => setActingAs(null)} style={{ color: '#fff', textDecoration: 'underline', background: 'none', border: 'none', cursor: 'pointer', font: 'inherit', padding: 0 }}>退出</button>
        </div>
      )}
      {state === 'INIT' && <InitPage debugMsg={debugMsg} />}
      
      {state === 'BINDING' && (
        <BindingPage lineUserId={lineUserId} onSuccess={() => checkBinding(lineUserId)} />
      )}

      {state === 'DASHBOARD' && (
        <DashboardPage admin={admin}
          empId={empId}
          lineUserId={effectiveLineUserId}
          onNavigate={(page) => navigate(page)}
        />
      )}

      {state === 'CHECK_IN_NOW' && (
        <CheckInNowPage lineUserId={effectiveLineUserId} onBack={back} />
      )}

      {state === 'CHECK_IN' && (
        <CheckInPage lineUserId={effectiveLineUserId} onBack={back} />
      )}

      {state === 'AUDIT' && (
        <AuditPage lineUserId={effectiveLineUserId} onBack={back} />
      )}

      {state === 'SALARY' && (
        <SalaryPage lineUserId={lineUserId} onBack={back} />
      )}

      {state === 'TEAM_ATTENDANCE' && (
        <TeamAttendancePage lineUserId={effectiveLineUserId} onBack={back} />
      )}

      {state === 'SCHEDULE' && (
        <SchedulePage lineUserId={effectiveLineUserId} onBack={back} />
      )}

      {state === 'SETTINGS' && (
        <SettingsPage 
          lineUserId={lineUserId}
          empId={empId} 
          onBack={back} 
          onLogout={() => {
            clearSession();
            if (liff.isLoggedIn() && !liff.isInClient()) liff.logout();
            if ('serviceWorker' in navigator) {
              navigator.serviceWorker.getRegistration().then(reg => reg?.pushManager?.getSubscription())
                .then(subscription => subscription?.unsubscribe()).catch(() => {});
            }
            localStorage.removeItem('pushDevice');
            clearLineUid(); // 完整登出：清掉快取，下次開啟回到 LINE 登入
            setActingAs(null);
            setLineUserId('');
            setState('INIT');
            setDebugMsg('已登出，重新整理即可登入');
            window.history.replaceState({ page: 'INIT' }, '', '/');
          }}
        />
      )}

      {state === 'USAGES' && (
        <AdminPage onBack={back} />
      )}

      {state === 'DELEGATE' && (
        <DelegatePage
          onBack={back}
          onEnterProxy={(target) => { setActingAs(target); navigate('DASHBOARD'); }}
        />
      )}
    </Suspense>
  );
}
