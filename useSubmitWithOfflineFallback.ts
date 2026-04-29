import { useCallback } from 'react';
import { useOfflineQueue, type InvokeEdgeFunctionOptions, type InvokeEdgeFunction } from './OfflineQueueContext';
import {
  formatDefinitiveSubmitMessage,
  isInvokeSuccessForOfflineFallback,
  isTransientSubmissionFailure,
  type SubmitInvokeSuccessMode,
} from './submissionOfflineFallback';

export type SubmitWithOfflineFallbackResult =
  | { outcome: 'success'; data: unknown }
  | { outcome: 'queued' }
  | { outcome: 'definitive'; message: string; data?: unknown; error?: unknown };

/**
 * Invokes an edge function when online; on transient failure (timeout, network, 5xx),
 * enqueues the same payload (preserving `idempotency_key`) for later sync like an offline submit.
 *
 * @param invokeEdgeFunction — Injectable invoke (same implementation you pass to `OfflineQueueProvider`).
 */
export function useSubmitWithOfflineFallback(invokeEdgeFunction: InvokeEdgeFunction) {
  const { enqueueSubmission } = useOfflineQueue();

  return useCallback(
    async (args: {
      functionName: string;
      payload: Record<string, unknown>;
      invokeOptions?: InvokeEdgeFunctionOptions;
      /** default `strict` — matches `data.success === true` forms */
      successMode?: SubmitInvokeSuccessMode;
    }): Promise<SubmitWithOfflineFallbackResult> => {
      const { data, error } = await invokeEdgeFunction(
        args.functionName,
        args.payload,
        args.invokeOptions
      );

      const mode: SubmitInvokeSuccessMode = args.successMode ?? 'strict';

      if (isInvokeSuccessForOfflineFallback(data, error, mode)) {
        return { outcome: 'success', data };
      }

      if (isTransientSubmissionFailure(error, data)) {
        await enqueueSubmission({
          functionName: args.functionName,
          payload: args.payload,
        });
        return { outcome: 'queued' };
      }

      return {
        outcome: 'definitive',
        message: formatDefinitiveSubmitMessage(error, data),
        data,
        error,
      };
    },
    [enqueueSubmission, invokeEdgeFunction]
  );
}
