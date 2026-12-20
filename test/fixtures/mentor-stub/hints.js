// Stand-in for src/mentor/hints.js in the runner and UI tests.
const hint = (id) => ({ id, title: `title ${id}`, explanation: `explanation ${id}`, fix: `fix ${id}` });
export const explainErrno = (name) => (name === 'EWEIRD' ? null : hint(`errno-${name}`));
export const explainSignal = (name) => hint(`signal-${name}`);
export const explainWarning = (kind) => hint(`warning-${kind}`);
export const explainTimeout = () => hint('timeout');
export const explainDiagnostic = (message) => hint(`diagnostic-${message}`);
