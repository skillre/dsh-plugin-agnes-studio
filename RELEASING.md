# Releasing @skillre/dsh-plugin-agnes-studio

Push to `main`. That is the whole procedure.

`.github/workflows/release.yml`:

1. bumps the patch version and commits it back as `chore(release): x.y.z`
2. runs `npm run check` and packs the tarball
3. waits for **one** approval on the `npm-publish` environment
4. publishes with npm Trusted Publishing, then creates the tag and GitHub release

## Version numbers

| Change | Who moves it |
|---|---|
| fix or small feature | the workflow, patch digit |
| breaking change | a human, before pushing |

## First publish

Gated by the repository variable `NPM_TRUSTED_PUBLISHING_READY`. Set it to `true`
after the first manual publish and Trusted Publisher configuration.

## Rollback

```sh
npm deprecate @skillre/dsh-plugin-agnes-studio@x.y.z "broken: use x.y.(z-1)"
```

then publish a fixed patch.
