# Public Prereleases

Use the `public-npm-release` skill in the canonical monorepo
(`.agents/skills/public-npm-release/SKILL.md`) to prepare, rehearse, or publish
a prerelease. The public mirror contains the executable
[release policy](../tools/public-release/policy.ts) and
[workflow](https://github.com/processfocus/processfocus/blob/trunk/.github/workflows/public-release.yml).
Edit the npm publishing workflow and its CI checks directly in the public repo.
Edit shared package preparation and distribution checks in the monorepo.
