// Stand-in for src/mentor/diagnostics.js in the runner tests.
export function parseDiagnostics(output) {
  const out = [];
  for (const line of String(output).split('\n')) {
    const m = /^(.*?):(\d+):\s*(error|warning):\s*(.*)$/.exec(line);
    if (!m) continue;
    const hint = /implicit declaration of function '(\w+)'/.test(m[4])
      ? { id: 'implicit-declaration', title: 'Missing #include', explanation: 'stub', fix: 'stub' }
      : null;
    out.push({ file: m[1], line: Number(m[2]), severity: m[3], message: m[4], hint });
  }
  return out;
}
