import { NavLink, Outlet } from 'react-router-dom';
import { APP_NAME } from '@shared/constants';
import ExportDock from './ExportDock';

const NAV_ITEMS = [
  { to: '/', label: '首页', hint: '项目与状态', end: true },
  { to: '/editor', label: '编辑器', hint: '预览与时间线', end: false },
  { to: '/export', label: '导出', hint: '规格与空间预检', end: false },
  { to: '/settings', label: '设置', hint: '本地环境信息', end: false },
];

/** 应用外壳：左侧导航 + 内容区（单窗口，中文界面） */
export default function AppShell() {
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            轻
          </span>
          <span className="brand-text">
            <strong>{APP_NAME}</strong>
            <small>个人自用 · 本地剪辑</small>
          </span>
        </div>

        <nav className="nav" aria-label="主导航">
          {NAV_ITEMS.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) => (isActive ? 'nav-item is-active' : 'nav-item')}
            >
              <span className="nav-label">{item.label}</span>
              <span className="nav-hint">{item.hint}</span>
            </NavLink>
          ))}
        </nav>

        <div className="sidebar-bottom">
          <ExportDock />
          <div className="sidebar-footer">
            <span className="tag">M2 字幕与导出</span>
            <span className="muted">v0.1.0</span>
          </div>
        </div>
      </aside>

      <main className="main-area">
        <Outlet />
      </main>
    </div>
  );
}
