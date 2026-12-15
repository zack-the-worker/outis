// Workflow files on disk: list, read, write (validated) and delete <data>/workflows/<name>.json.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WorkflowError } from './common.mjs';
import { paramsOf } from './params.mjs';
import { validate, isValidWorkflowName } from './validate.mjs';

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------



export function createStore(root) {
  const dir = join(root, 'workflows');
  const fileOf = (name) => {
    if (!isValidWorkflowName(name)) throw new WorkflowError(`Invalid workflow name: "${name}"`);
    return join(dir, `${name}.json`);
  };

  return {
    dir,
    list() {
      if (!existsSync(dir)) return [];
      return readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => f.slice(0, -5))
        .filter(isValidWorkflowName)
        .sort();
    },
    has(name) {
      return existsSync(fileOf(name));
    },
    read(name) {
      const file = fileOf(name);
      if (!existsSync(file)) throw new WorkflowError(`No workflow "${name}"`);
      let wf;
      try {
        wf = JSON.parse(readFileSync(file, 'utf8'));
      } catch (e) {
        throw new WorkflowError(`Workflow "${name}" is corrupt: ${e.message}`);
      }
      return { ...wf, name, params: paramsOf(wf) };
    },
    write(name, wf) {
      validate(wf);
      const file = fileOf(name);
      mkdirSync(dir, { recursive: true });
      const body = {
        name,
        description: wf.description ?? '',
        createdAt: wf.createdAt ?? new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        steps: wf.steps,
      };
      // Write to a temp file, then rename: never leave a half-written file behind.
      writeFileSync(`${file}.tmp`, JSON.stringify(body, null, 2) + '\n');
      renameSync(`${file}.tmp`, file);
      return { ...body, params: paramsOf(body) };
    },
    remove(name) {
      const file = fileOf(name);
      if (!existsSync(file)) throw new WorkflowError(`No workflow "${name}"`);
      rmSync(file, { force: true });
    },
  };
}
