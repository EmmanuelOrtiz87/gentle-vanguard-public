/** Frozen before measuring the candidate. Disjoint topics, with paired actions per object. */
export const reserve = `
es|Pausar la cola de impresión durante el mantenimiento.|pausar cola impresión|detener trabajos de impresora|pausar cola de impresión sin vaciarla
es|Vaciar la cola de impresión tras un atasco.|vaciar cola atasco|borrar trabajos pendientes|vaciar cola de impresión sin pausarla
es|Archivar el canal del equipo al cerrar el proyecto.|archivar canal proyecto|guardar conversación final|archivar canal del equipo sin eliminarlo
es|Eliminar el canal del equipo tras la auditoría.|eliminar canal auditoría|borrar conversación revisada|eliminar canal del equipo sin archivarlo
es|Publicar el calendario de guardias del verano.|publicar calendario verano|difundir turnos estivales|publicar calendario de guardias sin ocultarlo
es|Ocultar el calendario de guardias de invierno.|ocultar calendario invierno|esconder turnos invernales|ocultar calendario de guardias sin publicarlo
en|Pause the print queue during maintenance.|pause print maintenance|suspend printer jobs|pause print queue without clearing it
en|Clear the print queue after a jam.|clear print jam|remove pending printer jobs|clear print queue without pausing it
en|Archive the team channel when the project closes.|archive channel project|store the final conversation|archive team channel instead of deleting it
en|Delete the team channel after the audit.|delete channel audit|remove reviewed conversation|delete team channel instead of archiving it
en|Publish the summer duty calendar.|publish summer calendar|share warm season shifts|publish duty calendar without hiding it
en|Hide the winter duty calendar.|hide winter calendar|conceal cold season shifts|hide duty calendar without publishing it
pt|Pausar a fila de impressão durante a manutenção.|pausar fila manutenção|suspender tarefas da impressora|pausar fila de impressão sem limpar
pt|Limpar a fila de impressão após um erro.|limpar fila erro|apagar tarefas pendentes|limpar fila de impressão sem pausar
pt|Arquivar o canal da equipe ao concluir o projeto.|arquivar canal projeto|guardar conversa final|arquivar canal da equipe sem excluir
pt|Excluir o canal da equipe após a auditoria.|excluir canal auditoria|apagar conversa revisada|excluir canal da equipe sem arquivar
pt|Publicar o calendário de plantões do verão.|publicar calendário verão|divulgar turnos de verão|publicar calendário de plantões sem ocultar
pt|Ocultar o calendário de plantões do inverno.|ocultar calendário inverno|esconder turnos de inverno|ocultar calendário de plantões sem publicar
`
  .trim()
  .split('\n')
  .map((s) => s.trim().split('|'));
export const reserveAbsent = [
  ['es', 'precio de la gasolina', 'mover cola de impresión', 'publicar canal del equipo'],
  ['en', 'petrol price', 'move print queue', 'publish team channel'],
  ['pt', 'preço da gasolina', 'mover fila de impressão', 'publicar canal da equipe'],
];
