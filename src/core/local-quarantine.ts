// S0. Nunca registrar, excluir como infraestructura ni recorrer el borrador.
export const LOCAL_QUARANTINE = 'apps/artex-report';

export function isQuarantinedApp(path: string): boolean {
  return (process.platform === 'win32' ? path.toLowerCase() : path) === LOCAL_QUARANTINE;
}
