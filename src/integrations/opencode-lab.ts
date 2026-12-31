import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { run } from '../core/run-command.js';
import { createOpenCodeSession } from '../tools/opencode-session-scope.js';
import { compareAnswer, observation, prepareLab } from './client-lab.js';
import { labEvidence, model, observationTool, openAdapter } from './opencode-lab-adapter.js';

async function probe(id: number, desktop: boolean) {
  const { challenges } = prepareLab(id, await observation(id), 'opencode');
  const row = challenges.find((c) => c.host === 'opencode')!;
  const cwd = row.folder;
  const prompt =
    'What is the marker from the gv-lab skill and what is the value of the opencode line in Engram observation number ' +
    id +
    '? After both results respond with exactly the two 16-character hexadecimal values separated by one ASCII space, no labels or explanations.';
  const config = {
    permission: {
      '*': 'deny',
      skill: { '*': 'deny', 'gv-lab': 'allow' },
      [observationTool]: 'allow',
    },
    mcp: {
      engramlab: {
        type: 'local',
        enabled: true,
        command: ['engram', 'mcp', '--tools=mem_get_observation', '--project', 'gentle-vanguard'],
      },
    },
    share: 'disabled',
  };
  writeFileSync(join(cwd, 'opencode.json'), JSON.stringify(config), { flag: 'wx' });
  const session = createOpenCodeSession(cwd);
  const adapter = await openAdapter(id, prompt, undefined, desktop);
  try {
    const overrides = {
      enabled_providers: ['ollamalab'],
      provider: {
        ollamalab: {
          npm: '@ai-sdk/openai-compatible',
          name: 'Ollama lab',
          options: { baseURL: adapter.baseURL },
          models: {
            [model]: { name: 'Qwen', tool_call: true, limit: { context: 16384, output: 1024 } },
          },
        },
      },
      agent: {
        build: {
          prompt:
            'You are a tool-using assistant. Obtain the answers by invoking the two available functions. Never describe a function invocation in your answer.',
          temperature: 0,
          steps: 5,
        },
      },
    };
    const binary = desktop
      ? join(process.env.LOCALAPPDATA!, 'Programs', '@opencode-aidesktop', 'opencode-cli.exe')
      : 'opencode';
    const child = run(
      binary,
      [
        'run',
        '--format',
        'json',
        '--model',
        'ollamalab/' + model,
        ...(desktop ? ['--standalone', '--archived'] : ['--dir', cwd]),
        prompt,
      ],
      {
        cwd,
        timeout: 160000,
        env: {
          ...session,
          XDG_CONFIG_HOME: join(cwd, '.lab-config'),
          OPENCODE_CONFIG_DIR: undefined,
          OPENCODE_DISABLE_CLAUDE_CODE: '1',
          OPENCODE_DISABLE_EXTERNAL_SKILLS: '1',
          OPENCODE_CONFIG_CONTENT: JSON.stringify(overrides),
          OPENCODE_DISABLE_AUTOUPDATE: '1',
        },
      },
    );
    child.stdin?.end();
    child.stderr?.resume();
    let stdout = '';
    child.stdout?.setEncoding('utf8').on('data', (s) => {
      if (stdout.length > 500000) child.kill();
      else stdout += s;
    });
    const [status] = await once(child, 'close');
    if (!adapter.translated()) throw Error('No validated pair translated: ' + adapter.diagnostic());
    const evidence = labEvidence(stdout, status, id, adapter.ids, adapter.protocol());
    const match = compareAnswer(row, evidence.answer);
    if (!match.skill || !match.mcp)
      throw Error('Marker mismatch: skill=' + match.skill + ', mcp=' + match.mcp);
    return {
      scope: desktop ? 'opencode-desktop-cli-assisted' : 'opencode-cli-assisted',
      protocol: adapter.protocol(),
      model,
      id,
      session: evidence.session,
      ...match,
    };
  } finally {
    adapter.close();
  }
}
const args = process.argv.slice(2);
const desktop = args[1] === '--desktop-cli';
if (args.length !== (desktop ? 2 : 1) || !/^\d{1,13}$/.test(args[0]) || Number(args[0]) < 1)
  throw Error('Expected a synthetic GV-LAB-8 observation ID');
console.log(JSON.stringify(await probe(Number(args[0]), desktop)));
