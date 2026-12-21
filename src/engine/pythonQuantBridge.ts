import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';

export interface PythonBridgeResult<T = any> {
  ok: boolean;
  error?: string;
  [key: string]: any;
}

function resolvePythonExecutable(projectRoot: string): string {
  const winVenv = path.join(projectRoot, '.venv', 'Scripts', 'python.exe');
  if (fs.existsSync(winVenv)) return winVenv;
  const unixVenv = path.join(projectRoot, '.venv', 'bin', 'python');
  if (fs.existsSync(unixVenv)) return unixVenv;
  return 'python';
}

/**
 * Executes a command against `python/quant_bridge.py` using the project's `.venv` Python 3.12 runtime.
 */
export type PythonBridgeCommand =
  | 'robustness_gate'
  | 'edgar_filings'
  | 'hyperliquid_markets'
  | 'repo_status'
  | 'macro_news_intel'
  | 'macro_news_replay'
  | 'superbrain_eval'
  | 'superbrain_validate'
  | 'backtest_py'
  | 'alphalens_ic';

export function runPythonQuantBridge<T = any>(
  command: PythonBridgeCommand,
  payload: Record<string, any> = {},
  timeoutMs = 45000
): Promise<PythonBridgeResult<T>> {
  if (process.env.DISABLE_PYTHON_BRIDGE === 'true') {
    return Promise.resolve({ ok: false, error: 'Python quant bridge disabled (DISABLE_PYTHON_BRIDGE=true)' });
  }
  const projectRoot = path.resolve(__dirname, '..', '..');
  const pythonExe = resolvePythonExecutable(projectRoot);
  const scriptPath = path.join(projectRoot, 'python', 'quant_bridge.py');

  return new Promise((resolve) => {
    if (!fs.existsSync(scriptPath)) {
      resolve({ ok: false, error: `Python bridge script not found at ${scriptPath}` });
      return;
    }

    const child = spawn(pythonExe, [scriptPath], {
      cwd: projectRoot,
      stdio: ['pipe', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGTERM');
        resolve({ ok: false, error: `Python bridge timed out after ${timeoutMs}ms` });
      }
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ ok: false, error: err.message });
      }
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(stdout.trim() || '{}');
        resolve(parsed);
      } catch {
        resolve({
          ok: false,
          error: stderr.trim() || stdout.trim() || `Python bridge exited with code ${code}`
        });
      }
    });

    child.stdin.write(JSON.stringify({ command, payload }));
    child.stdin.end();
  });
}
