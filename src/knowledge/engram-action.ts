/** Offline controlled grammar. Synonyms and forms grouped by sense, never by document. */
import { compatible, intent } from './engram-semantic-intent.js';

const families = [
  'permitir permite permiten permitimos permitirás permita permitan autorizar autoriza autorizan autorizamos autorize autorizam conceder concede conceden',
  'prohibir prohíbe prohíben prohibimos prohíba prohibirán vetar veta vetan denegar deniega deniegan proibir proíbe proíbem negar nega negam',
  'aumentar aumenta aumentan aumentam aumentamos aumente elevar eleva elevan elevam subir sube suben',
  'reducir reduce reducen reduzca reduzir reduz reduzem diminuir diminui diminuem disminuir disminuye disminuyen bajar baja bajan',
  'iniciar inicia inician iniciam inicie empezar empieza empiezan empiece comenzar comienza comienzan começar começa começam arrancar arranca arrancan',
  'detener detén detiene detienen detenga parar paran param pare suspender suspende suspenden suspendem interromper interrompa interrompe interrompem',
  'añadir añade añaden agregar agrega agregan adicionar adiciona adicionam incluir incluye incluyen inclui incluem inserir insere inserem',
  'quitar quita quitan retirar retira retiran retiram eliminar elimina eliminan eliminam excluir exclui excluem remover remove removem',
  'abrir abre abren abrem abra inaugurar inaugura inauguran inauguram',
  'cerrar cierra cierran cierre fechar fecha fecham feche clausurar clausura clausuran clausuram',
  'enable enables enabled enabling activate activates activated activating',
  'disable disables disabled disabling deactivate deactivates deactivated deactivating',
  'accept accepts accepted accepting approve approves approved approving authorize authorizes authorized authorizing',
  'reject rejects rejected rejecting decline declines declined declining deny denies denied denying',
  'raise raises raised raising increase increases increased increasing boost boosts boosted boosting',
  'lower lowers lowered lowering decrease decreases decreased decreasing cut cuts cutting',
  'start starts started starting begin begins began beginning launch launches launched launching',
  'stop stops stopped stopping halt halts halted halting end ends ended ending',
  'add adds added adding insert inserts inserted inserting append appends appended appending',
  'delete deletes deleted deleting discard discards discarded discarding',
];
const dictionary = new Map<string, number>();
families.forEach((family, i) => {
  for (const token of family.split(' ')) {
    if (dictionary.has(token)) throw Error('Ambiguous action token');
    dictionary.set(token, i);
  }
});
const prefixes = new Set([
  '',
  'puedes',
  'puede',
  'podría',
  'quiero',
  'por favor',
  'pode',
  'poderia',
  'quero',
  'por favor pode',
  'please',
  'could you',
  'can you',
  'i want to',
  'the system',
  'el sistema',
  'o sistema',
]);
const words = (s: string): string[] => intent(s).content.match(/\p{L}+/gu) ?? [];
// Adjacent object tokens are retained, including qualifiers. Unknown actions fail closed.
function parse(s: string, title: boolean) {
  if (!intent(s).valid || /["“”«»;:]/u.test(s)) return;
  const tokens = words(s);
  for (let i = 0; i <= Math.min(3, tokens.length - 2); i++) {
    if (title && i > 0) break;
    if (!prefixes.has(tokens.slice(0, i).join(' '))) continue;
    const action = dictionary.get(tokens[i]);
    if (action === undefined) continue;
    return { action, object: tokens.slice(i + 1).join(' ') };
  }
}
export function resolveAction(query: string, docs: string[]) {
  const q = parse(query, false);
  if (!q) return [];
  const matches = docs.flatMap((doc, i) => {
    const d = parse(doc, true);
    return d && q.action === d.action && q.object === d.object && compatible(query, doc)
      ? [i + 1]
      : [];
  });
  return matches.length === 1 ? matches : [];
}

// Controlled titles and queries have explicit locale metadata, never inferred from labels.
// Preserve Portuguese locative "no" only inside an object phrase. Never prefix negation.
export function localizedAction(query: string, lang: string, docs: string[], locales: string[]) {
  if (!['es', 'en', 'pt'].includes(lang) || locales.length !== docs.length) return [];
  const local = (s: string) => {
    if (lang !== 'pt') return s;
    if (/marcadorlocativo/iu.test(s)) return '';
    return s.replace(/(\p{L}{4,})\s+no\s+(?=\p{L}{4,})/giu, '$1 marcadorlocativo ');
  };
  return resolveAction(
    local(query),
    docs.map((d, i) => (lang === locales[i] ? local(d) : '')),
  );
}
