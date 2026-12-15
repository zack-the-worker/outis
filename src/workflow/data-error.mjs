// The error every data job throws for bad data or input (as opposed to broken code).

/** Every error from the data modules. Same kind as `WorkflowError` so callers can tell
 * "bad data/input" from "broken code". */
export class DataError extends Error {}
