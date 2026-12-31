# Format adapters

Use the [Codex](codex-adapter/) or [Antigravity](antigravity-adapter/) converter through
[the common entry point](../docs/EXAMPLES.md). Each invocation reads one Markdown skill and writes
one JSON file.

For standard skill synchronization, preview the target set with
`node --import tsx src/integrations/skill-sync.ts --sync --dry`.
