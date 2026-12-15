export const DEFAULT_GREETING = '¡Hola, [Nombre]! 💛 ¿Cómo estás?';

export function firstName(fullName: string | null | undefined) {
  return fullName?.trim().split(/\s+/)[0] || 'amigo';
}

// Some legacy scripts combine a standalone greeting with the proposal.
// Keep the saved copy intact, and never drop meaningful text or an entire message.
export function afterGreeting(text: string): string {
  return text.replace(/^\s*[¡!¿]?(?:epa|hola)[, ]+\s*(?:\[nombre\]|\{nombre\})(?:[\s,!💛🎄😏👋]+)(?=\S)/iu, '').trim() || text;
}

export type PlayMessageValues = {
  clientName: string;
  advisorName: string;
  benefitLabel: string;
  validityLabel: string;
};

const tokenDefinitions: Array<[RegExp, keyof PlayMessageValues]> = [
  [/\{nombre\}|\[nombre\]/gi, 'clientName'],
  [/\{asesor\}|\[asesor\]/gi, 'advisorName'],
  [/\{beneficio\}|\[beneficio\]/gi, 'benefitLabel'],
  [/\{vigencia\}|\[vigencia\]/gi, 'validityLabel'],
];

export function renderPlayMessage(template: string, values: PlayMessageValues) {
  return tokenDefinitions.reduce(
    (message, [pattern, key]) => message.replace(pattern, () => values[key]),
    template,
  );
}
