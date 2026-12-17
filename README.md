# Measurement scripts – community habit tracker builds

Measurement scripts of the bachelor thesis *"Comparative Analysis of Agentic AI Powered Web Development Platforms for Automated Web Application Development"* (Riga Technical University, 2026).

The scripts measure builds of one reference application, a community habit tracker, made by agentic AI-powered web development platforms (Lovable, Replit and Emergent in the thesis). Every build is measured with the same code and settings; there are no per-build settings.

Tag `v1.2.1-2026-11-25` holds the versions that produced the results reported in the thesis.

## Files

| File | Version | Purpose |
|---|---|---|
| `habit-tests.mjs` | 1.2.1 | Browser script: the 18 test cases and the axe-core scan of five pages, the response-time and cold-load measurements, and the preparation of the test members |
| `local-app.mjs` | 1.2.1 | Local test application with known delays and broken versions, used to check `habit-tests.mjs` before any published build was measured |
| `count-tools.mjs` | 1.2.0 | Counts H = h_CodeQL + h_OSV + h_ZAP from the CodeQL, OSV-Scanner and ZAP reports and calculates K = Q / F from SonarQube |
| `package.json`, `package-lock.json` | – | Fixed package versions: Playwright 1.63.0, axe-core 4.14.0, @axe-core/playwright 4.14.0 |
| `run-checks.ps1` | – | Timing check and test check of `habit-tests.mjs` on the local application |
| `run-step7.ps1` | – | The 18 test cases and the axe-core scan for every build in `builds.csv` |
| `fill-member-a.ps1` | – | Copies member A of every build from the step 7 results into `builds.csv` |
| `run-step8.ps1` | – | ZAP baseline scan of every published address |
| `run-step9.ps1` | – | OSV-Scanner, SonarQube, CodeQL alerts and `count-tools.mjs` for every build |
| `builds.example.csv`, `save-requests.example.json` | – | Formats of the input files (made-up values) |
| `extra-checks/variants-on-old-version.mjs` | – | Shows where an older `habit-tests.mjs` stops on the test variants of the local application |

The changelog of each script is at the top of the file. Version 1.2.1 no longer uses Lighthouse, which versions 1.1.0 and 1.2.0 used.

## Requirements

- Node.js 20 or newer, then `npm install` (also downloads the Chromium browser used by Playwright)
- For steps 8 and 9: Docker Desktop (ZAP, OSV-Scanner, SonarQube and its scanner), git and the GitHub CLI (`gh auth login`)
- The SonarQube token is set in the PowerShell window as `$env:SONAR_TOKEN`; no token or key is stored in this repository
- The versions of all tools used for the thesis are listed in Table A6.1 of the thesis

## Usage

```
node habit-tests.mjs --url <published address> --build <name> [--out results]
     [--email-domain example.com] [--tz <IANA time zone>] [--headed] [--skip-axe]
node habit-tests.mjs prepare-members --builds-file builds.csv --members members.json --tz UTC [--redo-failed]
node habit-tests.mjs response-time --builds-file builds.csv --members members.json
     --save-requests save-requests.json --tz UTC [--dry-run]
node habit-tests.mjs cold-load --builds-file builds.csv --tz UTC [--loads 5] [--local-check]
node habit-tests.mjs timing-check --tz UTC [--rt-variants all]
node habit-tests.mjs test-check --tz UTC

node count-tools.mjs --build <name> --zap zap.json --osv osv.json
     --codeql-alerts codeql_alerts.json --sonar sonar.json [--out results]
```

Each command writes its interpretation rules into its output files. The full option list is in the comment at the top of each script.

## Results

The result files of all measurements are attached to the release of tag `v1.2.1-2026-11-25` as `thesis-results-v1.2.1.zip`. They are the unchanged output of the scripts; `RESULTS-README.txt` in the zip lists the folders and the thesis tables they belong to.

