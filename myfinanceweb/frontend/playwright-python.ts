import { execFileSync } from "node:child_process";

export function resolvePythonCommand(): string {
  if (process.env.MYFINANCEWEB_PYTHON) {
    return process.env.MYFINANCEWEB_PYTHON;
  }
  for (const candidate of ["python3", "python"]) {
    try {
      execFileSync(candidate, ["-c", "import flask, psycopg"], { stdio: "ignore" });
      return candidate;
    } catch {
      // Try next candidate or uv fallback.
    }
  }
  return "uv run --no-project --python 3.13 --with-requirements ../app/requirements.txt python";
}
