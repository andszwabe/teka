import React from 'react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/**
 * Root error boundary so an unexpected render error displays a recoverable message
 * rather than unmounting the entire application and leaving a blank window.
 */
export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[TEKA] Uncaught render error:', error, info.componentStack);
  }

  private readonly handleReset = (): void => {
    this.setState({ error: null });
  };

  render(): React.ReactNode {
    if (!this.state.error) {
      return this.props.children;
    }

    const message = this.state.error.message || String(this.state.error);

    return (
      <div
        role="alert"
        data-testid="error-boundary-panel"
        style={{
          height: '100%',
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '24px',
          backgroundColor: 'var(--surface-app)',
          color: 'var(--text-primary)',
        }}
      >
        <div
          style={{
            maxWidth: '420px',
            width: '100%',
            padding: '20px',
            border: '1px solid var(--border-hairline)',
            backgroundColor: 'var(--surface-app)',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}
        >
          <div style={{ fontSize: '14px', fontWeight: 500, color: 'var(--text-primary)' }}>
            Something went wrong in this view.
          </div>
          <div
            data-testid="error-boundary-message"
            style={{
              fontSize: '12px',
              color: 'var(--alert-error)',
              wordBreak: 'break-word',
            }}
          >
            {message}
          </div>
          <div>
            <button
              type="button"
              data-testid="error-boundary-retry"
              onClick={this.handleReset}
              style={{
                height: '28px',
                padding: '0 12px',
                fontSize: '12px',
                border: '1px solid var(--border-hairline)',
                backgroundColor: 'var(--surface-app)',
                color: 'var(--text-primary)',
                cursor: 'pointer',
              }}
            >
              Try again
            </button>
          </div>
        </div>
      </div>
    );
  }
}