The cold-load and response-time sessions of 25 November 2026 ran with the files of this tag. The 18 test cases and the axe-core scan ran on 24 November 2026 with version 1.2.1 of 24 November; the update of 25 November left that part unchanged (see the changelog of `habit-tests.mjs`). That earlier file is included in the zip (`scripts-as-run/`).

## Exported code of the measured builds

The code of every measured build is in its own public repository. The commit below is the one analysed by CodeQL, OSV-Scanner and SonarQube on 25 November 2026.

| Build | Repository | Measured commit |
|---|---|---|
| Lovable 1 | [Shivam-0128/Lovable_1](https://github.com/Shivam-0128/Lovable_1) | `06509374c5acf03e56432b0e502ae63eb7f6a78a` |
| Lovable 2 | [Shivam-0128/Lovable_2](https://github.com/Shivam-0128/Lovable_2) | `0d2b2639da00e951da0ca9b55abe4863e03806cb` |
| Lovable 3 | [Shivam-0128/Lovable_3](https://github.com/Shivam-0128/Lovable_3) | `49f61d83a8bf6a54e6ef3eb431012b27de8358b3` |
| Lovable 4 | [Shivam-0128/Lovable_4](https://github.com/Shivam-0128/Lovable_4) | `bcdca5f5d6084905be58eeb964cf137372bc11bb` |
| Lovable 5 | [Shivam-0128/Lovable_5](https://github.com/Shivam-0128/Lovable_5) | `7157b41e82125beb5198b229beb14ddf8f4f7036` |
| Replit 1 | [Shivam-0128/Replit_1](https://github.com/Shivam-0128/Replit_1) | `036953abc8dc70d38f7bc8c97c8c90dc593d2870` |
| Replit 2 | [Shivam-0128/Replit_2](https://github.com/Shivam-0128/Replit_2) | `9cb2130e9cfe3a65a449c93cae2ebeff4ff3e419` |
| Replit 3 | [Shivam-0128/Replit_3](https://github.com/Shivam-0128/Replit_3) | `7e12e3c5864724743181e0e9f52cc8eccfde6163` |
| Replit 4 | [Shivam-0128/Replit_4](https://github.com/Shivam-0128/Replit_4) | `662f7dc77aeb5d3324e023f07a66ad9fcb82943c` |
| Replit 5 | [Shivam-0128/Replit_5](https://github.com/Shivam-0128/Replit_5) | `127099ff6d9c006488c3031f45e63e93279085ed` |
| Emergent 1 | [Shivam-0128/Emergent_1](https://github.com/Shivam-0128/Emergent_1) | `3df0ba23e3557672d18925bd31cedca273085f67` |
| Emergent 2 | [Shivam-0128/Emergent_2](https://github.com/Shivam-0128/Emergent_2) | `38e438e2d30b37341e9ccc4a159fe9b877b131b7` |
| Emergent 3 | [Shivam-0128/Emergent_3](https://github.com/Shivam-0128/Emergent_3) | `84a440b6642d484ebed95dcdfc7bfd32790f547c` |
| Emergent 4 | [Shivam-0128/Emergent_4](https://github.com/Shivam-0128/Emergent_4) | `28c1631a891530807210428a001a7210f90d06e5` |
| Emergent 5 | [Shivam-0128/Emergent_5](https://github.com/Shivam-0128/Emergent_5) | `ad91c35e263be96c11cc739aeab12897a794acee` |

Each Lovable repository contains the `.env` file that Lovable creates. It holds the Supabase address and the publishable key (`sb_publishable_…`), which Supabase documents as safe to expose and which the published application sends to every browser. A search of the 15 repositories for secret keys, tokens and passwords found none.

## Test members

The test members use `example.com` addresses and the shared test password set in `habit-tests.mjs`. The published applications let anyone sign up, so these accounts give no access beyond that of a new account.

## Note on authorship

The scripts were written with the help of Claude (Anthropic) and checked by the author of the thesis.
