# Privacidad del instalador de Gentle-Vanguard para Windows

## Qué sucede al instalar

El instalador se ejecuta con la cuenta de Windows actual. Copia el programa, crea accesos directos
en el menú Inicio y registra la desinstalación en el perfil del usuario. Si falta Node.js, ofrece
abrir [nodejs.org](https://nodejs.org/). Podés rechazar esa visita.

La opción de ejecutar la configuración al finalizar está desmarcada inicialmente. Al ejecutar
`bootstrap.cmd` o `repair.cmd`, pnpm consulta los registros configurados y descarga los paquetes
fijados en el archivo de dependencias, incluidos los de desarrollo. Los registros reciben las
solicitudes de paquetes, datos del cliente y la dirección IP. Pueden usarse credenciales de tu
configuración de pnpm. Consultá la [política de npm](https://docs.npmjs.com/policies/privacy) o la
de tu registro corporativo. La configuración necesita conexión para completar una instalación nueva.
El instalador no solicita tus claves de proveedores de IA.

Los comandos comprueban las herramientas disponibles y crean o validan la base local de Nexus. La
carpeta de instalación puede contener la base en `.runtime/gentle-vanguard.db`, archivos de sesión
en `.session` y métricas locales en `.telemetry`. El acceso a esos archivos depende de los permisos
de Windows. Protegé las copias de seguridad como datos de trabajo.

## Qué sucede al usar otras funciones

Iniciar una sesión completa es una operación distinta de configurar o reparar la instalación. La
configuración de sesión incluye consultas de versiones a GitHub para Engram y Gentle AI, y
comprobaciones de repositorios con Git. Los servidores pueden recibir tu IP, información del cliente
y el nombre del repositorio solicitado. Git puede usar credenciales configuradas. Consultá la
[política de GitHub](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).

Antes de iniciar una sesión completa, revisá `config/session-autostart.config.json`. Podés
desactivar las comprobaciones opcionales asignando `false` a `enabled` en los pasos
`engram-auto-update`, `gentle-ai-monitor`, `auto-update-check` y `mcp-operability`. Esto controla
esos pasos concretos. Si necesitás aislamiento de red, verificá también las herramientas externas,
los servidores MCP y las reglas de salida de tu equipo.

Los proveedores de IA, servicios de transcripción, conectores y canales de notificación pueden
recibir las consultas, archivos, audio o mensajes que procesan cuando los utilizás. Revisá el
destino, los permisos y las condiciones de cada proveedor antes de conectar una cuenta o enviar
material confidencial. La eliminación local no borra datos ya enviados a servicios externos.

## Conservación y eliminación

En la versión publicada 4.11.3, usá una carpeta vacía y exclusiva. El desinstalador elimina la
carpeta completa, incluida la base de Nexus. Antes de desinstalar, cerrá las herramientas, guardá
los datos necesarios fuera de esa carpeta y verificá la copia. Los registros de los proveedores, las
credenciales administradas por otras herramientas y la caché compartida de pnpm se gestionan por
separado.

En el candidato posterior a 4.11.3, elegí una carpeta nueva o vacía sin enlaces. El asistente
rechaza una instalación ya registrada o una carpeta de menú ocupada. La desinstalación requiere
Node.js 22.18 o posterior y conserva Nexus, los archivos agregados y los archivos del paquete cuyo
contenido cambió. Conservá una copia externa. El árbol de dependencias administrado por pnpm en
`node_modules` se elimina completo. Nunca guardes datos allí. Para reinstalar, elegí otra carpeta
vacía y revisá tus datos antes de migrarlos.
