import type { Problem, StateResult } from '../shared/types.ts';

export interface ViewResult {
  id: string;
  label: string;
  change: string;
  status: StateResult['status'];
  problems: Problem[];
  errors: string[];
  note: string;
  hasShot: boolean;
  prompt: string;
}

/** What the server tells the page. */
export interface View {
  status: 'idle' | 'running' | 'done' | 'stopped' | 'failed';
  error: { message: string; needsLogin: boolean } | null;
  runId: number;
  /** The site a login window is open for. */
  loginOpen: string | null;
  run: {
    url: string; step: number; total: number; message: string; headline: string; nothing: boolean; canExport: boolean; blocked: string[]; hasNormal: boolean; results: ViewResult[];
  } | null;
}
