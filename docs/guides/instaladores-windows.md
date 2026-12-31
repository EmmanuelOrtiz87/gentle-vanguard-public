> [Guía vigente de instalación y uso](../getting-started/README.md). Las rutas, cifras y herramientas de versiones anteriores se conservan como referencia histórica.

# Instaladores de Windows del stack y las apps nativas

Desde el repositorio de ingeniería, elegí un producto y ejecutá su comando en Windows x64. Cada
compilación crea una carpeta nueva en `.runtime/windows-exe/`. Usá la ruta que imprime el comando.
Dos compilaciones con la misma versión pueden tener sumas distintas.

El registro de homologación local (referencia interna) identifica los
cuatro candidatos por su SHA-256. Usá esa suma para saber a qué archivo corresponde cada prueba. La
etapa de firma (referencia interna) quedó en pausa.

| Producto        | Comando                          | Requisitos                                                                                                                                    |
| --------------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Gentle Vanguard | `npm run exe:build -- stack`     | NSIS 3 o posterior. La versión de `package.json` debe coincidir con `VERSION`.                                                                |
| GV Deck         | `npm run exe:build -- gv-deck`   | Copia completa en `../GV-Deck`, interfaces ya compiladas desde la misma revisión, NSIS en Program Files (x86) y `DOTNET_ROOT` con SDK 10 x64. |
| GV Music        | `npm run exe:build -- gv-music`  | Copia independiente en `../GV-Music` sin archivos .env, dependencias instaladas, Rust estable para Windows GNU x64 y MinGW-w64.               |
| GV Agenda       | `npm run exe:build -- gv-agenda` | NSIS 3 o posterior, Node.js 24.23.0 x64 oficial y su licencia. Solo instalaciones nuevas.                                                     |

Deck y Music comprueban equivalencia con `apps:private` sin aplicar cambios. Para Deck prepará
primero las interfaces según la guía del host (referencia interna). Music
genera el frontend y el paquete Tauri en la carpeta de trabajo con Cargo bloqueado por `Cargo.lock`.
Una versión futura de Tauri puede requerir otra comprobación de metadatos. Hoy Tauri deja vacío
`OriginalFilename`. Se verifican el nombre externo, el producto y ambas versiones numéricas y de
texto.

Agenda exporta desde el índice Git del stack. Revisá los cambios preparados antes de compilar.
Incluye el servidor, los archivos públicos, los scripts admitidos, el manifiesto y la guía
independiente. Las bases, los adjuntos y la configuración local quedan fuera. El instalador rechaza
una carpeta de destino existente. Conservá el respaldo de los datos y usá una VM limpia para
probarlo. No lo uses para actualizar una instalación previa.

En una máquina nueva guardá la licencia oficial en una ruta nueva y definí `GV_NODE_LICENSE`. El
generador coteja el archivo y el binario contra las huellas fijadas para esa versión. En PowerShell
7.4 o superior, con GitHub CLI disponible, podés obtenerla así.

```powershell
$env:GV_NODE_LICENSE = Join-Path $env:TEMP ("node-license-" + [guid]::NewGuid() + ".txt")
gh api "repos/nodejs/node/contents/LICENSE?ref=v24.23.0" -H "Accept: application/vnd.github.raw+json" > $env:GV_NODE_LICENSE
npm run exe:build -- gv-agenda
```

## Antes de una prueba

1. Exigí salida cero y conservá `inventory.json` fuera de los adjuntos. Incluye la ruta local,
   tamaño, SHA-256 y estado de Authenticode y Defender. Protegé esa referencia por separado. Si se
   modifican juntos el inventario y los archivos, la suma local por sí sola no prueba su origen.
2. Comprobá que `assets/` contenga exclusivamente el instalador y su archivo `.exe.sha256`. No
   distribuyas `work/`, `pending/` ni el inventario. Repetí la orden que imprimió la compilación,
   por ejemplo `npm run exe:verify -- gv-deck ".runtime/windows-exe/gv-deck-XXXXXX"` con la carpeta
   real y la misma versión de las fuentes.
3. El verificador consulta la protección en tiempo real y el historial de Defender para las rutas de
   origen, temporal y final. Detenete si hay una alerta, cuarentena, datos incompletos o cambios en
   los archivos. Conservá la evidencia. Cero coincidencias es una observación puntual. Mantené
   activos los controles y realizá el análisis de seguridad previo en un entorno aislado.
4. Verificá la identidad del editor por separado. `NotSigned` indica que Windows no acredita al
   editor. Una firma posterior cambia los bytes y exige otro inventario y otra validación.
   Estado de SignPath (referencia interna).
5. Compará los archivos extraídos con los de la compilación. En una VM descartable, comprobá
   instalación, arranque y permisos con datos ficticios. Cuando corresponda, ensayá actualización,
   rechazo de enlaces y versiones incorrectas, conservación de perfiles, restauración y
   desinstalación.

Estos comandos terminan sin abrir los instaladores ni publicar. La preparación de una versión sigue
[el procedimiento de publicación](../REPOSITORY-PUBLICATION.md) y el
precedente de Deck (referencia interna). Para el stack,
`npm run gv:installer` mantiene la salida de distribución en `dist/`. No sustituyas un adjunto
publicado por otra compilación de la misma versión.
