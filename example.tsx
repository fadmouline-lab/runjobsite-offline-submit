/**
 * Minimal wiring example: same `invokeEdgeFunction` instance for the provider (queue replay)
 * and for `useSubmitWithOfflineFallback` (live submit path).
 *
 * In your app, implement `invokeEdgeFunction` with `supabase.functions.invoke` plus timeout
 * (see `withTimeout` in `requestTimeout.ts` and your `supabaseFunctions` pattern).
 */

import React, { useMemo, useState } from "react";
import { Button, Text, View } from "react-native";
import {
  OfflineQueueProvider,
  type InvokeEdgeFunction,
} from "./OfflineQueueContext";
import { useSubmitWithOfflineFallback } from "./useSubmitWithOfflineFallback";

/** Replace with your Supabase-backed invoke + session from auth. */
function createExampleInvoke(): InvokeEdgeFunction {
  return async (name, body, options) => {
    // e.g. return invokeEdgeFunction(name, body, options);
    return {
      data: { success: true, echo: { name, body } },
      error: null,
    };
  };
}

function SubmitExample({
  invokeEdgeFunction,
}: {
  invokeEdgeFunction: InvokeEdgeFunction;
}) {
  const submit = useSubmitWithOfflineFallback(invokeEdgeFunction);

  const [last, setLast] = useState<string>("");

  return (
    <View style={{ padding: 16 }}>
      <Button
        title="Submit (strict success)"
        onPress={async () => {
          const result = await submit({
            functionName: "submit-example",
            payload: { idempotency_key: "demo-1", field: "value" },
            successMode: "strict",
          });
          setLast(JSON.stringify(result));
        }}
      />
      <Text style={{ marginTop: 12 }}>{last}</Text>
    </View>
  );
}

export function ExampleAppRoot() {
  const [sessionAccessToken] = useState<string | null>(
    "example-access-token"
  );
  const invokeEdgeFunction = useMemo(() => createExampleInvoke(), []);

  return (
    <OfflineQueueProvider
      sessionAccessToken={sessionAccessToken}
      invokeEdgeFunction={invokeEdgeFunction}
    >
      <SubmitExample invokeEdgeFunction={invokeEdgeFunction} />
    </OfflineQueueProvider>
  );
}
