/** A problem PR desk found itself, already worded for the person using it. */
export abstract class DeskError extends Error {
  abstract readonly code: `desk.${string}`;
  readonly advice: string = "Run with --help to see what this command takes.";
  /** True when the same command could work later without a change. */
  readonly tryAgain: boolean = false;
}

/** A command was typed wrong. Shown with how to get it right, without a code. */
export class UsageError extends Error {
  override readonly name = "UsageError";
}

export class QueueError extends DeskError {
  override readonly name = "QueueError";
  readonly code = "desk.queue";
}

export class ModelChoiceError extends DeskError {
  override readonly name = "ModelChoiceError";
  readonly code = "desk.model_choice";
}

export class SessionError extends DeskError {
  override readonly name = "SessionError";
  readonly code = "desk.session";
  override readonly advice = "Delete the file to start again.";
}

export class ScreenshotError extends DeskError {
  override readonly name = "ScreenshotError";
  readonly code = "desk.screenshot";
}

/** Nothing has been saved for a command that was run with --offline. */
export class NothingSavedError extends DeskError {
  override readonly name = "NothingSavedError";
  readonly code = "desk.nothing_saved";
  override readonly advice = "Run the same command once without --offline.";
}

/** The model answered, but with something PR desk can't use. */
export class UnusableReplyError extends DeskError {
  override readonly name = "UnusableReplyError";
  readonly code = "desk.unusable_reply";
  override readonly advice = "Ask again, or pick another model with --model.";
  override readonly tryAgain = true;
}

export class BudgetReachedError extends DeskError {
  override readonly name = "BudgetReachedError";
  readonly code = "desk.budget_reached";
  override readonly advice: string;
  constructor(reason: string, spent: { calls: number; usd: number }) {
    super(reason);
    this.advice = `Spent $${spent.usd.toFixed(4)} over ${spent.calls} calls. Raise the limit with --budget.`;
  }
}
