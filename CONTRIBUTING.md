# Contributing

## Development Setup

```bash
npm install
npm run typecheck
npm run build
```

Run server locally:

```bash
npm run dev
```

## Pull Request Guidelines

1. Open an issue first for non-trivial changes.
2. Keep PRs focused and small.
3. Include tests or reproduction steps for bug fixes.
4. Update docs when behavior or configuration changes.
5. Ensure `npm run typecheck` and `npm run build` pass.

## Commit Hygiene

1. Do not commit secrets, `.env`, or local DB artifacts.
2. Do not commit generated cache files.
3. Use clear commit messages that describe intent and impact.
