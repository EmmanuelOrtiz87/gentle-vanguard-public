/** Experimental retrieval only. Reject mismatched and mixed audio endpoints. */
function endpoint(text: string) {
  const s = text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
  // Treat ambiguous nouns as people or transport only with an explicit contextual cue.
  const scoped = s
    .replace(/\b(?:keynote|guest|featured|plenary) speakers?\b/gu, 'presenter')
    .replace(
      /\b(?:boletos? de|pasajes? de|plazas? en el|asientos? en el|viaje en) micro\b/gu,
      'autobus',
    );
  const input =
    /\b(?:mics?|micros?|microphones?|microfonos?|microfones?|audio input|entrada de audio)\b/u.test(
      scoped,
    );
  const output =
    /\b(?:(?:loud)?speakers?|audio output|salida de audio|saida de audio|altavoces|altavoz|parlantes?|caixas? de som|alto[- ]falantes?)\b/u.test(
      scoped,
    );
  if (input && output) return 'mixed';
  return input ? 'input' : output ? 'output' : 'unspecified';
}
export function sameEndpoint(query: string, document: string) {
  const q = endpoint(query);
  return q !== 'mixed' && q === endpoint(document);
}
