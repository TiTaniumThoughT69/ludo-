import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Unexpected error occurred.',
    };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="h-full w-full bg-black text-white flex flex-col items-center justify-center p-6 text-center space-y-4">
          <div className="text-base font-bold text-rose-400">Something went wrong</div>
          <p className="text-xs text-slate-400 max-w-xs break-words">
            Please reload to continue safely.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="px-5 py-2.5 rounded-xl bg-indigo-500 hover:bg-indigo-600 text-xs font-bold text-white"
          >
            Reload App
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
