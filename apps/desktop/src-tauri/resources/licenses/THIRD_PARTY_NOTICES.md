# Third-party software in veeria

## OpenCode

veeria runs OpenCode (https://opencode.ai, https://github.com/anomalyco/opencode)
as its inference engine, unmodified, at the version veeria pins (1.19.6). The
packaged app ships OpenCode's binary and its `@opencode-ai/plugin` package.

OpenCode is MIT licensed. Copyright (c) 2025 opencode. The full licence is in
`OpenCode-LICENSE.txt` next to this file.

Thank you to the OpenCode team: veeria would not exist without it.

## TypeScript

veeria runs TypeScript's native compiler (https://github.com/microsoft/typescript-go,
npm `@typescript/typescript-<platform>`), unmodified, at the version veeria pins
(7.0.2), as the language server for TypeScript and JavaScript files
(`tsc --lsp --stdio`). The packaged app ships its `lib` folder.

TypeScript is licensed under the Apache License 2.0. Copyright (c) Microsoft
Corporation. The licence is in `TypeScript-LICENSE.txt` and its notices in
`TypeScript-NOTICE.txt`, next to this file.
