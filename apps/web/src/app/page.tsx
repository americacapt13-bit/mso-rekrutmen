import { ActiveApplicationStatuses, TerminalApplicationStatuses } from '@repo/shared-types';

export default function HomePage() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center p-8 text-slate-800 dark:text-slate-100">
      <div className="max-w-2xl w-full rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/80 p-8 shadow-xl backdrop-blur-sm">
        <div className="flex items-center space-x-3 mb-6">
          <div className="h-3 w-3 rounded-full bg-emerald-500 animate-pulse" />
          <span className="text-xs uppercase tracking-wider font-semibold text-emerald-600 dark:text-emerald-400">
            Phase 0 Foundation Active
          </span>
        </div>

        <h1 className="text-3xl font-bold tracking-tight mb-2 text-slate-900 dark:text-white">
          Recruitment Management System
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mb-6">
          Modular Monolith Foundation — Clean Architecture & pnpm Workspaces
        </p>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
          <div className="rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 p-4">
            <h2 className="text-xs font-semibold uppercase text-slate-500 dark:text-slate-400 mb-2">
              Application Ports
            </h2>
            <p className="text-sm">
              <span className="font-mono font-medium text-blue-600 dark:text-blue-400">
                Next.js Web:
              </span>{' '}
              3000
            </p>
            <p className="text-sm">
              <span className="font-mono font-medium text-blue-600 dark:text-blue-400">
                NestJS API:
              </span>{' '}
              4000
            </p>
            <p className="text-xs text-slate-500 mt-2">
              API Rewrite:{' '}
              <code className="text-xs font-mono bg-slate-200 dark:bg-slate-700 px-1 py-0.5 rounded">
                /api/v1/:path*
              </code>
            </p>
          </div>

          <div className="rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 p-4">
            <h2 className="text-xs font-semibold uppercase text-slate-500 dark:text-slate-400 mb-2">
              Shared Types Enums
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Active Statuses ({ActiveApplicationStatuses.length}):{' '}
              <span className="font-mono">{ActiveApplicationStatuses.join(', ')}</span>
            </p>
            <p className="text-xs text-slate-600 dark:text-slate-300 mt-2">
              Terminal Statuses ({TerminalApplicationStatuses.length}):{' '}
              <span className="font-mono">{TerminalApplicationStatuses.join(', ')}</span>
            </p>
          </div>
        </div>

        <div className="text-xs text-slate-500 dark:text-slate-400 border-t border-slate-100 dark:border-slate-800 pt-4">
          Status: Ready for Phase 1 verification.
        </div>
      </div>
    </main>
  );
}
