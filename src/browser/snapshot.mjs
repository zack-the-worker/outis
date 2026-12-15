// The accessibility snapshot: which roles get a ref, and how the CDP accessibility tree becomes the indented text
// the model reads. The ref is exactly the backendDOMNodeId.
import { clean } from './common.mjs';
import { cut } from './evaluate.mjs';

// Roles the agent can click or type into: they get a ref in the snapshot.
export const INTERACTIVE = new Set([
  'button', 'link', 'textbox', 'searchbox', 'combobox', 'checkbox', 'radio', 'switch', 'slider',
  'spinbutton', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'listbox', 'treeitem',
]);
// Roles that carry no meaning: the line is dropped but the children are still walked.
export const TRANSPARENT = new Set(['none', 'generic', 'presentation', 'InlineTextBox', 'LineBreak', 'RootWebArea']);
export const SHOWN_PROPS = ['level', 'checked', 'expanded', 'selected', 'disabled', 'required', 'invalid'];
export const MAX_SNAPSHOT_CHARS = 40000;

// Turns the CDP accessibility tree into indented text. The ref is exactly the backendDOMNodeId.
export function renderAxTree(nodes) {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const lines = [];
  const kids = (n) => (n.childIds ?? []).map((id) => byId.get(id)).filter(Boolean);
  const walk = (node, depth, parentName) => {
    const role = node.role?.value ?? '';
    const name = clean(node.name?.value);
    if (role === 'StaticText') {
      if (name && name !== parentName) lines.push(`${'  '.repeat(depth)}- text: ${name}`);
      return;
    }
    if (node.ignored || TRANSPARENT.has(role)) {
      for (const c of kids(node)) walk(c, depth, parentName);
      return;
    }
    let line = `${'  '.repeat(depth)}- ${role}`;
    if (name) line += ` "${name}"`;
    const value = clean(node.value?.value, 80);
    if (value) line += ` value="${value}"`;
    for (const p of node.properties ?? []) {
      const v = p.value?.value;
      if (SHOWN_PROPS.includes(p.name) && v !== false && v !== 'false' && v !== undefined) line += ` [${p.name}${v === true ? '' : `=${v}`}]`;
    }
    const focusable = node.properties?.some((p) => p.name === 'focusable' && p.value?.value === true);
    if ((INTERACTIVE.has(role) || focusable) && node.backendDOMNodeId) line += ` [ref=${node.backendDOMNodeId}]`;
    // An element with no name whose children are only text (for example a paragraph): merge the text onto the same line.
    const children = kids(node);
    const textOnly = !name && children.length > 0 && children.every((c) => c.role?.value === 'StaticText');
    if (textOnly) {
      lines.push(`${line}: ${clean(children.map((c) => c.name?.value ?? '').join(' '), 400)}`);
      return;
    }
    lines.push(line);
    for (const c of children) walk(c, depth + 1, name);
  };
  if (nodes[0]) walk(nodes[0], 0, '');
  let text = lines.join('\n');
  if (text.length > MAX_SNAPSHOT_CHARS) {
    const kept = text.slice(0, MAX_SNAPSHOT_CHARS);
    const cut = kept.slice(0, kept.lastIndexOf('\n'));
    text = `${cut}\n… snapshot truncated: ${lines.length - cut.split('\n').length} more lines not shown`;
  }
  return text || '(empty page)';
}
