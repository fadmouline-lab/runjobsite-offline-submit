/**
 * Offline submission queue: storage, network detection, sync worker, and public API.
 *
 * Queue key: `offline_submission_queue` (AsyncStorage).
 * Backup key: `offline_submission_queue_backup` (single key, overwritten on corruption; diagnostic only).
 * Form agents should use: enqueueSubmission({ functionName, payload }), isOnline, getPendingCount().
 * Open Day (submit-pre-task) may enqueue when offline; Close Day remains internet-only unless changed later.
 *
 * Large payloads: AsyncStorage has size limits (~6MB on some platforms). Forms that send base64
 * photos/voice can produce large payloads; very large submissions may need future handling
 * (e.g. separate blob store). For now we store as-is.
 */

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Alert, AppState, type AppStateStatus } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useNetworkState } from "expo-network";
import { FunctionsHttpError } from "@supabase/supabase-js";

const QUEUE_STORAGE_KEY = "offline_submission_queue";
const QUEUE_BACKUP_KEY = QUEUE_STORAGE_KEY + "_backup";
const QUEUE_READ_ERROR_MESSAGE = "Sync had an issue. Some pending items may have been reset.";
const SYNC_CONCURRENCY = 2;

/** Portable: same shape as app `InvokeEdgeFunctionOptions` for drop-in wiring. */
export interface InvokeEdgeFunctionOptions {
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export type InvokeEdgeFunction = (
  name: string,
  body: unknown,
  options?: InvokeEdgeFunctionOptions
) => Promise<{ data: unknown; error: unknown }>;

export interface QueueItem {
  id: string;
  functionName: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface OfflineQueueContextValue {
  enqueueSubmission: (args: {
    functionName: string;
    payload: Record<string, unknown>;
  }) => Promise<QueueItem>;
  isOnline: boolean;
  getPendingCount: () => number;
  queueReadError: string | null;
  sessionExpiredDuringSync: boolean;
  clearSessionExpiredFlag: () => void;
}

const OfflineQueueContext = createContext<OfflineQueueContextValue | null>(
  null
);

async function setPendingSubmissions(items: QueueItem[]): Promise<void> {
  await AsyncStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(items));
}

function generateId(): string {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function useOfflineQueue(): OfflineQueueContextValue {
  const ctx = useContext(OfflineQueueContext);
  if (!ctx) {
    throw new Error("useOfflineQueue must be used within OfflineQueueProvider");
  }
  return ctx;
}

export function useIsOnline(): boolean {
  const ctx = useContext(OfflineQueueContext);
  return ctx?.isOnline ?? false;
}

export function usePendingCount(): number {
  const ctx = useContext(OfflineQueueContext);
  return ctx?.getPendingCount() ?? 0;
}

type Props = {
  children: ReactNode;
  /** Injectable session token (e.g. from your auth layer). Sync is skipped when null/empty. */
  sessionAccessToken: string | null;
  /** Injectable edge-function invoke (e.g. wrap `supabase.functions.invoke` + timeout). */
  invokeEdgeFunction: InvokeEdgeFunction;
};

export function OfflineQueueProvider({
  children,
  sessionAccessToken,
  invokeEdgeFunction,
}: Props) {
  const networkState = useNetworkState();
  const isOnline =
    networkState.isConnected === true &&
    networkState.isInternetReachable !== false;

  const [pendingCount, setPendingCount] = useState(0);
  const [queueReadError, setQueueReadError] = useState<string | null>(null);
  const [sessionExpiredDuringSync, setSessionExpiredDuringSync] = useState(false);
  const prevOnlineRef = useRef(isOnline);
  const isSyncingRef = useRef(false);
  const mountedRef = useRef(true);
  const writeLockRef = useRef<Promise<void>>(Promise.resolve());
  const invokeRef = useRef(invokeEdgeFunction);
  useEffect(() => {
    invokeRef.current = invokeEdgeFunction;
  }, [invokeEdgeFunction]);

  const getPendingSubmissions = useCallback(async (): Promise<QueueItem[]> => {
    let raw: string | null = null;
    try {
      raw = await AsyncStorage.getItem(QUEUE_STORAGE_KEY);
      if (!raw) {
        setQueueReadError(null);
        return [];
      }
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) {
        if (raw.length > 0) {
          await AsyncStorage.setItem(QUEUE_BACKUP_KEY, raw);
        }
        setQueueReadError(QUEUE_READ_ERROR_MESSAGE);
        return [];
      }
      setQueueReadError(null);
      return parsed as QueueItem[];
    } catch {
      if (raw && raw.length > 0) {
        await AsyncStorage.setItem(QUEUE_BACKUP_KEY, raw);
      }
      setQueueReadError(QUEUE_READ_ERROR_MESSAGE);
      return [];
    }
  }, []);

  const runSerialized = useCallback(
    async <T,>(step: () => Promise<T>): Promise<T> => {
      const prev = writeLockRef.current;
      let resolve: () => void;
      const next = new Promise<void>((r) => {
        resolve = r;
      });
      writeLockRef.current = next;
      await prev;
      try {
        const result = await step();
        return result;
      } finally {
        resolve!();
      }
    },
    []
  );

  const refreshPendingCount = useCallback(async () => {
    if (!mountedRef.current) return;
    const items = await getPendingSubmissions();
    if (mountedRef.current) setPendingCount(items.length);
  }, [getPendingSubmissions]);

  const removeSubmission = useCallback(
    async (id: string): Promise<void> => {
      await runSerialized(async () => {
        const items = await getPendingSubmissions();
        const next = items.filter((i) => i.id !== id);
        await setPendingSubmissions(next);
        if (mountedRef.current) setPendingCount(next.length);
      });
    },
    [getPendingSubmissions, runSerialized]
  );

  const enqueueSubmission = useCallback(
    async (args: {
      functionName: string;
      payload: Record<string, unknown>;
    }): Promise<QueueItem> => {
      return runSerialized(async () => {
        const items = await getPendingSubmissions();
        const item: QueueItem = {
          id: generateId(),
          functionName: args.functionName,
          payload: args.payload,
          createdAt: new Date().toISOString(),
        };
        items.push(item);
        await setPendingSubmissions(items);
        if (mountedRef.current) setPendingCount(items.length);
        return item;
      });
    },
    [getPendingSubmissions, runSerialized]
  );

  const processQueue = useCallback(async () => {
    if (isSyncingRef.current) return;
    isSyncingRef.current = true;
    try {
      if (!sessionAccessToken) {
        isSyncingRef.current = false;
        return;
      }
      const items = await getPendingSubmissions();
      const sorted = [...items].sort(
        (a, b) =>
          new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
      );
      const token = sessionAccessToken;
      const authHeaders = { Authorization: `Bearer ${token}` };
      let stopped = false;
      for (let i = 0; i < sorted.length && !stopped && mountedRef.current; i += SYNC_CONCURRENCY) {
        const chunk = sorted.slice(i, i + SYNC_CONCURRENCY);
        const results = await Promise.all(
          chunk.map((item) =>
            invokeRef.current(item.functionName, item.payload, { headers: authHeaders })
          )
        );
        for (let j = 0; j < chunk.length; j++) {
          const { data, error } = results[j];
          const is401 =
            error instanceof FunctionsHttpError &&
            (error.context as Response | undefined)?.status === 401;
          if (is401) {
            setSessionExpiredDuringSync(true);
            stopped = true;
            break;
          }
          const success = !error && !(data && (data as { error?: unknown }).error);
          if (success) {
            await removeSubmission(chunk[j].id);
          }
        }
      }
      await refreshPendingCount();
    } finally {
      isSyncingRef.current = false;
    }
  }, [sessionAccessToken, getPendingSubmissions, removeSubmission, refreshPendingCount]);

  const clearSessionExpiredFlag = useCallback(() => {
    setSessionExpiredDuringSync(false);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    refreshPendingCount();
    return () => {
      mountedRef.current = false;
    };
  }, [refreshPendingCount]);

  useEffect(() => {
    if (isOnline && !prevOnlineRef.current) {
      processQueue();
    }
    prevOnlineRef.current = isOnline;
  }, [isOnline, processQueue]);

  // Use a ref so the listener doesn't need to be torn down/re-added when processQueue changes
  const processQueueRef = useRef(processQueue);
  useEffect(() => { processQueueRef.current = processQueue; }, [processQueue]);
  useEffect(() => {
    const subscription = AppState.addEventListener(
      "change",
      (nextState: AppStateStatus) => {
        if (nextState === "active") processQueueRef.current();
      }
    );
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (queueReadError) {
      Alert.alert("Queue sync issue", QUEUE_READ_ERROR_MESSAGE, [
        { text: "OK", onPress: () => setQueueReadError(null) },
      ]);
    }
  }, [queueReadError]);

  const getPendingCount = useCallback(() => pendingCount, [pendingCount]);

  const value: OfflineQueueContextValue = {
    enqueueSubmission,
    isOnline,
    getPendingCount,
    queueReadError,
    sessionExpiredDuringSync,
    clearSessionExpiredFlag,
  };

  return (
    <OfflineQueueContext.Provider value={value}>
      {children}
    </OfflineQueueContext.Provider>
  );
}
