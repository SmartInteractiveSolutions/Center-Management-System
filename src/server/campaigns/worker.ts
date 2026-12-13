import "server-only";

/**
 * Wakes the campaign worker for a branch (or every branch). A stub until the worker exists
 * (campaigns Task 4 replaces the body and keeps this signature); it does nothing for now.
 */
export async function kickWorker(centerId?: string): Promise<void> {
  void centerId;
}
