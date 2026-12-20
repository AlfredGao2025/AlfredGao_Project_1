import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import AppShell from './components/AppShell';
import ErrorBoundary from './components/ErrorBoundary';
import { ToastProvider } from './components/Toast';
import EditorPage from './pages/EditorPage';
import ExportPage from './pages/ExportPage';
import HomePage from './pages/HomePage';
import SettingsPage from './pages/SettingsPage';

/**
 * 应用壳：HashRouter + 四个页面骨架（DESK-01）。
 * 使用 Hash 路由，保证打包后通过 file:// 加载时路由可用。
 */
export default function App() {
  return (
    <ErrorBoundary>
      <ToastProvider>
        <HashRouter>
          <Routes>
            <Route element={<AppShell />}>
              <Route index element={<HomePage />} />
              <Route path="editor" element={<EditorPage />} />
              <Route path="export" element={<ExportPage />} />
              <Route path="settings" element={<SettingsPage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          </Routes>
        </HashRouter>
      </ToastProvider>
    </ErrorBoundary>
  );
}
