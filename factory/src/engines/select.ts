// Engine selection. The default comes from factory.config.json. The fake engine
// is used ONLY when the caller passed --allow-fake AND no credential is present:
// there is no silent fallback, because a run that quietly used scripted answers
// would read as a real result (CONTRACT; "a guard that cannot run must not look
// like a guard that passed").
import type { Engine } from './types.ts';

// CLAUDE_CODE_REMOTE / CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: inside a Claude Code
// cloud session `claude -p` is authenticated by the host with no key in env —
// that is where the factory's LLM agents run (GitHub Actions has no credential).
export const CREDENTIAL_ENV = [
  'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_REMOTE', 'CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST',
];

export function hasCredential(env: NodeJS.ProcessEnv): boolean {
  return CREDENTIAL_ENV.some((k) => typeof env[k] === 'string' && env[k] !== '');
}

export class EngineSelectionError extends Error {
  /** CONTRACT exit vocabulary: 3 = not configured / did not run. */
  exitCode = 3;
}

export interface SelectInput {
  configDefault?: string;          // engines.default
  requested?: string;              // --engine
  allowFake: boolean;              // --allow-fake
  env: NodeJS.ProcessEnv;
  factories: Record<string, () => Engine>;
}

export interface Selection { engine: Engine; name: string; reason: string }

export function selectEngine(input: SelectInput): Selection {
  const cred = hasCredential(input.env);
  const wanted = input.requested ?? input.configDefault ?? 'claude-code';
  const make = (name: string, reason: string): Selection => {
    const f = input.factories[name];
    if (!f) throw new EngineSelectionError(`unknown engine "${name}"`);
    return { engine: f(), name, reason };
  };
  if (wanted === 'fake') {
    if (!input.allowFake) throw new EngineSelectionError('engine "fake" requested without --allow-fake');
    if (cred) throw new EngineSelectionError('engine "fake" refused: a credential is present, so a real engine must be used');
    return make('fake', 'explicit --engine fake with --allow-fake and no credential');
  }
  if (cred) return make(wanted, 'credential present');
  if (input.allowFake) return make('fake', `no credential for ${wanted}; --allow-fake given`);
  throw new EngineSelectionError(
    `no credential for engine "${wanted}" (set one of ${CREDENTIAL_ENV.join(', ')}), ` +
    'and --allow-fake was not given; refusing to fall back silently');
}
