import { stateInfo, type Run, type StateResult } from './types.ts';

export function fixPrompt(run: Run, result: StateResult): string {
  const calls = run.calls.filter((c) => result.targets.includes(c.key));
  const out = [
    result.state === 'colours' || result.state === 'spacing' || result.state === 'type'
      ? `The page ${run.path} does not follow its design system consistently. Find the cause in this codebase and fix it.`
      : `The page ${run.path} breaks when ${{ design: '', data: 'its data is unusual', language: 'its language changes', access: 'people use a keyboard or a screen reader', input: 'its forms are used in unexpected ways' }[stateInfo(result.state).mode]}. Find the cause in this codebase and fix it.`,
    '',
    result.scenario
      ? `What was tested: "${result.name}". The call returned status ${result.scenario.status}${result.scenario.delay ? ` after ${result.scenario.delay} seconds` : ''}.`
      : `What was tested: ${stateInfo(result.state).change}.`,
    '',
    'What went wrong:',
    ...result.problems.map((p) => `- ${p.title}${p.severity === 'check' ? ' (needs checking)' : ''}: ${p.detail}`),
    '',
    'What should happen:',
    ...result.problems.map((p) => `- ${p.expected}`),
  ];
  if (result.errors.length) out.push('', 'Uncaught errors:', ...result.errors.map((e) => `- ${e}`));
  if (calls.length) out.push('', 'API calls involved, with normal response fields and types:');
  for (const c of calls) out.push(`- ${c.method} ${new URL(c.key).pathname}`, '```json', JSON.stringify(c.shape, null, 2), '```');
  out.push('', "Keep the page's normal behaviour the same, and follow the patterns already used in the codebase.");
  return out.join('\n');
}
