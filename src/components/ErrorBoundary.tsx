import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/** 全局错误边界：避免单个页面异常导致整个窗口白屏 */
export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // M0 只输出到控制台，后续随“本地日志”（DESK-02）落盘
    console.error('[轻剪] 渲染异常', error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="error-screen">
          <h1>界面出现异常</h1>
          <p className="muted">{this.state.error.message}</p>
          <button type="button" className="button primary" onClick={() => window.location.reload()}>
            重新加载界面
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
