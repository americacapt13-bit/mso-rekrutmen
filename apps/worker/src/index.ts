import { ActiveApplicationStatuses, TerminalApplicationStatuses } from '@repo/shared-types';

async function bootstrap() {
  console.log('[Worker] Recruitment Management System background worker started');
  console.log(
    `[Worker] Loaded domain types: ${ActiveApplicationStatuses.length} active statuses, ${TerminalApplicationStatuses.length} terminal statuses`
  );
  console.log('[Worker] Worker runtime is active and awaiting jobs (Phase 0 Foundation)');

  const shutdown = () => {
    console.log('[Worker] Received termination signal, shutting down gracefully...');
    process.exit(0);
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

bootstrap().catch((err) => {
  console.error('[Worker] Fatal error during startup:', err);
  process.exit(1);
});
