import fs from 'node:fs';
import path from 'node:path';

const ENV_FILE = path.join(process.cwd(), '.env');

function parseEnvLine(line: string): [string, string] | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) return null;
  const idx = trimmed.indexOf('=');
  if (idx <= 0) return null;
  const key = trimmed.slice(0, idx).trim();
  let val = trimmed.slice(idx + 1).trim();
  if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
    val = val.slice(1, -1);
  }
  return [key, val];
}

export function loadDotEnv(): void {
  if (!fs.existsSync(ENV_FILE)) return;
  const content = fs.readFileSync(ENV_FILE, 'utf8');
  for (const line of content.split(/\r?\n/)) {
    const parsed = parseEnvLine(line);
    if (!parsed) continue;
    const [key, val] = parsed;
    // Allow explicit runtime PORT override, while letting project .env take precedence for app config (like LLM_*)
    if (key === 'PORT' && process.env.PORT) continue;
    if (key.startsWith('LLM_') || process.env[key] === undefined || process.env[key] === '') {
      process.env[key] = val;
    }
  }
}

const ENV_KEY_PATTERN = /^[A-Z0-9_]+$/;
// Reject CR, LF, NUL, and other ASCII control chars to prevent .env newline injection
const ENV_VALUE_CONTROL_CHARS = /[\r\n\0\x01-\x08\x0b\x0c\x0e-\x1f\x7f]/;

export class EnvValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EnvValidationError';
  }
}

export function validateEnvEntry(key: string, val: unknown): string {
  if (!ENV_KEY_PATTERN.test(key)) {
    throw new EnvValidationError(`Invalid env key "${key}": must match /^[A-Z0-9_]+$/`);
  }
  if (typeof val !== 'string') {
    throw new EnvValidationError(`Invalid env value for "${key}": must be a string`);
  }
  if (ENV_VALUE_CONTROL_CHARS.test(val)) {
    throw new EnvValidationError(`Invalid env value for "${key}": control characters and newlines are not allowed`);
  }
  return val;
}

export function saveEnvVars(updates: Record<string, string>): void {
  // Validate all entries BEFORE touching disk or process.env
  const validatedEntries: Array<[string, string]> = [];
  for (const [key, val] of Object.entries(updates)) {
    validatedEntries.push([key, validateEnvEntry(key, val)]);
  }

  let lines: string[] = [];
  if (fs.existsSync(ENV_FILE)) {
    lines = fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/);
  } else {
    const exampleFile = path.join(process.cwd(), '.env.example');
    if (fs.existsSync(exampleFile)) {
      lines = fs.readFileSync(exampleFile, 'utf8').split(/\r?\n/);
    }
  }

  const remaining = new Map(validatedEntries);
  const nextLines = lines.map((line) => {
    const parsed = parseEnvLine(line);
    if (!parsed) return line;
    const [key] = parsed;
    if (remaining.has(key)) {
      const nextVal = remaining.get(key)!;
      remaining.delete(key);
      return `${key}=${nextVal}`;
    }
    return line;
  });

  for (const [key, val] of remaining.entries()) {
    nextLines.push(`${key}=${val}`);
  }

  fs.writeFileSync(ENV_FILE, nextLines.join('\n').replace(/\n*$/, '\n'), 'utf8');

  // Keep current process.env in sync
  for (const [key, val] of validatedEntries) {
    process.env[key] = val;
  }
}

export function hasEnvFile(): boolean {
  return fs.existsSync(ENV_FILE);
}
