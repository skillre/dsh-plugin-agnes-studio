# AGENTS.md — dsh-plugin-agnes-studio

## Identity

- GitHub: `skillre/dsh-plugin-agnes-studio`
- npm: `@skillre/dsh-plugin-agnes-studio`
- Row ID: `skillre-agnes-studio`
- Migrated to and verified on DSH `0.4.0-alpha.1` on `2026-12-24`

## How this plugin is built

Use the **official `dsh-doc` skill and live `cordis_inspect_*` tools** for every
DSH API fact — Service signatures, Event modes, Slot names, tool registration,
theme tokens, manifest fields. This file does not restate them and neither does
the fleet.

Never take an API from another plugin, from memory, or from an older README.

## Release

Push to `main`. That is the whole workflow:

1. `release.yml` bumps the patch version and commits it back.
2. CI runs `npm run check` and packs the tarball.
3. Publication waits for **one** approval on the `npm-publish` environment.
4. The tag and GitHub release are created automatically.

Breaking changes need a human to raise the major version before pushing;
automation only moves the patch digit.

## Rules that actually matter

- No `file:` / `link:` / `workspace:` dependency specs, ever. They hide API drift
  between the plugin's own `node_modules` and the host's.
- Never test-install into the user's own DSH profile. Use a throwaway
  `DSH_HOME` and clean it up.
- Keep `package.json#files` honest: it must cover `lib/`, `cordis.patch.yml`,
  `locale/*.json` and `icon.svg`, or the package will not load after install.
- Do not edit the DSH installation or shipped presets.

## Local checks

```sh
npm install
npm run check      # typecheck + test + pack:check
```
