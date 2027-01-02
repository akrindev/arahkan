# Changelog

## [0.4.0](https://github.com/akrindev/arahkan/compare/v0.3.0...v0.4.0) (2027-01-02)


### Features

* **ui:** unifies Provider identity mapping with local Lobe Icons ([#144](https://github.com/akrindev/arahkan/issues/144)) ([d938150](https://github.com/akrindev/arahkan/commit/d938150a90018787271eb1aecee695e462f5153e))
* **web:** adds Access client setup destination ([#129](https://github.com/akrindev/arahkan/issues/129)) ([d072ff1](https://github.com/akrindev/arahkan/commit/d072ff1a7542e9f40d08b156888c15e8fffebe5f))
* **web:** adds Blood-dark Dashboard pairing shell ([#120](https://github.com/akrindev/arahkan/issues/120)) ([dba2dcc](https://github.com/akrindev/arahkan/commit/dba2dcc5a9974bd79ba241e956896ed80a43a8da))
* **web:** adds connection and privacy controls to Settings ([#124](https://github.com/akrindev/arahkan/issues/124)) ([2223258](https://github.com/akrindev/arahkan/commit/222325898c33b9ebab9b6e6ebb3dc4fa82d43f04))
* **web:** connects Route chain electric flow to Gateway activity ([#128](https://github.com/akrindev/arahkan/issues/128)) ([fd96767](https://github.com/akrindev/arahkan/commit/fd967678aea29fc3abaa8c757f75bbb7f77cb935))
* **web:** displays Quota Windows and budgets in Usage ([#126](https://github.com/akrindev/arahkan/issues/126)) ([9c23bc9](https://github.com/akrindev/arahkan/commit/9c23bc995f77acf1bf248ed747fbdceae809e4e9))
* **web:** explains Route chains and switches Route Profiles ([#127](https://github.com/akrindev/arahkan/issues/127)) ([ac9f38b](https://github.com/akrindev/arahkan/commit/ac9f38b26ab2d5b0e3f7b2dcc33dc07281fe9bf8))
* **web:** groups Providers and adds Upstream Account toggles ([#125](https://github.com/akrindev/arahkan/issues/125)) ([dd5228c](https://github.com/akrindev/arahkan/commit/dd5228ca0fb17de4275969af46ad1ae1b11abdb9))
* **web:** shows the first Gateway action in Overview ([#122](https://github.com/akrindev/arahkan/issues/122)) ([3231bb0](https://github.com/akrindev/arahkan/commit/3231bb032abc02ac35f7eb2c8cf5845c180386b6))


### Documentation

* adds Blood-dark design and subscription OAuth policy ([#143](https://github.com/akrindev/arahkan/issues/143)) ([1261995](https://github.com/akrindev/arahkan/commit/1261995909b1b20c32bfebbd8754ce06572b19de))

## [0.3.0](https://github.com/akrindev/arahkan/compare/v0.2.2...v0.3.0) (2027-01-01)


### Features

* **distribution:** simplifies installation and adds application icons ([#100](https://github.com/akrindev/arahkan/issues/100)) ([7fd08ba](https://github.com/akrindev/arahkan/commit/7fd08bacb04ff4d41b6902d63a3958dccf28b19f))
* **gateway:** adds scoped Client API Keys ([#102](https://github.com/akrindev/arahkan/issues/102)) ([e523f0d](https://github.com/akrindev/arahkan/commit/e523f0dbca3c0b4ac7132711cf206fe58373d5bc))

## [0.2.2](https://github.com/akrindev/arahkan/compare/v0.2.1...v0.2.2) (2027-01-01)


### Bug Fixes

* **ci:** disables Bun auto-install in npm CLI smoke tests ([#97](https://github.com/akrindev/arahkan/issues/97)) ([a6bd02e](https://github.com/akrindev/arahkan/commit/a6bd02ed76b163982f025baf2ecb430018013dbf))

## [0.2.1](https://github.com/akrindev/arahkan/compare/v0.2.0...v0.2.1) (2027-01-01)


### Bug Fixes

* **npm:** renames Windows platform package to arahkan-windows-x64 ([#94](https://github.com/akrindev/arahkan/issues/94)) ([9f2f8f3](https://github.com/akrindev/arahkan/commit/9f2f8f3c65c1c1f5d4db964708cb8604fc6bcd8d))
* **windows:** installs Desktop and Start Menu shortcuts from the MSI ([#95](https://github.com/akrindev/arahkan/issues/95)) ([60c28e8](https://github.com/akrindev/arahkan/commit/60c28e80c032b10048075a8191fb9c339bf25adf))

## [0.2.0](https://github.com/akrindev/arahkan/compare/v0.1.3...v0.2.0) (2027-01-01)


### Features

* **catalog:** expands built-in official Provider presets and Limit Feed baselines ([#71](https://github.com/akrindev/arahkan/issues/71)) ([#91](https://github.com/akrindev/arahkan/issues/91)) ([64369f2](https://github.com/akrindev/arahkan/commit/64369f23d0349d8de983c3732b334221174b81fb))
* **cli:** adds reversible arahkan connect command for coding tools ([#72](https://github.com/akrindev/arahkan/issues/72)) ([#89](https://github.com/akrindev/arahkan/issues/89)) ([a6194ae](https://github.com/akrindev/arahkan/commit/a6194ae1cc15ea2d857d9daed2487688f58ee81a))
* **gateway:** adds context-overflow pre-dispatch filtering and capacity failover ([#73](https://github.com/akrindev/arahkan/issues/73)) ([#92](https://github.com/akrindev/arahkan/issues/92)) ([6431b29](https://github.com/akrindev/arahkan/commit/6431b290ea50df9661f48cb7b8870e0e088de18a))
* **npm:** splits npm distribution into per-platform optionalDependencies packages ([#70](https://github.com/akrindev/arahkan/issues/70)) ([#90](https://github.com/akrindev/arahkan/issues/90)) ([f6eb2d4](https://github.com/akrindev/arahkan/commit/f6eb2d447608e7506f011d4379ba3833c5f8bcb7))


### Performance Improvements

* **ci:** optimizes binary and TLS archive size ([#68](https://github.com/akrindev/arahkan/issues/68)) ([#87](https://github.com/akrindev/arahkan/issues/87)) ([d90efbe](https://github.com/akrindev/arahkan/commit/d90efbe4fb457f193f775683a709d163ce7577ce))
* **release:** upgrades release archive and installer compression ([#69](https://github.com/akrindev/arahkan/issues/69)) ([#88](https://github.com/akrindev/arahkan/issues/88)) ([37fe280](https://github.com/akrindev/arahkan/commit/37fe2801bae9aa24753a724579dfdfba33a56d77))

## [0.1.3](https://github.com/akrindev/arahkan/compare/v0.1.2...v0.1.3) (2027-01-01)


### Bug Fixes

* **security:** refuses credentialed cleartext HTTP to non-loopback hosts ([#84](https://github.com/akrindev/arahkan/issues/84)) ([6af25dd](https://github.com/akrindev/arahkan/commit/6af25ddd0dccaea91120c71fe3cb81a417b55c7a))


### Performance Improvements

* **tls-ffi:** caches TLS ClientConfig and ServerConfig handles ([#85](https://github.com/akrindev/arahkan/issues/85)) ([dd593b1](https://github.com/akrindev/arahkan/commit/dd593b111fcac33d1ddab31a6aa2f5665f61ef25))

## [0.1.2](https://github.com/akrindev/arahkan/compare/v0.1.1...v0.1.2) (2026-12-31)


### Bug Fixes

* **release:** stages musl stub archives for static linking ([#62](https://github.com/akrindev/arahkan/issues/62)) ([27fa9f5](https://github.com/akrindev/arahkan/commit/27fa9f5a332fff7319d01a9fe338bbdecc6226db))

## [0.1.1](https://github.com/akrindev/arahkan/compare/v0.1.0...v0.1.1) (2026-12-31)


### Bug Fixes

* **release:** keeps release-please job green on workflow_dispatch dry-runs ([#61](https://github.com/akrindev/arahkan/issues/61)) ([5663bd7](https://github.com/akrindev/arahkan/commit/5663bd704948fbd37f7d05d770567513c6cbae5d))
* **release:** stages Alpine musl sysroot with static libgcc ([#59](https://github.com/akrindev/arahkan/issues/59)) ([ad237a4](https://github.com/akrindev/arahkan/commit/ad237a40b733177838dca23c053c66537dd5e63f))

## [0.1.0](https://github.com/akrindev/arahkan/compare/v0.1.0-alpha.0...v0.1.0) (2026-12-31)


### Features

* **config:** switches starter model to gpt-6-luna ([#48](https://github.com/akrindev/arahkan/issues/48)) ([f9b3fec](https://github.com/akrindev/arahkan/commit/f9b3fec9550ccdb638a8d280493a0c4cd84c98b6))
* **dashboard:** adds the shared Dashboard and Web WASM host ([#51](https://github.com/akrindev/arahkan/issues/51)) ([0e06bd8](https://github.com/akrindev/arahkan/commit/0e06bd8bd878c35337b6df2ccf5259ed9590e5de))
* **desktop:** adds process-isolated Desktop shell, desktop.toml, and Dashboard ([#54](https://github.com/akrindev/arahkan/issues/54)) ([05e4b16](https://github.com/akrindev/arahkan/commit/05e4b165b3d400ea19adc4575d99056f6e305b08))
* **gateway:** adds arahkan.toml config loader and OpenAI streaming pass-through ([#38](https://github.com/akrindev/arahkan/issues/38)) ([2c3389d](https://github.com/akrindev/arahkan/commit/2c3389de607f9a21383ca167d11cadbf4e394635))
* **gateway:** adds Canonical IR translation, routing strategies, and pre-first-byte failover ([#39](https://github.com/akrindev/arahkan/issues/39)) ([40093d2](https://github.com/akrindev/arahkan/commit/40093d2a7ca51551c1508c52ee2c84b8f544398c)), closes [#27](https://github.com/akrindev/arahkan/issues/27)
* **gateway:** adds capability-filtered Tier Pools ([#44](https://github.com/akrindev/arahkan/issues/44)) ([2a57f39](https://github.com/akrindev/arahkan/commit/2a57f396d08c99759934a0662f1714f8a9a6823a))
* **gateway:** adds headless deployment with inbound TLS ([#52](https://github.com/akrindev/arahkan/issues/52)) ([29ae3f4](https://github.com/akrindev/arahkan/commit/29ae3f4b86342e4f60817277ad185b745404619c))
* **gateway:** adds Provider catalog and OAuth lifecycle ([#42](https://github.com/akrindev/arahkan/issues/42)) ([479739c](https://github.com/akrindev/arahkan/commit/479739cfcd2f4f330380a6f00b82d47f7e871805))
* **gateway:** adds static rustls-ffi TLS transport and per-OS SecretStore adapters ([#40](https://github.com/akrindev/arahkan/issues/40)) ([9af6310](https://github.com/akrindev/arahkan/commit/9af63100db5eda54d6004fdfb37a3b4e9924be1b))
* **gateway:** adds the HTTP/SSE Control Plane ([#49](https://github.com/akrindev/arahkan/issues/49)) ([f3e13d6](https://github.com/akrindev/arahkan/commit/f3e13d6a54f78482a88c48e921a7ad7668034eee))
* **gateway:** bootstraps Blood workspace, CI merge gate, ADR guardrails, and health daemon ([#37](https://github.com/akrindev/arahkan/issues/37)) ([0d3df28](https://github.com/akrindev/arahkan/commit/0d3df28c3197ca4a1624186259b33fd0483c0734))
* **macos:** adds native Notch Bar glass compositor, tray shim, and smoke test ([#55](https://github.com/akrindev/arahkan/issues/55)) ([66e8fd0](https://github.com/akrindev/arahkan/commit/66e8fd09e533c4151771aefbec4e8946d1239498))
* **quota:** adds Hybrid Quota Engine, SQLite Usage Ledger, and snapshot fan-out ([#41](https://github.com/akrindev/arahkan/issues/41)) ([e84482f](https://github.com/akrindev/arahkan/commit/e84482fb8259599511ba290f96cf79ac0b95bd6a))
* **release:** bundles Desktop binaries and configures release-please for v0.1.0 ([#57](https://github.com/akrindev/arahkan/issues/57)) ([00b0cb7](https://github.com/akrindev/arahkan/commit/00b0cb791a9439cbb794a2739a2593d3b66958e5))
* **release:** ships versioned Gateway previews from main ([#46](https://github.com/akrindev/arahkan/issues/46)) ([a007d6d](https://github.com/akrindev/arahkan/commit/a007d6d03632ca6ce277dfa652be20bce0362a72))
* **windows:** adds native Notch Bar glass compositor, tray shim, and prefer_warp smoke test ([#56](https://github.com/akrindev/arahkan/issues/56)) ([e22f273](https://github.com/akrindev/arahkan/commit/e22f2739d047052a3c1b2241c88652334121d732))


### Bug Fixes

* **ci:** runs Gateway preview release jobs on pushes to main ([#47](https://github.com/akrindev/arahkan/issues/47)) ([fea3295](https://github.com/akrindev/arahkan/commit/fea3295370e11b5c4b39c1d26918b24b0dc8c594))
* **gateway:** addresses OAuth and quota review findings ([#43](https://github.com/akrindev/arahkan/issues/43)) ([a37e2aa](https://github.com/akrindev/arahkan/commit/a37e2aafc1880a49463b79327c23f4d1e5a0ca98))


### Documentation

* adds ADR 0003 for audited native TLS transport and SecretStore architecture ([#15](https://github.com/akrindev/arahkan/issues/15)) ([83a5f23](https://github.com/akrindev/arahkan/commit/83a5f237edce3ffb7f873841024b69b6b9976834))
* adds Control Plane glossary term and ADR 0006 ([#19](https://github.com/akrindev/arahkan/issues/19)) ([58ae2bb](https://github.com/akrindev/arahkan/commit/58ae2bb2e68c09c343208947439e3f86826b2a45))
* adds Core Gateway domain glossary terms and ADRs 0001-0002 ([#14](https://github.com/akrindev/arahkan/issues/14)) ([f16c7bb](https://github.com/akrindev/arahkan/commit/f16c7bb161a09dfdd98159636cf87a972ab11952))
* adds Dashboard glossary term and ADR 0005 ([#18](https://github.com/akrindev/arahkan/issues/18)) ([3af5837](https://github.com/akrindev/arahkan/commit/3af5837c79bc99959c8ce889c6097aa422e3657e))
* adds Gateway Target glossary term and ADR 0007 ([#20](https://github.com/akrindev/arahkan/issues/20)) ([67784a9](https://github.com/akrindev/arahkan/commit/67784a922a631fd4888b5621f1b93947ca2dcf8d))
* adds project README and Arahkan brand mark ([#45](https://github.com/akrindev/arahkan/issues/45)) ([3400e0a](https://github.com/akrindev/arahkan/commit/3400e0aaef9ec7b6698c60adcc377abb95332efd))
* adds Quota Engine glossary terms and ADR 0004 ([#17](https://github.com/akrindev/arahkan/issues/17)) ([20e25dc](https://github.com/akrindev/arahkan/commit/20e25dcaaad133c31dfd7d72ad4752f3d33e52c4))
* adds Tier Pool glossary term and ADR 0009 ([#22](https://github.com/akrindev/arahkan/issues/22)) ([898c4f1](https://github.com/akrindev/arahkan/commit/898c4f112257568073b1bfa279ccf2a6b69dc407))
* **adr:** adds ADR 0008 for GitHub Actions CI/CD and staged auto-release ([#21](https://github.com/akrindev/arahkan/issues/21)) ([984b79d](https://github.com/akrindev/arahkan/commit/984b79d13298e0243cc2afc01ee1bde28ae2071a))

## Changelog

All notable changes to Arahkan are documented in this file. Release entries
are generated by release-please from Conventional Commit history; entries use
the third-person voice required for commits and pull requests.
