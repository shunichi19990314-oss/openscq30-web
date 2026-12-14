# Contributing to OpenSCQ30 Web

Thanks for your interest! Contributions of all sizes are welcome — bug reports, documentation, translations, and code.

## Development setup

```bash
npm ci
npm run dev        # http://localhost:5173
npm test           # unit tests (vitest)
npm run build      # type-check + production build
```

- `http://localhost` is a secure context, so you can connect to real Soundcore P30i hardware during development.
- No earbuds handy? A development-only preview with a fake device is included: `npm run build:preview` (output in `dist-preview/`). It is not part of the production build.
- Please run `npm test` and `npm run build` before opening a pull request; CI runs the same checks.

## Pull requests

- Keep changes focused; one topic per PR.
- Describe what you changed and how you verified it (tests, screenshots, real-hardware check if applicable).
- Documentation and translation PRs are especially welcome — Japanese docs live in `docs/*.md`, English versions in `docs/*.en.md`. Please keep the two in sync when you can, and link them to each other.
- Adding support for another Soundcore model? Start with the protocol notes in [`docs/protocol.en.md`](docs/protocol.en.md) and open an issue first so we can coordinate the device profile.

## Issues

- Use the bug report template and include your browser/version, OS, and earbud firmware if relevant.
- For questions and ideas, [Discussions](https://github.com/shunichi19990314-oss/openscq30-web/discussions) is the best place.
- Roadmap items carry the `roadmap` label; `good first issue` marks beginner-friendly tasks.

## Code of conduct

Be kind and constructive. See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

---

## 日本語での貢献

バグ報告・ドキュメント・翻訳・コード、どの形の貢献も歓迎します。開発手順は上記の通りです。PRの前に `npm test` と `npm run build` の成功を確認してください。質問やアイデアは Discussions へどうぞ。
