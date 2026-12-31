/** Opt-in lab only. Desktop advertises these even when browser_* is denied. */
import { model, observationTool } from './opencode-lab-adapter.js';

const discarded = new Set<string>([
  'browser_back',
  'browser_check',
  'browser_click',
  'browser_console',
  'browser_cpu_analyze',
  'browser_cpu_start',
  'browser_cpu_stop',
  'browser_dialog',
  'browser_drag',
  'browser_evaluate',
  'browser_files_drop',
  'browser_files_get',
  'browser_files_list',
  'browser_files_upload',
  'browser_fill',
  'browser_fill_form',
  'browser_find',
  'browser_forward',
  'browser_frames',
  'browser_heap_compare',
  'browser_heap_object',
  'browser_heap_query',
  'browser_heap_snapshot',
  'browser_heap_summary',
  'browser_hover',
  'browser_lighthouse',
  'browser_navigate',
  'browser_network_get',
  'browser_network_list',
  'browser_press',
  'browser_reload',
  'browser_screenshot',
  'browser_scroll',
  'browser_select',
  'browser_snapshot',
  'browser_stop',
  'browser_tabs_close',
  'browser_tabs_focus',
  'browser_tabs_list',
  'browser_tabs_open',
  'browser_trace_analyze',
  'browser_trace_start',
  'browser_trace_stop',
  'browser_wait',
]);

export function desktopLabTools(tools: unknown): unknown[] {
  if (!Array.isArray(tools) || tools.length > discarded.size + 2) throw Error('Invalid catalog');
  const seen = new Set<string>();
  const pair = tools.filter((tool) => {
    const name = tool?.function?.name;
    if (tool?.type !== 'function' || typeof name !== 'string' || seen.has(name))
      throw Error('Malformed or duplicate definition');
    seen.add(name);
    if (discarded.has(name)) return false;
    if (name !== observationTool && name !== 'skill') throw Error('Unknown desktop tool');
    return true;
  });
  if (pair.length !== 2) throw Error('Missing lab tool');
  return pair;
}

/** Only Qwen 2.5 Coder in the isolated Desktop lab. Pass the result to openAdapter. */
export function desktopLabRequest(request: Record<string, unknown>) {
  if (request.model !== model) throw Error('Unexpected lab model');
  const filtered: Record<string, unknown> = { ...request, tools: desktopLabTools(request.tools) };
  if (filtered.reasoning_effort === 'medium') delete filtered.reasoning_effort;
  return filtered;
}
