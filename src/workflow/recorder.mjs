// Recording: wraps a Browser so each action of the agent becomes a workflow step.
import { WorkflowError } from './common.mjs';
import { describeTarget } from './match.mjs';

// ---------------------------------------------------------------------------
// Recording
// ---------------------------------------------------------------------------

/**
 * Wraps a Browser so that each action of the agent is recorded as a step.
 * Recording only works when actions go through these very functions - which is also the only
 * path the agent has, since MCP does not let it call CDP directly.
 */
export class Recorder {
  constructor(browser) {
    this.browser = browser;
    this.steps = [];
    this.startedAt = new Date().toISOString();
  }

  push(step) {
    this.steps.push(step);
    return step;
  }

  /** Turns a ref into a durable description AT RECORDING TIME: once the page changes it is too late. */
  async targetOf(ref) {
    const nodes = await this.browser.axNodes();
    const t = describeTarget(nodes, ref);
    if (!t) throw new WorkflowError(`Could not describe element ref=${ref}; it is no longer on the page`);
    return t;
  }

  toWorkflow(description = '') {
    return { description, steps: this.steps };
  }
}
