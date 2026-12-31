import { join } from 'node:path';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { readJsonOrNull } from '../core/json-io.js';
import {
  definitionHash,
  McpSecurityGateway,
  type ToolDefinition,
} from '../mcp/security-gateway/mcp-security-gateway.js';

function own(value: unknown, name: string): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, name))
    return undefined;
  return (value as Record<string, unknown>)[name];
}

export function approvedHash(root: string, server: string, tool: string): string | undefined {
  const pins = readJsonOrNull(join(root, 'config', 'mcp-tool-pins.json'));
  const pin = own(own(pins, server), tool);
  return typeof pin === 'string' && /^[a-f0-9]{64}$/.test(pin) ? pin : undefined;
}

/** Only compile known definitions in the execution path. Review never writes the manifest. */
function inspect(definition: ToolDefinition) {
  const schema = definition.inputSchema;
  if (
    !definition.name.trim() ||
    !schema ||
    typeof schema !== 'object' ||
    Array.isArray(schema) ||
    own(schema, 'type') !== 'object' ||
    Object.hasOwn(schema, '$async') ||
    McpSecurityGateway.inspect(definition).some(
      (f) => f.severity === 'HIGH' || f.severity === 'CRITICAL',
    )
  )
    throw Error('Definición MCP no admitida');
  return new AjvJsonSchemaValidator().getValidator(schema as Record<string, unknown>);
}

export function reviewDefinitions(definitions: ToolDefinition[]): Record<string, string> {
  const result: Record<string, string> = Object.create(null);
  for (const definition of [...definitions].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (Object.hasOwn(result, definition.name)) throw Error('Nombre MCP duplicado');
    inspect(definition);
    result[definition.name] = definitionHash(definition);
  }
  if (!definitions.length) throw Error('Catálogo vacío');
  return result;
}

export function verifyCall(
  definitions: ToolDefinition[],
  fingerprint: string,
  args: Record<string, unknown>,
) {
  if (definitions.length !== 1 || definitionHash(definitions[0]) !== fingerprint)
    throw Error('Definición MCP ausente, ambigua o modificada');
  if (
    !args ||
    typeof args !== 'object' ||
    Array.isArray(args) ||
    !inspect(definitions[0])(args).valid
  )
    throw Error('Argumentos MCP incompatibles con el esquema aprobado');
}
