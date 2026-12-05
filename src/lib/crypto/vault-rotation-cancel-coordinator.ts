/** Blocks vault encrypt-writes while rotation cancel reverts pending-key envelopes. */

let cancelInProgress = false;
let inFlightEncryptWrites = 0;
let cancelDoneResolvers: (() => void)[] = [];
let inFlightDrainResolve: (() => void) | null = null;

function notifyCancelDoneWaiters(): void {
  const waiters = cancelDoneResolvers;
  cancelDoneResolvers = [];
  for (const resolve of waiters) {
    resolve();
  }
}

function waitUntilCancelEnds(): Promise<void> {
  if (!cancelInProgress) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    cancelDoneResolvers.push(resolve);
  });
}

function maybeResolveInFlightDrain(): void {
  if (inFlightEncryptWrites === 0 && inFlightDrainResolve) {
    const resolve = inFlightDrainResolve;
    inFlightDrainResolve = null;
    resolve();
  }
}

async function drainInFlightEncryptWrites(): Promise<void> {
  if (inFlightEncryptWrites === 0) {
    return;
  }
  await new Promise<void>((resolve) => {
    inFlightDrainResolve = resolve;
    maybeResolveInFlightDrain();
  });
}

export function isVaultRotationCancelInProgress(): boolean {
  return cancelInProgress;
}

/** Wait for any in-flight rotation cancel to finish (encrypt-on-write paths). */
export async function waitForVaultRotationCancelToFinish(): Promise<void> {
  await waitUntilCancelEnds();
}

/** Run rotation cancel work after draining encrypt-writes and blocking new ones. */
export async function runVaultRotationCancelBarrier<T>(work: () => Promise<T>): Promise<T> {
  if (cancelInProgress) {
    throw new Error("vault_rotation_cancel_already_running");
  }
  cancelInProgress = true;
  await drainInFlightEncryptWrites();
  try {
    return await work();
  } finally {
    cancelInProgress = false;
    notifyCancelDoneWaiters();
  }
}

/** Encrypt-on-write decorator entry — serializes with rotation cancel. */
export async function withEncryptWriteLifecycle<T>(work: () => Promise<T>): Promise<T> {
  while (cancelInProgress) {
    await waitUntilCancelEnds();
  }
  inFlightEncryptWrites += 1;
  try {
    if (cancelInProgress) {
      await waitUntilCancelEnds();
    }
    return await work();
  } finally {
    inFlightEncryptWrites -= 1;
    maybeResolveInFlightDrain();
  }
}

export function resetVaultRotationCancelCoordinatorForTests(): void {
  cancelInProgress = false;
  inFlightEncryptWrites = 0;
  cancelDoneResolvers = [];
}