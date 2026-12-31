# Adapter architecture

`src/core/detect-tool.ts` identifies a host and reports confidence. `adapters/index.ts` converts a
skill for an explicitly selected target. `src/knowledge/skill-export.ts` handles batch conversion.
Keep source skills in `skills/` and generated files outside the source tree.

Use [the compatibility matrix](../../docs/guides/COMPATIBILITY-MATRIX.md) for native qualification.
Check adapter behavior with `node --import tsx --test tests/unit/adapters.test.ts`.
