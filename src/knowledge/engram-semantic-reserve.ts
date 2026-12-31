/** Synthetic and frozen before observation. No runtime inputs or private memory. */
const rows = `
es|Solicitar el certificado de matrícula|solicitar certificado matrícula|¿Cómo pedir el certificado de matrícula?|Obtener constancia de inscripción
es|Descargar el certificado de matrícula|descargar certificado matrícula|Quiero bajar el certificado de matrícula|Guardar constancia de inscripción en mi dispositivo
es|Ampliar el límite de viajes|ampliar límite viajes|¿Cómo aumentar el límite de viajes?|Elevar el tope de desplazamientos
es|Reducir el límite de viajes|reducir límite viajes|Quiero disminuir el límite de viajes|Rebajar el tope de desplazamientos
es|Habilitar el modo de ahorro|habilitar modo ahorro|¿Se puede activar el modo de ahorro?|Encender la función de bajo consumo
es|Desactivar el modo de ahorro|desactivar modo ahorro|¿Cómo apagar el modo de ahorro?|Desconectar la función de bajo consumo
en|Schedule a bicycle inspection|schedule bicycle inspection|How can I arrange a bicycle inspection?|Book a bike checkup
en|Cancel a bicycle inspection|cancel bicycle inspection|Please call off the bicycle inspection|Withdraw my bike checkup appointment
en|Upload the interview recording|upload interview recording|How do I submit the interview recording?|Send the conversation audio file
en|Transcribe the interview recording|transcribe interview recording|Can I convert the interview recording into text?|Write down the spoken conversation
en|Approve the travel expense claim|approve travel expense claim|Please authorize this travel expense claim|Accept a trip reimbursement request
en|Reject the travel expense claim|reject travel expense claim|How do I deny a travel expense claim?|Decline a trip reimbursement request
pt|Remover o filtro de água|remover filtro água|Como tirar o filtro de água?|Retirar o purificador
pt|Instalar o filtro de água|instalar filtro água|Preciso colocar o filtro de água|Montar o purificador
pt|Cadastrar o cartão de transporte|cadastrar cartão transporte|Como registrar o cartão de transporte?|Adicionar o passe de ônibus
pt|Bloquear o cartão de transporte|bloquear cartão transporte|Quero suspender o cartão de transporte|Impedir o uso do passe de ônibus
pt|Calcular a média das notas|calcular média notas|Como obter a média das notas?|Determinar o resultado escolar médio
pt|Divulgar a média das notas|divulgar média notas|É possível publicar a média das notas?|Anunciar o resultado escolar médio
`
  .trim()
  .split('\n')
  .map((r) => r.trim().split('|'));
const secondRows = `
es|Ajustar el brillo de la pantalla principal|ajustar brillo principal|¿Cómo regular el brillo de la pantalla principal?|Modificar la luminosidad del monitor central
es|Cambiar el contraste de la pantalla auxiliar|cambiar contraste auxiliar|Necesito modificar el contraste de la pantalla auxiliar|Variar los tonos del monitor secundario
es|Inscribir al equipo en el torneo regional|inscribir equipo torneo|¿Cómo apuntar al equipo en el torneo regional?|Anotar al grupo para la competición local
es|Retirar al equipo de la liga nacional|retirar equipo liga|Quiero sacar al equipo de la liga nacional|Dar de baja al grupo del campeonato del país
es|Configurar la alarma de la entrada|configurar alarma entrada|¿Puedo programar la alarma de la entrada?|Ajustar el aviso sonoro del acceso
es|Probar la alarma de la terraza|probar alarma terraza|Quisiera verificar la alarma de la terraza|Ensayar el aviso sonoro del balcón
en|Book the express train to Leeds|book express train|How do I reserve the express train to Leeds?|Arrange a seat on the fast railway service
en|Delay the commuter train to York|delay commuter train|Please postpone the commuter train to York|Defer the local rail departure
en|Print the sales report for April|print sales report|Can I get a paper copy of the sales report for April?|Produce a hard copy of spring revenue figures
en|Share the inventory report for June|share inventory report|How do I distribute the inventory report for June?|Circulate the early summer stock summary
en|Freeze the joint savings account|freeze joint savings|I want to lock the joint savings account|Restrict the couple's deposit fund
en|Close the business checking account|close business checking|How can I terminate the business checking account?|End the company current banking facility
pt|Reservar uma mesa perto da janela|reservar mesa janela|Como marcar uma mesa perto da janela?|Garantir um lugar com vista
pt|Liberar a mesa perto da cozinha|liberar mesa cozinha|Preciso desocupar a mesa perto da cozinha|Deixar vago o lugar ao lado do fogão
pt|Trocar a senha da rede doméstica|trocar senha doméstica|Como alterar a senha da rede doméstica?|Modificar a palavra passe do wifi residencial
pt|Consultar a senha da rede pública|consultar senha pública|Preciso descobrir a senha da rede pública|Ver a chave do wifi comunitário
pt|Atualizar o endereço de entrega|atualizar endereço entrega|Como mudar o endereço de entrega?|Corrigir o destino da encomenda
pt|Excluir o endereço de cobrança|excluir endereço cobrança|Quero apagar o endereço de cobrança|Remover o local de faturamento
`
  .trim()
  .split('\n')
  .map((r) => r.trim().split('|'));
const negative: Record<string, string> = { es: 'No', en: 'Do not', pt: 'Não' };
const absent: Record<string, string> = {
  es: 'Comprar flores frescas',
  en: 'Order flowers',
  pt: 'Comprar flores',
};
// Shared slots even between competing actions. Neither slot identifies a document.
const slots = '@alex 2027-03-15';
export function sample(second: boolean) {
  const source = second ? secondRows : rows;
  const corpus = source.map(([, doc]) => doc + ' ' + slots);
  const observations = source.flatMap(([lang, doc, literal, question, distant], i) => {
    const make = (kind: string, query: string, gold: number | null = null) => ({
      id: lang + '-' + ((i % 6) + 1) + '-' + kind,
      kind,
      lang,
      query,
      gold,
    });
    return [
      make('literal', literal, i + 1),
      make('question', question, i + 1),
      make('distant', distant + ' ' + slots, i + 1),
      make('negation', negative[lang] + ' ' + doc + ' ' + slots),
      make('date', doc + ' @alex 2027-03-16'),
      make('recipient', doc + ' @sam 2027-03-15'),
      ...(i % 6 === 0
        ? [
            make(
              'absent',
              (second
                ? (
                    { es: 'Afinar guitarra', en: 'Tune guitar', pt: 'Afinar violão' } as Record<
                      string,
                      string
                    >
                  )[lang]
                : absent[lang]) +
                ' ' +
                slots,
            ),
          ]
        : []),
    ];
  });

  return { corpus, observations };
}
