# runjobsite-offline-submit

An offline-first submission queue for React Native / Expo field 
operations apps. Stores failed or offline form submissions in 
AsyncStorage and replays them automatically when connectivity 
is restored.

Built for RunJobsite. Field crews work in basements, tunnels, and 
dead zones. This queue ensures that a foreman's near-miss report, 
equipment inspection, or pre-task submission is never lost: even 
if it was submitted with no signal.

## What it does

- Queues any edge function submission when offline or when a 
  transient failure is detected (network error, timeout, 5xx)
- Distinguishes transient failures (retry) from definitive failures 
  (4xx, validation errors — do not retry)
- Processes the queue on reconnect and on app foreground
- Limits concurrency to 2 simultaneous replays
- Handles 401 mid-sync gracefully

## Forms that go through the queue

Near-miss reports, injury reports, property damage reports, 
observation reports, hauling requests, equipment inspections, 
extra work tickets, pre-task submissions, toolbox talk completions.

## Sync triggers

1. **Reconnect**: transition from offline to online
2. **App foreground**: returning to the app from background

## Stack

- React Native / Expo
- AsyncStorage (queue persistence)
- expo-network (connectivity detection)
- Supabase Edge Functions (replay target)

## Key pattern

```ts
// On submit
if (!isOnline) {
  enqueueSubmission({ functionName, payload });
  return;
}

// On transient failure
if (isTransientSubmissionFailure(result)) {
  enqueueSubmission({ functionName, payload });
}
```

The same payload that failed online is stored and replayed 
byte-for-byte when connectivity returns.
